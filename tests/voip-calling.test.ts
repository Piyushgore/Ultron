import assert from "node:assert/strict";
import crypto from "node:crypto";
import net from "node:net";
import test from "node:test";
import { resolveRemoteAudioStream } from "../lib/client/voip/call-client";
import {
  getVoipConfig,
  issueVoipCallToken,
  issueVoipTurnSessionToken,
  verifyVoipCallToken,
  verifyVoipTurnAuthRequest,
} from "../lib/server/voip/tokens";

test("VoIP short-lived token issuance, expiry, tamper, and replay protection", () => {
  const secret = "test-voip-secret-at-least-32-chars!!";
  const now = 1_750_000_000_000;
  const { token, payload } = issueVoipCallToken({
    secret,
    subject: "boss",
    role: "android_client",
    ttlSeconds: 60,
    nowMs: now,
  });
  assert.equal(payload.role, "android_client");

  const consumed = new Set<string>();
  const ok = verifyVoipCallToken({
    token,
    secret,
    nowMs: now + 10_000,
    consumedJtis: consumed,
    consumeOnSuccess: true,
  });
  assert.equal(ok.valid, true);

  // Replay must fail
  const replay = verifyVoipCallToken({
    token,
    secret,
    nowMs: now + 11_000,
    consumedJtis: consumed,
  });
  assert.equal(replay.valid, false);
  assert.equal(replay.reason, "TOKEN_REPLAYED");

  // Expired must fail
  const expired = verifyVoipCallToken({
    token,
    secret,
    nowMs: now + 120_000,
  });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, "TOKEN_EXPIRED");

  // Tampered must fail
  const tampered = `${token.slice(0, -3)}xxx`;
  const badSig = verifyVoipCallToken({
    token: tampered,
    secret,
    nowMs: now + 10_000,
  });
  assert.equal(badSig.valid, false);
  assert.equal(badSig.reason, "INVALID_SIGNATURE");
});

function wsHandshakeAndSend(params: {
  port: number;
  token: string;
  timeoutMs?: number;
  onMessage: (msg: Record<string, unknown>, send: (obj: unknown) => void, close: () => void) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve();
    };

    const sock = net.connect(params.port, "127.0.0.1", () => {
      const key = crypto.randomBytes(16).toString("base64");
      sock.write(
        [
          `GET /ws?token=${encodeURIComponent(params.token)} HTTP/1.1`,
          `Host: 127.0.0.1:${params.port}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${key}`,
          "Sec-WebSocket-Version: 13",
          "\r\n",
        ].join("\r\n")
      );
    });

    const timer = setTimeout(() => {
      sock.destroy();
      finish(new Error(`WebSocket test timed out after ${params.timeoutMs ?? 2000}ms`));
    }, params.timeoutMs ?? 2000);

    const sendFrame = (obj: unknown) => {
      const data = Buffer.from(JSON.stringify(obj), "utf8");
      const mask = crypto.randomBytes(4);
      const masked = Buffer.alloc(data.length);
      for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i % 4];
      let hdr: Buffer;
      if (data.length < 126) {
        hdr = Buffer.alloc(2);
        hdr[0] = 0x81;
        hdr[1] = 0x80 | data.length;
      } else {
        hdr = Buffer.alloc(4);
        hdr[0] = 0x81;
        hdr[1] = 0x80 | 126;
        hdr.writeUInt16BE(data.length, 2);
      }
      sock.write(Buffer.concat([hdr, mask, masked]));
    };

    let upgraded = false;
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString("utf8");
        if (!head.startsWith("HTTP/1.1 101")) {
          sock.destroy();
          finish(new Error(`WS upgrade failed: ${head.split("\r\n")[0]}`));
          return;
        }
        upgraded = true;
        buf = buf.subarray(idx + 4);
      }
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (buf.length < offset + len) break;
        const payload = buf.subarray(offset, offset + len).toString("utf8");
        buf = buf.subarray(offset + len);
        try {
          params.onMessage(JSON.parse(payload) as Record<string, unknown>, sendFrame, () => {
            sock.destroy();
            finish();
          });
        } catch {
          // ignore malformed frames
        }
      }
    });
    sock.on("error", (err) => finish(err));
    sock.on("close", () => finish());
  });
}

test("VoIP server enforces admin auth, rejects invalid WS tokens, and handles call lifecycle + reconnect", async () => {
  const secret = "test-voip-secret-at-least-32-chars!!";
  const adminToken = "test-admin-token-32-chars-minimum!!";
  const nodePath = await import("node:path");
  const mod = (await import(
    nodePath.join(process.cwd(), "voip-server", "server.mjs")
  )) as unknown as {
    createVoipServer: (cfg: {
      port: number;
      host: string;
      voipSecret: string;
      adminToken: string;
    }) => {
      server: import("node:http").Server;
      callManager: { activeCall: { callId: string; state: string } | null };
    };
  };

  const { server, callManager } = mod.createVoipServer({
    port: 0,
    host: "127.0.0.1",
    voipSecret: secret,
    adminToken,
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as net.AddressInfo;
  const port = addr.port;

  try {
    // 1. Public /health works without leaking secrets
    const healthRes = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(healthRes.status, 200);

    // 2. /admin/status requires bearer token
    const unauthAdmin = await fetch(`http://127.0.0.1:${port}/admin/status`);
    assert.equal(unauthAdmin.status, 401);

    const authAdmin = await fetch(`http://127.0.0.1:${port}/admin/status`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(authAdmin.status, 200);

    // 3. Invalid WS token rejected with 401
    await assert.rejects(
      () =>
        wsHandshakeAndSend({
          port,
          token: "invalid.token.here",
          onMessage: () => undefined,
        }),
      /401/
    );

    // 4. Incoming call -> Answer -> Connected -> Temporary Drop -> Reconnect -> Hangup
    const { token: tok1 } = issueVoipCallToken({
      secret,
      subject: "boss",
      role: "android_client",
    });

    let capturedCallId = "";
    await wsHandshakeAndSend({
      port,
      token: tok1,
      onMessage: (msg, send, close) => {
        if (msg.type === "session.ready") {
          void fetch(`http://127.0.0.1:${port}/admin/call/outbound`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${adminToken}`,
            },
            body: JSON.stringify({ reason: "Check-in" }),
          });
        } else if (msg.type === "call.incoming") {
          const call = msg.call as { callId: string };
          capturedCallId = call.callId;
          send({ type: "call.answer", callId: capturedCallId });
        } else if (msg.type === "call.state") {
          const call = msg.call as { state: string };
          if (call.state === "connecting") {
            // Simulate temporary disconnect while connecting
            close();
          }
        }
      },
    });

    await new Promise((r) => setTimeout(r, 25));
    assert.equal(callManager.activeCall?.state, "reconnecting");

    // Reconnect with fresh token
    const { token: tok2 } = issueVoipCallToken({
      secret,
      subject: "boss",
      role: "android_client",
    });
    await wsHandshakeAndSend({
      port,
      token: tok2,
      onMessage: (msg, send, close) => {
        if (msg.type === "session.ready") {
          send({ type: "call.reconnect", callId: capturedCallId });
        } else if (msg.type === "call.state") {
          const call = msg.call as { state: string };
          if (call.state === "connected") {
            send({ type: "call.hangup", callId: capturedCallId });
          } else if (call.state === "ended") {
            close();
          }
        }
      },
    });

    assert.equal(callManager.activeCall?.state, "ended");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("Phase 2 audio-codec: PCMU VAD extracts utterance WAV and WAV resamples to 8kHz RTP frames", async () => {
  const {
    SpeechUtteranceBuffer,
    encodePcm16ToMulaw,
    parseWavTo8kMulawFrames,
    encodePcm16ToWav,
  } = (await import("../voip-server/audio-codec.mjs")) as {
    SpeechUtteranceBuffer: new (opts?: { rmsThreshold?: number; hangoverFrames?: number; minSpeechFrames?: number }) => {
      pushMulawFrame: (buf: Buffer) => Buffer | null;
    };
    encodePcm16ToMulaw: (pcm: Int16Array) => Buffer;
    parseWavTo8kMulawFrames: (wav: Buffer) => Buffer[];
    encodePcm16ToWav: (pcm: Int16Array, sr?: number) => Buffer;
  };

  // 1. Create a 22050Hz sine-wave WAV and verify resampling to 8kHz 160-byte PCMU frames
  const sr = 22050;
  const pcm22k = new Int16Array(Math.floor(sr * 0.4));
  for (let i = 0; i < pcm22k.length; i++) {
    pcm22k[i] = Math.round(10000 * Math.sin((2 * Math.PI * 300 * i) / sr));
  }
  const wav22k = encodePcm16ToWav(pcm22k, sr);
  const rtpFrames = parseWavTo8kMulawFrames(wav22k);
  assert.ok(rtpFrames.length >= 18 && rtpFrames.length <= 22);
  assert.equal(rtpFrames[0].length, 160);

  // 2. Feed speech frames + silence hangover into SpeechUtteranceBuffer
  const vad = new SpeechUtteranceBuffer({
    rmsThreshold: 300,
    hangoverFrames: 5,
    minSpeechFrames: 4,
  });
  const speechPcm = new Int16Array(160);
  for (let i = 0; i < 160; i++) {
    speechPcm[i] = Math.round(6000 * Math.sin((2 * Math.PI * 400 * i) / 8000));
  }
  const speechMulaw = encodePcm16ToMulaw(speechPcm);
  const silenceMulaw = Buffer.alloc(160, 0xff);

  for (let i = 0; i < 6; i++) {
    assert.equal(vad.pushMulawFrame(speechMulaw), null);
  }
  let extracted: Buffer | null = null;
  for (let i = 0; i < 6; i++) {
    const res = vad.pushMulawFrame(silenceMulaw);
    if (res) extracted = res;
  }
  assert.ok(extracted && extracted.toString("ascii", 0, 4) === "RIFF");
});

test("Phase 2 WebRTC host peer negotiates SDP offer/answer, exchanges ICE, and streams RTP audio", async () => {
  const { createRequire } = await import("node:module");
  const nodePath = await import("node:path");
  const req = createRequire(nodePath.join(process.cwd(), "package.json"));
  const { RTCPeerConnection, MediaStreamTrack, RtpHeader, RtpPacket, usePCMU } =
    req("./voip-server/node_modules/werift") as {
      RTCPeerConnection: new (opts: unknown) => {
        addTrack: (t: unknown) => void;
        createOffer: () => Promise<{ type: string; sdp: string }>;
        setLocalDescription: (d: unknown) => Promise<void>;
        setRemoteDescription: (d: unknown) => Promise<void>;
        addIceCandidate: (c: unknown) => Promise<void>;
        close: () => Promise<void>;
        ontrack: (evt: { track: { onReceiveRtp: { subscribe: (fn: (pkt: { payload: Buffer }) => void) => void } } }) => void;
        onIceCandidate: { subscribe: (fn: (c: unknown) => void) => void };
        connectionStateChange: { subscribe: (fn: (st: string) => void) => void };
      };
      MediaStreamTrack: new (opts: { kind: string }) => { writeRtp: (p: unknown) => void };
      RtpHeader: new (opts: Record<string, unknown>) => unknown;
      RtpPacket: new (h: unknown, p: Buffer) => unknown;
      usePCMU: () => unknown;
    };
  const { UltronWebRtcHostPeer } = (await import(
    nodePath.join(process.cwd(), "voip-server", "webrtc-host.mjs")
  )) as {
    UltronWebRtcHostPeer: new (params: {
      callId: string;
      onIceCandidate?: (c: unknown) => void;
      onConnectionState?: (s: string) => void;
      onUtterance?: (wav: Buffer) => void;
    }) => {
      handleOffer: (sdp: unknown) => Promise<{ type: string; sdp: string }>;
      addIceCandidate: (c: unknown) => Promise<void>;
      streamWavAsRtp: (wav: Buffer) => Promise<void>;
      close: () => Promise<void>;
    };
  };
  const { encodePcm16ToWav } = (await import("../voip-server/audio-codec.mjs")) as {
    encodePcm16ToWav: (pcm: Int16Array, sr?: number) => Buffer;
  };

  const clientPc = new RTCPeerConnection({ codecs: { audio: [usePCMU()] } });
  const clientTrack = new MediaStreamTrack({ kind: "audio" });
  clientPc.addTrack(clientTrack);

  let hostPeer: InstanceType<typeof UltronWebRtcHostPeer> | null = null;
  try {
    const receivedRtpPayloads: Buffer[] = [];
    clientPc.ontrack = (evt: {
      track: {
        onReceiveRtp: {
          subscribe: (fn: (pkt: { payload: Buffer }) => void) => void;
        };
      };
    }) => {
      evt.track.onReceiveRtp.subscribe((pkt) => {
        if (pkt?.payload) {
          receivedRtpPayloads.push(Buffer.from(pkt.payload));
        }
      });
    };

    hostPeer = new UltronWebRtcHostPeer({
      callId: "call-webrtc-test",
      onIceCandidate: (c) => {
        void clientPc.addIceCandidate(c as never).catch(() => undefined);
      },
    });

    clientPc.onIceCandidate.subscribe((c: unknown) => {
      if (c && hostPeer) {
        void hostPeer.addIceCandidate(c).catch(() => undefined);
      }
    });

    const offer = await clientPc.createOffer();
    await clientPc.setLocalDescription(offer);
    const answer = await hostPeer.handleOffer(offer);
    assert.equal(answer.type, "answer");
    assert.match(answer.sdp, /m=audio/);
    assert.match(answer.sdp, /PCMU\/8000/);

    await clientPc.setRemoteDescription(answer as never);

    // Wait briefly for local loopback ICE/DTLS connection
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1500);
      clientPc.connectionStateChange.subscribe((st: string) => {
        if (st === "connected") {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    // Stream a 300ms 440Hz WAV from Linux host peer as RTP packets and verify receiving peer gets non-silent audio
    const pcm = new Int16Array(2400);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = Math.round(9000 * Math.sin((2 * Math.PI * 440 * i) / 8000));
    }
    await hostPeer.streamWavAsRtp(encodePcm16ToWav(pcm, 8000));
    await new Promise((r) => setTimeout(r, 100));

    // Also verify sending an RTP packet from client track doesn't throw
    const pkt = new RtpPacket(
      new RtpHeader({ payloadType: 0, sequenceNumber: 1, timestamp: 160, ssrc: 12345 }),
      Buffer.alloc(160, 0xff)
    );
    clientTrack.writeRtp(pkt);

    const { decodeMulawToPcm16, computeRmsPcm16 } = (await import(
      nodePath.join(process.cwd(), "voip-server", "audio-codec.mjs")
    )) as {
      decodeMulawToPcm16: (b: Buffer) => Int16Array;
      computeRmsPcm16: (p: Int16Array) => number;
    };
    assert.ok(
      receivedRtpPayloads.length >= 10,
      `Expected >=10 RTP packets, got ${receivedRtpPayloads.length}`
    );
    const decoded = decodeMulawToPcm16(Buffer.concat(receivedRtpPayloads));
    const rms = computeRmsPcm16(decoded);
    assert.ok(rms > 500, `Expected non-silent received RTP audio (RMS > 500), got ${rms}`);
  } finally {
    await hostPeer?.close();
    await clientPc.close();
  }
});

test("VoIP config readiness flags & routes work in Tailnet-only mode without ULTRON_VOIP_HTTP_URL", async () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ULTRON_ACCESS_PASSCODE: process.env.ULTRON_ACCESS_PASSCODE,
    ULTRON_ACCESS_PASSCODE_HASH: process.env.ULTRON_ACCESS_PASSCODE_HASH,
    ULTRON_VOIP_HTTP_URL: process.env.ULTRON_VOIP_HTTP_URL,
    ULTRON_VOIP_WS_URL: process.env.ULTRON_VOIP_WS_URL,
    ULTRON_VOIP_SECRET: process.env.ULTRON_VOIP_SECRET,
    ULTRON_VOIP_ADMIN_TOKEN: process.env.ULTRON_VOIP_ADMIN_TOKEN,
  };

  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    delete process.env.ULTRON_ACCESS_PASSCODE;
    delete process.env.ULTRON_ACCESS_PASSCODE_HASH;

    // State 1: Missing WS_URL / SECRET -> all flags false
    delete process.env.ULTRON_VOIP_HTTP_URL;
    delete process.env.ULTRON_VOIP_WS_URL;
    delete process.env.ULTRON_VOIP_SECRET;
    delete process.env.ULTRON_VOIP_ADMIN_TOKEN;
    const unconfigured = getVoipConfig();
    assert.equal(unconfigured.wsConfigured, false);
    assert.equal(unconfigured.turnConfigured, false);
    assert.equal(unconfigured.httpAdminConfigured, false);

    const tokenRoute = await import("../app/api/voip/token/route");
    const statusRoute = await import("../app/api/voip/status/route");
    const callRoute = await import("../app/api/voip/call/route");

    const tokFailRes = await tokenRoute.POST(
      new Request("http://localhost/api/voip/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "android_client" }),
      })
    );
    assert.equal(tokFailRes.status, 503);

    // State 2: Tailnet-only (WS_URL + SECRET + ADMIN_TOKEN, NO HTTP_URL)
    process.env.ULTRON_VOIP_WS_URL = "wss://mint-laptop.tail1234.ts.net/ws";
    process.env.ULTRON_VOIP_SECRET = "tailnet-only-secret-at-least-32-chars!";
    process.env.ULTRON_VOIP_ADMIN_TOKEN = "tailnet-only-admin-at-least-32-chars!";

    const tailnetOnly = getVoipConfig();
    assert.equal(tailnetOnly.wsConfigured, true);
    assert.equal(tailnetOnly.turnConfigured, true);
    assert.equal(tailnetOnly.httpAdminConfigured, false);
    assert.equal(tailnetOnly.configured, false);

    // Token route succeeds without HTTP_URL and never exposes secrets
    const tokOkRes = await tokenRoute.POST(
      new Request("http://localhost/api/voip/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "android_client" }),
      })
    );
    assert.equal(tokOkRes.status, 200);
    const tokBodyText = await tokOkRes.text();
    assert.doesNotMatch(tokBodyText, /tailnet-only-secret/);
    assert.doesNotMatch(tokBodyText, /tailnet-only-admin/);
    const tokJson = JSON.parse(tokBodyText) as { token: string; wsUrl: string };
    assert.equal(tokJson.wsUrl, "wss://mint-laptop.tail1234.ts.net/ws");
    assert.ok(tokJson.token.startsWith("v1."));

    // Status route reports wsConfigured honestly without attempting HTTP fetch
    const statusRes = await statusRoute.GET();
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as {
      configured: boolean;
      online: boolean;
      reason: string;
    };
    assert.equal(statusJson.configured, true);
    assert.equal(statusJson.online, false);
    assert.match(statusJson.reason, /Tailnet-only mode/i);

    // Call route uses Redis outbound queue and reports COMPUTER_QUEUE_UNAVAILABLE when Redis is unconfigured
    const callRes = await callRoute.POST(
      new Request("http://localhost/api/voip/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Check-in" }),
      })
    );
    assert.equal(callRes.status, 503);
    const callJson = (await callRes.json()) as { code?: string };
    assert.equal(callJson.code, "COMPUTER_QUEUE_UNAVAILABLE");

    // State 3: Full config with HTTP_URL
    process.env.ULTRON_VOIP_HTTP_URL = "https://mint-laptop.tail1234.ts.net";
    const fullCfg = getVoipConfig();
    assert.equal(fullCfg.wsConfigured, true);
    assert.equal(fullCfg.turnConfigured, true);
    assert.equal(fullCfg.httpAdminConfigured, true);
    assert.equal(fullCfg.configured, true);
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else (process.env as Record<string, string | undefined>)[k] = v;
    }
  }
});

test("Regression: ICE candidate normalization, pre-offer buffering, connecting state, and remote MediaStream fallback", async () => {
  const nodePath = await import("node:path");
  const {
    normalizeIceCandidateString,
    UltronWebRtcHostPeer,
  } = (await import(
    nodePath.join(process.cwd(), "voip-server", "webrtc-host.mjs")
  )) as {
    normalizeIceCandidateString: (raw: string) => string;
    UltronWebRtcHostPeer: new (params: {
      callId: string;
      onIceCandidate?: (c: { candidate: string }) => void;
    }) => {
      handleOffer: (sdp: unknown) => Promise<{ type: string; sdp: string }>;
      addIceCandidate: (c: unknown) => Promise<void>;
      close: () => Promise<void>;
    };
  };

  // 1. ICE normalization never emits candidate:candidate:
  assert.equal(
    normalizeIceCandidateString("candidate:candidate:123 1 udp 100 100.98.1.2 5000 typ host"),
    "candidate:123 1 udp 100 100.98.1.2 5000 typ host"
  );
  assert.equal(
    normalizeIceCandidateString("123 1 udp 100 100.98.1.2 5000 typ host"),
    "candidate:123 1 udp 100 100.98.1.2 5000 typ host"
  );

  // 2. Host peer emits single candidate: prefix and buffers pre-offer ICE candidates safely
  const { createRequire } = await import("node:module");
  const req = createRequire(nodePath.join(process.cwd(), "package.json"));
  const { RTCPeerConnection, MediaStreamTrack, usePCMU } = req(
    "./voip-server/node_modules/werift"
  ) as {
    RTCPeerConnection: new (opts: unknown) => {
      addTrack: (t: unknown) => void;
      createOffer: () => Promise<{ type: string; sdp: string }>;
      setLocalDescription: (d: unknown) => Promise<void>;
      close: () => Promise<void>;
    };
    MediaStreamTrack: new (opts: { kind: string }) => unknown;
    usePCMU: () => unknown;
  };

  const emittedCandidates: string[] = [];
  const hostPeer = new UltronWebRtcHostPeer({
    callId: "call-reg-1",
    onIceCandidate: (c) => emittedCandidates.push(c.candidate),
  });
  const clientPc = new RTCPeerConnection({ codecs: { audio: [usePCMU()] } });
  clientPc.addTrack(new MediaStreamTrack({ kind: "audio" }));

  try {
    // Buffer ICE candidate BEFORE handleOffer is called
    await hostPeer.addIceCandidate({
      candidate: "candidate:123 1 udp 2122317823 100.98.223.105 60000 typ host",
      sdpMid: "0",
      sdpMLineIndex: 0,
    });
    const offer = await clientPc.createOffer();
    await clientPc.setLocalDescription(offer);
    const answer = await hostPeer.handleOffer(offer);
    assert.equal(answer.type, "answer");
    await new Promise((r) => setTimeout(r, 250));
    for (const cand of emittedCandidates) {
      assert.ok(cand.startsWith("candidate:"));
      assert.ok(!cand.startsWith("candidate:candidate:"));
    }
  } finally {
    await hostPeer.close();
    await clientPc.close();
  }

  // 3. call.initiate stays in 'connecting' (does NOT prematurely mark 'connected')
  const { createVoipServer } = (await import(
    nodePath.join(process.cwd(), "voip-server", "server.mjs")
  )) as unknown as {
    createVoipServer: (cfg: {
      port: number;
      host: string;
      voipSecret: string;
      adminToken: string;
    }) => {
      server: import("node:http").Server;
      callManager: { activeCall: { state: string } | null };
    };
  };

  const secret = "reg-voip-secret-at-least-32-chars!!";
  const { server, callManager } = createVoipServer({
    port: 0,
    host: "127.0.0.1",
    voipSecret: secret,
    adminToken: "reg-admin-token-32-chars-minimum!!",
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  try {
    const { token } = issueVoipCallToken({
      secret,
      subject: "boss",
      role: "android_client",
    });
    await wsHandshakeAndSend({
      port,
      token,
      onMessage: (msg, send, close) => {
        if (msg.type === "session.ready") {
          send({ type: "call.initiate" });
        } else if (msg.type === "call.state") {
          const call = msg.call as { state: string };
          assert.equal(call.state, "connecting");
          close();
        }
      },
    });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(callManager.activeCall?.state, "reconnecting");
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
  }

  // 4. resolveRemoteAudioStream falls back to new MediaStream([track]) when e.streams is empty
  const origMediaStream = (globalThis as Record<string, unknown>).MediaStream;
  try {
    (globalThis as Record<string, unknown>).MediaStream = class MockMediaStream {
      tracks: unknown[];
      constructor(tracks: unknown[]) {
        this.tracks = tracks;
      }
    };
    const fakeTrack = { kind: "audio" } as unknown as MediaStreamTrack;
    const s1 = resolveRemoteAudioStream([], fakeTrack) as unknown as { tracks: unknown[] };
    assert.equal(s1.tracks[0], fakeTrack);
    const existing = { id: "s0" } as unknown as MediaStream;
    assert.equal(resolveRemoteAudioStream([existing], fakeTrack), existing);
  } finally {
    (globalThis as Record<string, unknown>).MediaStream = origMediaStream;
  }
});

test("VoIP /api/voip/turn dual-factor auth enforces host token, Core lock, session expiry, and user authorization", () => {
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ULTRON_VOIP_WS_URL: process.env.ULTRON_VOIP_WS_URL,
    ULTRON_VOIP_SECRET: process.env.ULTRON_VOIP_SECRET,
    ULTRON_VOIP_ADMIN_TOKEN: process.env.ULTRON_VOIP_ADMIN_TOKEN,
    ULTRON_ACCESS_PASSCODE: process.env.ULTRON_ACCESS_PASSCODE,
  };

  try {
    const voipSecret = "voip-turn-test-secret-32-chars-ok!!";
    const adminToken = "voip-turn-admin-token-32-chars-ok!!";
    const sessionSecret = "core-session-secret-32-chars-ok!!";
    process.env.ULTRON_VOIP_WS_URL = "wss://mint.tail1234.ts.net/ws";
    process.env.ULTRON_VOIP_SECRET = voipSecret;
    process.env.ULTRON_VOIP_ADMIN_TOKEN = adminToken;

    const nowMs = 1_750_000_000_000;
    const { turnToken } = issueVoipTurnSessionToken({
      voipSecret,
      sessionSecret,
      subject: "boss",
      ttlSeconds: 300,
      nowMs,
    });

    // 1. Valid host bearer + valid boss turnToken succeeds
    const okRes = verifyVoipTurnAuthRequest(
      new Request("https://ultron.example.com/api/voip/turn", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "X-Ultron-Voip-Session": turnToken,
        },
      }),
      { nowMs: nowMs + 10_000, sessionSecret, passcodeConfigured: true, nodeEnv: "production" }
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.sub, "boss");

    // 2. Missing or invalid host authentication is rejected
    const badHost = verifyVoipTurnAuthRequest(
      new Request("https://ultron.example.com/api/voip/turn", {
        method: "POST",
        headers: {
          Authorization: "Bearer wrong-admin-token",
          "X-Ultron-Voip-Session": turnToken,
        },
      }),
      { nowMs: nowMs + 10_000, sessionSecret, passcodeConfigured: true, nodeEnv: "production" }
    );
    assert.equal(badHost.ok, false);
    assert.equal(badHost.status, 401);
    assert.equal(badHost.code, "INVALID_VOIP_HOST_TOKEN");

    // 3. Locked Core (unconfigured passcode in production) & missing session token are rejected
    const lockedCore = verifyVoipTurnAuthRequest(
      new Request("https://ultron.example.com/api/voip/turn", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "X-Ultron-Voip-Session": turnToken,
        },
      }),
      { nowMs: nowMs + 10_000, sessionSecret, passcodeConfigured: false, nodeEnv: "production" }
    );
    assert.equal(lockedCore.ok, false);
    assert.equal(lockedCore.status, 401);
    assert.equal(lockedCore.code, "PASSCODE_UNCONFIGURED");

    const missingSession = verifyVoipTurnAuthRequest(
      new Request("https://ultron.example.com/api/voip/turn", {
        method: "POST",
        headers: { Authorization: `Bearer ${adminToken}` },
      }),
      { nowMs: nowMs + 10_000, sessionSecret, passcodeConfigured: true, nodeEnv: "production" }
    );
    assert.equal(missingSession.ok, false);
    assert.equal(missingSession.status, 401);
    assert.equal(missingSession.code, "LOCKED");

    // 4. Expired user session is rejected
    const expiredSession = verifyVoipTurnAuthRequest(
      new Request("https://ultron.example.com/api/voip/turn", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "X-Ultron-Voip-Session": turnToken,
        },
      }),
      { nowMs: nowMs + 600_000, sessionSecret, passcodeConfigured: true, nodeEnv: "production" }
    );
    assert.equal(expiredSession.ok, false);
    assert.equal(expiredSession.status, 401);
    assert.equal(expiredSession.code, "VOIP_SESSION_EXPIRED");

    // 5. Unauthorized user cannot access Core
    const { turnToken: otherUserToken } = issueVoipTurnSessionToken({
      voipSecret,
      sessionSecret,
      subject: "other-user",
      ttlSeconds: 300,
      nowMs,
    });
    const unauthUser = verifyVoipTurnAuthRequest(
      new Request("https://ultron.example.com/api/voip/turn", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          "X-Ultron-Voip-Session": otherUserToken,
        },
      }),
      { nowMs: nowMs + 10_000, sessionSecret, passcodeConfigured: true, nodeEnv: "production" }
    );
    assert.equal(unauthUser.ok, false);
    assert.equal(unauthUser.status, 403);
    assert.equal(unauthUser.code, "UNAUTHORIZED_USER");
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else (process.env as Record<string, string | undefined>)[k] = v;
    }
  }
});

test("Outgoing WAV codec rejects malformed/empty WAV and handles 24kHz TTS resampling", async () => {
  const nodePath = await import("node:path");
  const {
    inspectWavAndEncode8kMulawFrames,
    encodePcm16ToWav,
  } = (await import(
    nodePath.join(process.cwd(), "voip-server", "audio-codec.mjs")
  )) as {
    inspectWavAndEncode8kMulawFrames: (wav: Buffer) => {
      frames: Buffer[];
      sampleRate: number;
      channels: number;
      durationSec: number;
    };
    encodePcm16ToWav: (pcm: Int16Array, sr?: number) => Buffer;
  };

  assert.throws(() => inspectWavAndEncode8kMulawFrames(Buffer.alloc(0)), /Invalid WAV/i);
  assert.throws(
    () => inspectWavAndEncode8kMulawFrames(Buffer.from("RIFF0000WAVEfmt ", "ascii")),
    /Unsupported WAV|Invalid WAV|missing/i
  );

  // 24kHz Kokoro-style WAV
  const pcm24 = new Int16Array(24000);
  for (let i = 0; i < pcm24.length; i++) {
    pcm24[i] = Math.round(7000 * Math.sin((2 * Math.PI * 350 * i) / 24000));
  }
  const res = inspectWavAndEncode8kMulawFrames(encodePcm16ToWav(pcm24, 24000));
  assert.equal(res.sampleRate, 24000);
  assert.equal(res.channels, 1);
  assert.equal(res.durationSec, 1);
  assert.equal(res.frames.length, 50); // 1.0s at 20ms/frame
});

test("Local TTS deterministic Kokoro->Piper fallback, cooldown, structured failure, serialization, and cancellation", async () => {
  const nodePath = await import("node:path");
  const { encodePcm16ToWav } = (await import(
    nodePath.join(process.cwd(), "voip-server", "audio-codec.mjs")
  )) as { encodePcm16ToWav: (pcm: Int16Array, sr?: number) => Buffer };
  const { synthesizeAssistantSpeechLocalWav, resetLocalTtsStateForTests } = (await import(
    nodePath.join(process.cwd(), "voip-server", "local-tts.mjs")
  )) as {
    synthesizeAssistantSpeechLocalWav: (
      text: string,
      opts?: Record<string, unknown>
    ) => Promise<{
      ok: boolean;
      cancelled?: boolean;
      wav?: Buffer;
      provider?: string;
      reason?: string;
      metadata?: { sampleRate: number; pcmuFrames: number; pcmuBytes: number };
      errors: Array<{
        provider: string;
        reason: string;
        signal: string | null;
        code: string | number | null;
        timedOut: boolean;
        stderr: string;
      }>;
    }>;
    resetLocalTtsStateForTests: () => void;
  };

  const validWav = encodePcm16ToWav(new Int16Array(4800), 24000);
  resetLocalTtsStateForTests();

  // 1. Explicit Kokoro SIGKILL -> Piper fallback + cooldown skips Kokoro on next turn
  let kokoroCalls = 0;
  let piperCalls = 0;
  const fallbackRes = await synthesizeAssistantSpeechLocalWav("Hello Sir.", {
    callId: "call-1",
    ttsProviderPreference: "kokoro",
    cooldownMs: 60_000,
    executors: {
      kokoro: async () => {
        kokoroCalls += 1;
        const err = new Error("Killed") as Error & { signal?: string; killed?: boolean; stderr?: string };
        err.signal = "SIGKILL";
        err.killed = true;
        err.stderr = "Out of memory in cgroup";
        throw err;
      },
      piper: async () => {
        piperCalls += 1;
        return validWav;
      },
    },
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.provider, "piper_local");
  assert.equal(fallbackRes.metadata?.sampleRate, 24000);
  assert.equal(fallbackRes.metadata?.pcmuFrames, 10);
  assert.equal(fallbackRes.errors[0]?.signal, "SIGKILL");
  assert.equal(kokoroCalls, 1);
  assert.equal(piperCalls, 1);

  const secondRes = await synthesizeAssistantSpeechLocalWav("Second turn.", {
    callId: "call-1",
    ttsProviderPreference: "kokoro",
    cooldownMs: 60_000,
    executors: {
      kokoro: async () => {
        kokoroCalls += 1;
        return validWav;
      },
      piper: async () => {
        piperCalls += 1;
        return validWav;
      },
    },
  });
  assert.equal(secondRes.ok, true);
  assert.equal(kokoroCalls, 1); // Skipped due to cooldown
  assert.equal(secondRes.errors[0]?.reason, "KOKORO_COOLDOWN_ACTIVE");

  // 2. Both fail -> structured error with bounded stderr & no text leak
  resetLocalTtsStateForTests();
  const bothFail = await synthesizeAssistantSpeechLocalWav("Secret spoken phrase", {
    callId: "call-2",
    ttsProviderPreference: "kokoro",
    executors: {
      kokoro: async () => {
        const err = new Error("timeout") as Error & { code?: string; killed?: boolean; signal?: string };
        err.killed = true;
        err.signal = "SIGTERM";
        throw err;
      },
      piper: async () => {
        const err = new Error("piper exit") as Error & { code?: number; stderr?: string };
        err.code = 1;
        err.stderr = "Model load failed";
        throw err;
      },
    },
  });
  assert.equal(bothFail.ok, false);
  assert.equal(bothFail.reason, "ALL_LOCAL_TTS_FAILED");
  assert.equal(bothFail.errors.length, 2);
  assert.equal(bothFail.errors[0]?.timedOut, true);
  assert.equal(bothFail.errors[1]?.code, 1);
  assert.equal(JSON.stringify(bothFail).includes("Secret spoken phrase"), false);

  // 3. Serialization: overlapping calls never run concurrently (maxConcurrent === 1)
  resetLocalTtsStateForTests();
  let active = 0;
  let maxConcurrent = 0;
  const slowKokoro = async () => {
    active += 1;
    maxConcurrent = Math.max(maxConcurrent, active);
    await new Promise((r) => setTimeout(r, 35));
    active -= 1;
    return validWav;
  };
  const [r1, r2] = await Promise.all([
    synthesizeAssistantSpeechLocalWav("Turn A", { executors: { piper: slowKokoro } }),
    synthesizeAssistantSpeechLocalWav("Turn B", { executors: { piper: slowKokoro } }),
  ]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);
  assert.equal(maxConcurrent, 1);

  // 4. Cancellation mid-synthesis discards output cleanly
  resetLocalTtsStateForTests();
  const ac = new AbortController();
  const cancelPromise = synthesizeAssistantSpeechLocalWav("Cancel me", {
    signal: ac.signal,
    executors: {
      piper: ({ signal }: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const err = new Error("Aborted");
            err.name = "AbortError";
            reject(err);
          });
        }),
    },
  });
  setTimeout(() => ac.abort("call_ended"), 15);
  const cancelRes = await cancelPromise;
  assert.equal(cancelRes.ok, false);
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.reason, "TTS_CANCELLED");
});

test("VoIP server serializes rapid VAD turns, keeps call active during TTS, streams RTP, and discards stale audio on hangup", async () => {
  const http = await import("node:http");
  const nodePath = await import("node:path");
  const { createVoipServer } = (await import(
    nodePath.join(process.cwd(), "voip-server", "server.mjs")
  )) as {
    createVoipServer: (cfg: Record<string, unknown>) => {
      server: import("node:http").Server;
      callManager: { activeCall: { callId: string; state: string } | null };
    };
  };
  const { encodePcm16ToWav } = (await import(
    nodePath.join(process.cwd(), "voip-server", "audio-codec.mjs")
  )) as { encodePcm16ToWav: (pcm: Int16Array, sr?: number) => Buffer };

  const validWav = encodePcm16ToWav(new Int16Array(4800), 24000);
  let turnApiCalls = 0;
  const turnServer = http.createServer((req, res) => {
    if (req.url === "/api/voip/turn" && req.method === "POST") {
      turnApiCalls += 1;
      const n = turnApiCalls;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          transcript: `User utterance ${n}`,
          reply: `Reply ${n}`,
          spokenReply: `Reply ${n}`,
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => turnServer.listen(0, "127.0.0.1", resolve));
  const turnPort = (turnServer.address() as import("node:net").AddressInfo).port;

  let activeSynth = 0;
  let maxSynthConcurrent = 0;
  let rtpStreamCount = 0;
  let rtpFinishedBeforeHangup = false;
  let failTtsOnPurpose = false;
  const hooks: {
    onUtterance: ((wav: Buffer) => Promise<void>) | null;
    onConnState: ((s: string) => void) | null;
  } = {
    onUtterance: null,
    onConnState: null,
  };

  const { server: voipServer, callManager } = createVoipServer({
    host: "127.0.0.1",
    port: 0,
    voipSecret: "test-voip-secret-1234",
    adminToken: "test-admin-token-1234",
    appUrl: `http://127.0.0.1:${turnPort}`,
    ttsExecutors: {
      piper: async ({ signal }: { signal?: AbortSignal }) => {
        if (failTtsOnPurpose) {
          const err = new Error("piper failed") as Error & { code?: number };
          err.code = 1;
          throw err;
        }
        activeSynth += 1;
        maxSynthConcurrent = Math.max(maxSynthConcurrent, activeSynth);
        await new Promise<void>((resolve, reject) => {
          const t = setTimeout(resolve, 40);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(t);
              const err = new Error("Aborted");
              err.name = "AbortError";
              reject(err);
            },
            { once: true }
          );
        });
        activeSynth -= 1;
        return validWav;
      },
      kokoro: async () => {
        if (failTtsOnPurpose) {
          const err = new Error("kokoro failed") as Error & { code?: number };
          err.code = 1;
          throw err;
        }
        return validWav;
      },
    },
    createHostPeer: (opts: {
      callId: string;
      onConnectionState: (s: string) => void;
      onUtterance: (wav: Buffer) => Promise<void>;
    }) => {
      hooks.onUtterance = opts.onUtterance;
      hooks.onConnState = opts.onConnectionState;
      return {
        callId: opts.callId,
        closed: false,
        async handleOffer() {
          return "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
        },
        async addIceCandidate() {},
        async streamWavAsRtp() {
          await new Promise((r) => setTimeout(r, 20));
          rtpStreamCount += 1;
          rtpFinishedBeforeHangup = true;
        },
        async close() {
          this.closed = true;
        },
      };
    },
  });

  let sock: import("node:net").Socket | null = null;
  try {
    await new Promise<void>((resolve) => voipServer.listen(0, "127.0.0.1", resolve));
    const voipPort = (voipServer.address() as import("node:net").AddressInfo).port;
    const { token } = issueVoipCallToken({
      secret: "test-voip-secret-1234",
      subject: "android-test",
      role: "android_client",
      ttlSeconds: 120,
    });

    const receivedChunks: Buffer[] = [];
    sock = await new Promise<import("node:net").Socket>((resolve, reject) => {
      const s = net.connect(voipPort, "127.0.0.1", () => {
        const key = Buffer.from("0123456789abcdef").toString("base64");
        s.write(
          `GET /ws?token=${encodeURIComponent(token)} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${voipPort}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      s.once("data", () => {
        s.on("data", (d) => receivedChunks.push(d));
        resolve(s);
      });
      s.once("error", reject);
    });

    const sendWsJson = (obj: Record<string, unknown>) => {
      const payload = Buffer.from(JSON.stringify(obj), "utf8");
      const mask = Buffer.from([1, 2, 3, 4]);
      const header = Buffer.alloc(payload.length < 126 ? 6 : 8);
      header[0] = 0x81;
      if (payload.length < 126) {
        header[1] = 0x80 | payload.length;
        mask.copy(header, 2);
      } else {
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
        mask.copy(header, 4);
      }
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
      sock!.write(Buffer.concat([header, masked]));
    };

    sendWsJson({ type: "call.initiate" });
    await new Promise((r) => setTimeout(r, 30));
    const callId = callManager.activeCall?.callId;
    assert.ok(callId);

    sendWsJson({ type: "webrtc.offer", sdp: "v=0\r\n" });
    await new Promise((r) => setTimeout(r, 30));
    hooks.onConnState?.("connected");
    assert.equal(callManager.activeCall?.state, "connected");
    assert.ok(hooks.onUtterance);

    // Fire 2 rapid overlapping VAD turns
    const t1 = hooks.onUtterance!(validWav);
    const t2 = hooks.onUtterance!(validWav);
    await Promise.all([t1, t2]);

    assert.equal(maxSynthConcurrent, 1);
    assert.equal(rtpStreamCount, 2);
    assert.equal(rtpFinishedBeforeHangup, true);
    assert.equal(callManager.activeCall?.state, "connected");

    // Verify TTS failure emits call.error with TTS_FAILED while keeping call connected
    failTtsOnPurpose = true;
    await hooks.onUtterance!(validWav);
    failTtsOnPurpose = false;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(callManager.activeCall?.state, "connected");
    assert.equal(Buffer.concat(receivedChunks).toString("utf8").includes("TTS_FAILED"), true);

    // Now start a 4th turn and hang up mid-synthesis -> stale audio must be discarded
    const beforeHangupRtp = rtpStreamCount;
    const t4 = hooks.onUtterance!(validWav);
    await new Promise((r) => setTimeout(r, 15));
    sendWsJson({ type: "call.hangup", callId });
    await t4;
    assert.equal(rtpStreamCount, beforeHangupRtp);
  } finally {
    sock?.destroy();
    await new Promise<void>((resolve) => voipServer.close(() => resolve()));
    await new Promise<void>((resolve) => turnServer.close(() => resolve()));
  }
});

test("Phase 3 outbound VoIP queue: atomic enqueue/claim, duplicate prevention, expiry, heartbeat offline, ownership & auth/Redis errors", async () => {
  const {
    enqueueOutboundCall,
    recordHostHeartbeatAndClaim,
    ackOutboundCallState,
    getVoipHostHealth,
    isSelfVoipCallRequest,
    ENQUEUE_OUTBOUND_CALL_LUA,
    CLAIM_OUTBOUND_CALL_LUA,
    ACK_OUTBOUND_CALL_LUA,
    VOIP_OUTBOUND_QUEUE_KEY,
    VOIP_OUTBOUND_ACTIVE_KEY,
    VOIP_HOST_HEARTBEAT_KEY,
  } = await import("../lib/server/voip/outbound-queue");
  const { verifyVoipHostAdminBearer } = await import("../lib/server/voip/tokens");
  const { ComputerQueueUnavailableError } = await import("../lib/server/computer/redis");

  assert.equal(isSelfVoipCallRequest("Please call me"), true);
  assert.equal(isSelfVoipCallRequest("Ring my phone now"), true);
  assert.equal(isSelfVoipCallRequest("Call Mom and say hi"), false);

  // In-memory Redis simulator executing the same state rules as the Lua scripts
  const kv = new Map<string, { val: string; expMs: number }>();
  const lists = new Map<string, string[]>();
  const getVal = (k: string, nowMs: number) => {
    const entry = kv.get(k);
    if (!entry) return null;
    if (nowMs >= entry.expMs) {
      kv.delete(k);
      return null;
    }
    return entry.val;
  };
  let simNow = 1_750_000_000_000;
  const mockRedis = {
    async chargeAndAssertBudget() {
      return {} as never;
    },
    async command<T>(args: Array<string | number>): Promise<T> {
      if (args[0] === "GET") return getVal(String(args[1]), simNow) as T;
      return null as T;
    },
    async pipeline<T>(cmds: Array<Array<string | number>>): Promise<T> {
      return cmds.map((c) => (c[0] === "GET" ? getVal(String(c[1]), simNow) : null)) as T;
    },
    async evalScript<T>(script: string, keys: string[], args: Array<string | number>): Promise<T> {
      if (script === ENQUEUE_OUTBOUND_CALL_LUA) {
        const [queueKey, activeKey, idemKey] = keys;
        const [prefix, callId, callJson, nowMsRaw, ttlSecRaw, idemTtlRaw] = args;
        const nowMs = Number(nowMsRaw);
        const existingId = getVal(idemKey, nowMs);
        if (existingId) {
          const existingRaw = getVal(`${prefix}${existingId}`, nowMs);
          if (existingRaw) return JSON.stringify({ ok: true, deduplicated: true, callJson: existingRaw }) as T;
        }
        const activeId = getVal(activeKey, nowMs);
        if (activeId) {
          const activeRaw = getVal(`${prefix}${activeId}`, nowMs);
          if (activeRaw) {
            const obj = JSON.parse(activeRaw);
            const terminal = ["missed", "rejected", "ended", "failed", "expired"].includes(obj.status);
            if (!terminal && nowMs < obj.expiresAtMs) {
              return JSON.stringify({ ok: false, code: "CALL_ALREADY_ACTIVE", existingJson: activeRaw }) as T;
            }
          }
        }
        kv.set(`${prefix}${callId}`, { val: String(callJson), expMs: nowMs + Number(ttlSecRaw) * 1000 });
        kv.set(activeKey, { val: String(callId), expMs: nowMs + Number(ttlSecRaw) * 1000 });
        lists.set(queueKey, [...(lists.get(queueKey) || []), String(callId)]);
        kv.set(idemKey, { val: String(callId), expMs: nowMs + Number(idemTtlRaw) * 1000 });
        return JSON.stringify({ ok: true, deduplicated: false, callJson: String(callJson) }) as T;
      }

      if (script === CLAIM_OUTBOUND_CALL_LUA) {
        const [queueKey, activeKey, hbKey] = keys;
        const [prefix, hostId, hbJson, hbTtlRaw, nowMsRaw, nowIso, claimedTtlRaw] = args;
        const nowMs = Number(nowMsRaw);
        kv.set(hbKey, { val: String(hbJson), expMs: nowMs + Number(hbTtlRaw) * 1000 });
        const q = lists.get(queueKey) || [];
        while (q.length > 0) {
          const cid = q.shift()!;
          const raw = getVal(`${prefix}${cid}`, nowMs);
          if (!raw) continue;
          const obj = JSON.parse(raw);
          if (nowMs >= obj.expiresAtMs) {
            obj.status = "expired";
            obj.endedAt = nowIso;
            kv.set(`${prefix}${cid}`, { val: JSON.stringify(obj), expMs: nowMs + 180_000 });
            if (getVal(activeKey, nowMs) === cid) kv.delete(activeKey);
            continue;
          }
          if (obj.status === "queued") {
            obj.status = "ringing";
            obj.claimedBy = hostId;
            obj.claimedAt = nowIso;
            const updated = JSON.stringify(obj);
            kv.set(`${prefix}${cid}`, { val: updated, expMs: nowMs + Number(claimedTtlRaw) * 1000 });
            kv.set(activeKey, { val: cid, expMs: nowMs + Number(claimedTtlRaw) * 1000 });
            return JSON.stringify({ ok: true, callJson: updated }) as T;
          }
        }
        return JSON.stringify({ ok: true, callJson: null }) as T;
      }

      if (script === ACK_OUTBOUND_CALL_LUA) {
        const [callKey, activeKey] = keys;
        const [callId, hostId, nextStatus, nowIso, reason, errMsg, activeTtl, termTtl] = args;
        const raw = getVal(callKey, simNow);
        if (!raw) return JSON.stringify({ ok: false, code: "CALL_NOT_FOUND" }) as T;
        const obj = JSON.parse(raw);
        if (obj.claimedBy && obj.claimedBy !== hostId) {
          return JSON.stringify({ ok: false, code: "CALL_OWNERSHIP_MISMATCH" }) as T;
        }
        obj.status = nextStatus;
        obj.updatedAt = nowIso;
        if (reason) obj.reason = reason;
        if (errMsg) obj.error = errMsg;
        const terminal = ["missed", "rejected", "ended", "failed", "expired"].includes(String(nextStatus));
        const ttl = (terminal ? Number(termTtl) : Number(activeTtl)) * 1000;
        kv.set(callKey, { val: JSON.stringify(obj), expMs: simNow + ttl });
        if (terminal && getVal(activeKey, simNow) === callId) kv.delete(activeKey);
        return JSON.stringify({ ok: true, callJson: JSON.stringify(obj) }) as T;
      }
      throw new Error("Unexpected script");
    },
  };

  // 1. Enqueue + idempotency + duplicate active call rejection
  const enq1 = await enqueueOutboundCall({
    reason: "Check-in call",
    idempotencyKey: "req-1",
    nowMs: simNow,
    redis: mockRedis as never,
  });
  assert.equal(enq1.ok, true);
  if (!enq1.ok) throw new Error("unreachable");
  const enqDup = await enqueueOutboundCall({
    reason: "Check-in call",
    idempotencyKey: "req-1",
    nowMs: simNow + 1000,
    redis: mockRedis as never,
  });
  assert.equal(enqDup.ok, true);
  if (enqDup.ok) {
    assert.equal(enqDup.deduplicated, true);
    assert.equal(enqDup.call.callId, enq1.call.callId);
  }
  const enqBusy = await enqueueOutboundCall({
    reason: "Second concurrent call",
    idempotencyKey: "req-2",
    nowMs: simNow + 1000,
    redis: mockRedis as never,
  });
  assert.equal(enqBusy.ok, false);

  // 2. Atomic claim + duplicate claim prevention + heartbeat online/offline
  const claim1 = await recordHostHeartbeatAndClaim({
    hostId: "laptop-1",
    nowMs: simNow + 2000,
    redis: mockRedis as never,
  });
  assert.equal(claim1.call?.callId, enq1.call.callId);
  assert.equal(claim1.call?.status, "ringing");

  const claim2 = await recordHostHeartbeatAndClaim({
    hostId: "laptop-2",
    nowMs: simNow + 3000,
    redis: mockRedis as never,
  });
  assert.equal(claim2.call, null);

  const healthOnline = await getVoipHostHealth({ nowMs: simNow + 5000, redis: mockRedis as never });
  assert.equal(healthOnline.online, true);
  assert.equal(healthOnline.activeCall?.callId, enq1.call.callId);

  // Wrong host cannot ack
  const badAck = await ackOutboundCallState({
    callId: enq1.call.callId,
    hostId: "laptop-2",
    status: "connected",
    nowMs: simNow + 5000,
    redis: mockRedis as never,
  });
  assert.equal(badAck.ok, false);
  if (!badAck.ok) assert.equal(badAck.code, "CALL_OWNERSHIP_MISMATCH");

  // Owner acks rejected -> clears active key
  const rejAck = await ackOutboundCallState({
    callId: enq1.call.callId,
    hostId: "laptop-1",
    status: "rejected",
    nowMs: simNow + 6000,
    redis: mockRedis as never,
  });
  assert.equal(rejAck.ok, true);
  assert.equal(getVal(VOIP_OUTBOUND_ACTIVE_KEY, simNow + 6000), null);

  // 3. Expired call is skipped and marked expired
  simNow += 10_000;
  const expCall = await enqueueOutboundCall({
    reason: "Expires fast",
    ttlSeconds: 20,
    nowMs: simNow,
    redis: mockRedis as never,
  });
  assert.equal(expCall.ok, true);
  simNow += 25_000;
  const claimExpired = await recordHostHeartbeatAndClaim({
    hostId: "laptop-1",
    nowMs: simNow,
    redis: mockRedis as never,
  });
  assert.equal(claimExpired.call, null);
  assert.equal((lists.get(VOIP_OUTBOUND_QUEUE_KEY) || []).length, 0);

  // Heartbeat expires after 45s -> host offline
  const healthOffline = await getVoipHostHealth({
    nowMs: simNow + 50_000,
    redis: mockRedis as never,
  });
  assert.equal(healthOffline.online, false);
  assert.ok(VOIP_HOST_HEARTBEAT_KEY);

  // 4. Host bearer auth & Redis failure handling
  const prevAdmin = process.env.ULTRON_VOIP_ADMIN_TOKEN;
  process.env.ULTRON_VOIP_ADMIN_TOKEN = "admin-secret-123456";
  try {
    const unauth = verifyVoipHostAdminBearer(
      new Request("https://ultron.example.com/api/voip/host/poll", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token" },
      })
    );
    assert.equal(unauth.ok, false);
    assert.equal(unauth.status, 401);

    const authed = verifyVoipHostAdminBearer(
      new Request("https://ultron.example.com/api/voip/host/poll", {
        method: "POST",
        headers: { Authorization: "Bearer admin-secret-123456" },
      })
    );
    assert.equal(authed.ok, true);
  } finally {
    if (prevAdmin === undefined) delete process.env.ULTRON_VOIP_ADMIN_TOKEN;
    else process.env.ULTRON_VOIP_ADMIN_TOKEN = prevAdmin;
  }

  const failingRedis = {
    async chargeAndAssertBudget() {
      throw new ComputerQueueUnavailableError("Redis unavailable");
    },
  };
  await assert.rejects(
    () => enqueueOutboundCall({ redis: failingRedis as never }),
    /Redis unavailable/
  );
});

test("Phase 3 ULTRON speaks first: greeting triggered once after answer+connected+audio_ready, never before answer, never duplicated on reconnect, and serialized before user VAD", async () => {
  const http = await import("node:http");
  const nodePath = await import("node:path");
  const { createVoipServer } = (await import(
    nodePath.join(process.cwd(), "voip-server", "server.mjs")
  )) as {
    createVoipServer: (cfg: Record<string, unknown>) => {
      server: import("node:http").Server;
      callManager: { activeCall: { callId: string; state: string } | null };
      pollOutboundCallsOnce: () => Promise<{ callId: string; state: string } | null>;
    };
  };
  const { encodePcm16ToWav } = (await import(
    nodePath.join(process.cwd(), "voip-server", "audio-codec.mjs")
  )) as { encodePcm16ToWav: (pcm: Int16Array, sr?: number) => Buffer };

  const validWav = encodePcm16ToWav(new Int16Array(4800), 24000);
  const ackedStatuses: string[] = [];
  let turnEndpointHits = 0;
  let pendingClaimedCall: Record<string, unknown> | null = {
    callId: "call-out-01",
    reason: "Check-in",
    greetingText: "Hello Sir. ULTRON here. Your call is connected. How may I assist you?",
    status: "ringing",
  };

  const mockCloud = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/api/voip/host/poll") {
        const call = pendingClaimedCall;
        pendingClaimedCall = null;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, call }));
        return;
      }
      if (req.url === "/api/voip/host/ack") {
        const parsed = JSON.parse(body || "{}") as { status?: string };
        if (parsed.status) ackedStatuses.push(parsed.status);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.url === "/api/voip/turn") {
        turnEndpointHits += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            transcript: "Hi ULTRON",
            reply: "I am listening, Sir.",
            spokenReply: "I am listening, Sir.",
          })
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });

  await new Promise<void>((resolve) => mockCloud.listen(0, "127.0.0.1", resolve));
  const cloudPort = (mockCloud.address() as import("node:net").AddressInfo).port;

  const rtpEvents: string[] = [];
  const hooks: {
    onConnState: ((s: string) => void) | null;
    onUtterance: ((wav: Buffer) => Promise<void>) | null;
  } = { onConnState: null, onUtterance: null };

  const { server: voipServer, callManager, pollOutboundCallsOnce } = createVoipServer({
    host: "127.0.0.1",
    port: 0,
    voipSecret: "test-voip-secret-1234",
    adminToken: "test-admin-token-1234",
    appUrl: `http://127.0.0.1:${cloudPort}`,
    enablePolling: false,
    ringTimeoutMs: 120,
    ttsExecutors: {
      piper: async ({ cleanText }: { cleanText: string }) => {
        await new Promise((r) => setTimeout(r, 25));
        rtpEvents.push(`tts:${cleanText.slice(0, 12)}`);
        return validWav;
      },
    },
    createHostPeer: (opts: {
      callId: string;
      onConnectionState: (s: string) => void;
      onUtterance: (wav: Buffer) => Promise<void>;
    }) => {
      hooks.onConnState = opts.onConnectionState;
      hooks.onUtterance = opts.onUtterance;
      return {
        callId: opts.callId,
        closed: false,
        async handleOffer() {
          return "v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n";
        },
        async addIceCandidate() {},
        async streamWavAsRtp() {
          rtpEvents.push("rtp_start");
          await new Promise((r) => setTimeout(r, 30));
          rtpEvents.push("rtp_done");
        },
        async close() {
          this.closed = true;
        },
      };
    },
  });

  let sock: import("node:net").Socket | null = null;
  try {
    await new Promise<void>((resolve) => voipServer.listen(0, "127.0.0.1", resolve));
    const voipPort = (voipServer.address() as import("node:net").AddressInfo).port;
    const { token } = issueVoipCallToken({
      secret: "test-voip-secret-1234",
      subject: "android-test",
      role: "android_client",
      ttlSeconds: 120,
    });

    sock = await new Promise<import("node:net").Socket>((resolve, reject) => {
      const s = net.connect(voipPort, "127.0.0.1", () => {
        const key = Buffer.from("0123456789abcdef").toString("base64");
        s.write(
          `GET /ws?token=${encodeURIComponent(token)} HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${voipPort}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`
        );
      });
      s.once("data", () => resolve(s));
      s.once("error", reject);
    });

    const sendWsJson = (obj: Record<string, unknown>) => {
      const payload = Buffer.from(JSON.stringify(obj), "utf8");
      const mask = Buffer.from([1, 2, 3, 4]);
      const header = Buffer.alloc(payload.length < 126 ? 6 : 8);
      header[0] = 0x81;
      if (payload.length < 126) {
        header[1] = 0x80 | payload.length;
        mask.copy(header, 2);
      } else {
        header[1] = 0x80 | 126;
        header.writeUInt16BE(payload.length, 2);
        mask.copy(header, 4);
      }
      const masked = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
      sock!.write(Buffer.concat([header, masked]));
    };

    // 1. Poll claims outbound call -> ringing; greeting MUST NOT play before answer
    const claimed = await pollOutboundCallsOnce();
    assert.equal(claimed?.callId, "call-out-01");
    assert.equal(callManager.activeCall?.state, "ringing");
    assert.equal(rtpEvents.length, 0);

    // 2. Answer + offer + WebRTC connected + Android audio_ready -> greeting plays once without /api/voip/turn
    sendWsJson({ type: "call.answer", callId: "call-out-01" });
    sendWsJson({ type: "webrtc.offer", sdp: "v=0\r\n" });
    await new Promise((r) => setTimeout(r, 30));
    hooks.onConnState?.("connected");
    // Pre-greeting VAD before audio_ready/greeting must not jump ahead of greeting
    await hooks.onUtterance!(validWav);
    sendWsJson({ type: "call.audio_ready", callId: "call-out-01" });
    await new Promise((r) => setTimeout(r, 20));
    // Immediate user VAD after greeting starts should queue behind greeting rather than interrupting it
    const userTurnPromise = hooks.onUtterance!(validWav);

    await userTurnPromise;
    assert.equal(turnEndpointHits, 1); // Only the user turn hit /api/voip/turn, NOT the greeting!
    assert.deepEqual(rtpEvents, [
      "tts:Hello Sir. U",
      "rtp_start",
      "rtp_done",
      "tts:I am listeni",
      "rtp_start",
      "rtp_done",
    ]);

    // 3. Reconnect + duplicate audio_ready must NOT replay greeting
    sendWsJson({ type: "call.reconnect", callId: "call-out-01" });
    sendWsJson({ type: "call.audio_ready", callId: "call-out-01" });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(rtpEvents.filter((e) => e === "rtp_done").length, 2);

    // 4. Hangup acks ended
    sendWsJson({ type: "call.hangup", callId: "call-out-01" });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(ackedStatuses.includes("connecting"), true);
    assert.equal(ackedStatuses.includes("connected"), true);
    assert.equal(ackedStatuses.includes("ended"), true);

    // 5. Missed call ring timeout test
    pendingClaimedCall = {
      callId: "call-out-missed",
      reason: "Unanswered",
      greetingText: "Hello Sir.",
      status: "ringing",
    };
    await pollOutboundCallsOnce();
    assert.equal(callManager.activeCall?.state, "ringing");
    await new Promise((r) => setTimeout(r, 170));
    assert.equal(callManager.activeCall?.state, "missed");
    assert.equal(ackedStatuses.includes("missed"), true);
  } finally {
    sock?.destroy();
    await new Promise<void>((resolve) => voipServer.close(() => resolve()));
    await new Promise<void>((resolve) => mockCloud.close(() => resolve()));
  }
});

test("Proxy authorizes /api/voip/host/poll & /ack with host bearer, preserves /api/voip/turn & Core lock, and VoIP host polls immediately and recovers from HTTP errors", async () => {
  const http = await import("node:http");
  const nodePath = await import("node:path");
  const { NextRequest } = await import("next/server");
  const { proxy } = await import("../proxy");
  const { createVoipServer } = (await import(
    nodePath.join(process.cwd(), "voip-server", "server.mjs")
  )) as {
    createVoipServer: (cfg: Record<string, unknown>) => {
      server: import("node:http").Server;
    };
  };

  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ULTRON_ACCESS_PASSCODE: process.env.ULTRON_ACCESS_PASSCODE,
    ULTRON_VOIP_ADMIN_TOKEN: process.env.ULTRON_VOIP_ADMIN_TOKEN,
    ULTRON_VOIP_SECRET: process.env.ULTRON_VOIP_SECRET,
  };

  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    process.env.ULTRON_ACCESS_PASSCODE = "test-passcode-1234";
    process.env.ULTRON_VOIP_ADMIN_TOKEN = "host-admin-secret-987654";
    process.env.ULTRON_VOIP_SECRET = "voip-secret-1234567890";

    // 1. Valid host bearer passes /api/voip/host/poll and /api/voip/host/ack
    for (const p of ["/api/voip/host/poll", "/api/voip/host/ack"]) {
      const okRes = proxy(
        new NextRequest(`https://ultron.example.com${p}`, {
          method: "POST",
          headers: { Authorization: "Bearer host-admin-secret-987654" },
        })
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get("x-middleware-next"), "1");

      // Invalid/missing token rejected with 401
      const badRes = proxy(
        new NextRequest(`https://ultron.example.com${p}`, {
          method: "POST",
          headers: { Authorization: "Bearer wrong-token" },
        })
      );
      assert.equal(badRes.status, 401);
      const badJson = (await badRes.json()) as { code?: string };
      assert.equal(badJson.code, "INVALID_VOIP_HOST_TOKEN");

      const missingRes = proxy(
        new NextRequest(`https://ultron.example.com${p}`, { method: "POST" })
      );
      assert.equal(missingRes.status, 401);
    }

    // 2. /api/voip/turn still requires dual-factor session proof
    const turnNoSession = proxy(
      new NextRequest("https://ultron.example.com/api/voip/turn", {
        method: "POST",
        headers: { Authorization: "Bearer host-admin-secret-987654" },
      })
    );
    assert.equal(turnNoSession.status, 401);
    assert.equal(((await turnNoSession.json()) as { code?: string }).code, "LOCKED");

    // 3. Unrelated /api/voip/call, /api/voip/status, and /api/chat remain Core-locked
    for (const lockedPath of ["/api/voip/call", "/api/voip/status", "/api/chat"]) {
      const lockedRes = proxy(
        new NextRequest(`https://ultron.example.com${lockedPath}`, {
          method: "POST",
          headers: { Authorization: "Bearer host-admin-secret-987654" },
        })
      );
      assert.equal(lockedRes.status, 401);
      assert.equal(((await lockedRes.json()) as { code?: string }).code, "LOCKED");
    }

    // 4. VoIP host polls immediately on startup, logs HTTP errors safely, and keeps polling after 401/500
    let pollHits = 0;
    const mockCloud = http.createServer((req, res) => {
      if (req.url === "/api/voip/host/poll") {
        pollHits += 1;
        if (pollHits === 1) {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "Locked", code: "LOCKED" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, call: null }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockCloud.listen(0, "127.0.0.1", resolve));
    const cloudPort = (mockCloud.address() as import("node:net").AddressInfo).port;

    const origLog = console.log;
    const capturedLogs: string[] = [];
    console.log = (...args: unknown[]) => {
      capturedLogs.push(args.map((a) => String(a)).join(" "));
    };

    const { server: voipServer } = createVoipServer({
      host: "127.0.0.1",
      port: 0,
      voipSecret: "voip-secret-1234567890",
      adminToken: "super-secret-admin-token-xyz",
      appUrl: `http://127.0.0.1:${cloudPort}`,
      enablePolling: true,
      pollIntervalIdleMs: 35,
      pollIntervalActiveMs: 25,
    });

    try {
      await new Promise<void>((resolve) => voipServer.listen(0, "127.0.0.1", resolve));
      await new Promise((r) => setTimeout(r, 160));
      assert.ok(pollHits >= 2, `Expected immediate initial poll + adaptive retry, got ${pollHits}`);
      const logJoined = capturedLogs.join("\n");
      assert.equal(logJoined.includes("outbound.poll_http_error"), true);
      assert.equal(logJoined.includes("outbound.heartbeat_ok"), true);
      assert.equal(logJoined.includes("super-secret-admin-token-xyz"), false);
    } finally {
      console.log = origLog;
      await new Promise<void>((resolve) => voipServer.close(() => resolve()));
      await new Promise<void>((resolve) => mockCloud.close(() => resolve()));
    }
  } finally {
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else (process.env as Record<string, string | undefined>)[k] = v;
    }
  }
});

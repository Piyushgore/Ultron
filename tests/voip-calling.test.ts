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

    // Call route honestly reports HTTP incoming-call limitation
    const callRes = await callRoute.POST(
      new Request("http://localhost/api/voip/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "Check-in" }),
      })
    );
    assert.equal(callRes.status, 503);
    const callJson = (await callRes.json()) as { code?: string };
    assert.equal(callJson.code, "VOIP_HTTP_UNAVAILABLE_TAILNET_ONLY");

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

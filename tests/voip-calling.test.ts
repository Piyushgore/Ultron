import assert from "node:assert/strict";
import crypto from "node:crypto";
import net from "node:net";
import test from "node:test";
import {
  issueVoipCallToken,
  verifyVoipCallToken,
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
  const mod = (await import("../voip-server/server.mjs")) as unknown as {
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
          if (call.state === "connected") {
            // Simulate temporary disconnect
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

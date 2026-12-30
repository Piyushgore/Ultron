#!/usr/bin/env node
/**
 * ULTRON Phase 1 Lightweight Linux VoIP Signaling & Session Server
 * Zero external npm dependencies; designed for low RAM/CPU on Intel i3-6006U.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { VoipCallManager, verifyBearerAdminToken, verifyVoipToken } from "./auth.mjs";

const DEFAULT_CONFIG_PATH = path.join(os.homedir(), ".ultron-voip", "config.json");

function loadConfig() {
  const cfgPath = process.env.ULTRON_VOIP_CONFIG || DEFAULT_CONFIG_PATH;
  let fileCfg = {};
  if (fs.existsSync(cfgPath)) {
    fileCfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  }
  const port = Number(process.env.ULTRON_VOIP_PORT || fileCfg.port || 3478);
  const host = String(process.env.ULTRON_VOIP_HOST || fileCfg.host || "127.0.0.1");
  const voipSecret = String(process.env.ULTRON_VOIP_SECRET || fileCfg.voipSecret || "");
  const adminToken = String(process.env.ULTRON_VOIP_ADMIN_TOKEN || fileCfg.adminToken || "");
  return { port, host, voipSecret, adminToken, cfgPath };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

function encodeWsTextFrame(text) {
  const payload = Buffer.from(text, "utf8");
  const len = payload.length;
  if (len < 126) {
    return Buffer.concat([Buffer.from([0x81, len]), payload]);
  }
  if (len < 65536) {
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
    return Buffer.concat([header, payload]);
  }
  const header = Buffer.alloc(10);
  header[0] = 0x81;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(len), 2);
  return Buffer.concat([header, payload]);
}

function decodeWsFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset];
    const b1 = buffer[offset + 1];
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload = buffer.subarray(cursor + maskLen, cursor + maskLen + payloadLen);
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }
    messages.push({ opcode, payload });
    offset = cursor + maskLen + payloadLen;
  }
  return { messages, remaining: buffer.subarray(offset) };
}

export function createVoipServer(configOverride = null) {
  const cfg = configOverride || loadConfig();
  if (!cfg.voipSecret || !cfg.adminToken) {
    throw new Error(
      `Missing voipSecret or adminToken. Run voip-server/scripts/install.sh or set ULTRON_VOIP_SECRET and ULTRON_VOIP_ADMIN_TOKEN.`
    );
  }

  const callManager = new VoipCallManager();
  const consumedJtis = new Set();
  const peers = new Map(); // clientId -> { socket, role, sub }
  let reconnectGraceTimer = null;

  function broadcast(payload, excludeClientId = null) {
    const frame = encodeWsTextFrame(JSON.stringify(payload));
    for (const [cid, peer] of peers.entries()) {
      if (cid === excludeClientId) continue;
      if (!peer.socket.destroyed) {
        peer.socket.write(frame);
      }
    }
  }

  function sendToPeer(socket, payload) {
    if (!socket.destroyed) {
      socket.write(encodeWsTextFrame(JSON.stringify(payload)));
    }
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && reqUrl.pathname === "/health") {
      return sendJson(res, 200, {
        ok: true,
        service: "ultron-voip",
        uptimeSec: Math.round(process.uptime()),
      });
    }

    if (reqUrl.pathname.startsWith("/admin/")) {
      if (!verifyBearerAdminToken(req.headers.authorization, cfg.adminToken)) {
        return sendJson(res, 401, { error: "Unauthorized VoIP admin request." });
      }
    }

    if (req.method === "GET" && reqUrl.pathname === "/admin/status") {
      const mem = process.memoryUsage();
      return sendJson(res, 200, {
        online: true,
        connectedClients: peers.size,
        activeCall: callManager.activeCall,
        memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
        uptimeSec: Math.round(process.uptime()),
      });
    }

    if (req.method === "POST" && reqUrl.pathname === "/admin/call/outbound") {
      const androidPeers = Array.from(peers.values()).filter(
        (p) => p.role === "android_client"
      );
      if (androidPeers.length === 0) {
        return sendJson(res, 503, {
          error: "No Android device is currently connected to the VoIP server.",
          code: "ANDROID_OFFLINE",
        });
      }
      const body = await readJsonBody(req).catch(() => ({}));
      const resCall = callManager.startOutboundToAndroid(
        typeof body.reason === "string" && body.reason.trim()
          ? body.reason.trim().slice(0, 140)
          : "ULTRON incoming audio call"
      );
      if (!resCall.ok) {
        return sendJson(res, 409, { error: resCall.reason, call: resCall.call });
      }
      broadcast({ type: "call.incoming", call: resCall.call });
      return sendJson(res, 200, { ok: true, call: resCall.call });
    }

    return sendJson(res, 404, { error: "Not found." });
  });

  server.on("upgrade", (req, socket) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    if (reqUrl.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    const token = reqUrl.searchParams.get("token") || "";
    const auth = verifyVoipToken({
      token,
      secret: cfg.voipSecret,
      consumedJtis,
      consumeOnSuccess: true,
    });
    if (!auth.valid || !auth.payload) {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    const wsKey = req.headers["sec-websocket-key"];
    if (!wsKey || typeof wsKey !== "string") {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(wsKey + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
      .digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n",
      ].join("\r\n")
    );

    const clientId = crypto.randomUUID();
    peers.set(clientId, {
      socket,
      role: auth.payload.role,
      sub: auth.payload.sub,
    });

    if (reconnectGraceTimer) {
      clearTimeout(reconnectGraceTimer);
      reconnectGraceTimer = null;
    }

    sendToPeer(socket, {
      type: "session.ready",
      clientId,
      role: auth.payload.role,
      activeCall: callManager.activeCall,
    });

    let rxBuf = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      const { messages, remaining } = decodeWsFrames(rxBuf);
      rxBuf = remaining;

      for (const frame of messages) {
        if (frame.opcode === 0x8) {
          socket.end();
          return;
        }
        if (frame.opcode === 0x9) {
          // Ping -> Pong
          socket.write(Buffer.from([0x8a, 0x00]));
          continue;
        }
        if (frame.opcode !== 0x1) continue;

        let msg;
        try {
          msg = JSON.parse(frame.payload.toString("utf8"));
        } catch {
          continue;
        }

        if (msg.type === "ping") {
          sendToPeer(socket, { type: "pong", ts: Date.now() });
          continue;
        }

        if (msg.type === "call.initiate") {
          const started = callManager.startInboundFromAndroid();
          if (!started.ok) {
            sendToPeer(socket, { type: "call.error", error: started.reason, call: started.call });
          } else {
            // Audio-only call immediately moves to connecting -> connected for AI voice bridge
            broadcast({ type: "call.state", call: started.call });
            const connected = callManager.transition(started.call.callId, "connected");
            if (connected.ok) {
              broadcast({ type: "call.state", call: connected.call });
            }
          }
          continue;
        }

        if (msg.type === "call.answer" && msg.callId) {
          callManager.transition(msg.callId, "connecting");
          broadcast({ type: "call.state", call: callManager.activeCall });
          const res = callManager.transition(msg.callId, "connected");
          if (res.ok) broadcast({ type: "call.state", call: res.call });
          continue;
        }

        if (msg.type === "call.reject" && msg.callId) {
          const res = callManager.transition(msg.callId, "ended", "Rejected by user");
          if (res.ok) broadcast({ type: "call.state", call: res.call });
          continue;
        }

        if (msg.type === "call.hangup" && msg.callId) {
          const res = callManager.transition(msg.callId, "ended", "Ended by participant");
          if (res.ok) broadcast({ type: "call.state", call: res.call });
          continue;
        }

        if (msg.type === "call.reconnect" && msg.callId) {
          if (callManager.activeCall?.callId === msg.callId) {
            const res = callManager.transition(msg.callId, "connected", "Reconnected");
            if (res.ok) broadcast({ type: "call.state", call: res.call });
          }
          continue;
        }

        if (
          msg.type === "webrtc.offer" ||
          msg.type === "webrtc.answer" ||
          msg.type === "webrtc.ice"
        ) {
          broadcast({ ...msg, fromClientId: clientId }, clientId);
        }
      }
    });

    socket.on("end", () => {
      if (!socket.destroyed) {
        socket.end();
      }
    });

    socket.on("close", () => {
      peers.delete(clientId);
      if (
        callManager.activeCall &&
        ["connecting", "connected"].includes(callManager.activeCall.state) &&
        peers.size === 0
      ) {
        callManager.transition(
          callManager.activeCall.callId,
          "reconnecting",
          "Temporary network drop; waiting up to 30s for reconnect"
        );
        const callId = callManager.activeCall.callId;
        reconnectGraceTimer = setTimeout(() => {
          if (
            peers.size === 0 &&
            callManager.activeCall?.callId === callId &&
            callManager.activeCall.state === "reconnecting"
          ) {
            callManager.transition(callId, "failed", "Reconnect grace period expired");
          }
        }, 30_000);
      }
    });

    socket.on("error", () => {
      peers.delete(clientId);
    });
  });

  server.on("close", () => {
    if (reconnectGraceTimer) {
      clearTimeout(reconnectGraceTimer);
      reconnectGraceTimer = null;
    }
    for (const peer of peers.values()) {
      if (!peer.socket.destroyed) {
        peer.socket.destroy();
      }
    }
    peers.clear();
  });

  return { server, cfg, callManager };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { server, cfg } = createVoipServer();
  server.listen(cfg.port, cfg.host, () => {
    console.log(
      JSON.stringify({
        ts: new Date().toISOString(),
        msg: "ULTRON VoIP server listening",
        host: cfg.host,
        port: cfg.port,
      })
    );
  });
}

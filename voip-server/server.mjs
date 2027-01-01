#!/usr/bin/env node
/**
 * ULTRON Phase 1 Lightweight Linux VoIP Signaling & Session Server
 * Zero external npm dependencies; designed for low RAM/CPU on Intel i3-6006U.
 */
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { VoipCallManager, verifyBearerAdminToken, verifyVoipToken } from "./auth.mjs";
import { inspectWavAndEncode8kMulawFrames } from "./audio-codec.mjs";
import { synthesizeAssistantSpeechLocalWav, warmupLocalTts } from "./local-tts.mjs";
import { UltronWebRtcHostPeer, logVoip } from "./webrtc-host.mjs";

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
  const appUrl = String(process.env.ULTRON_APP_URL || fileCfg.appUrl || "").replace(/\/+$/, "");
  return { port, host, voipSecret, adminToken, appUrl, cfgPath };
}

function getTailnetUdpDiagnostics() {
  const ifaces = os.networkInterfaces();
  const tailnetIps = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === "IPv4" && !addr.internal && addr.address.startsWith("100.")) {
        tailnetIps.push({ iface: name, ip: addr.address });
      }
    }
  }
  return new Promise((resolve) => {
    const udp = dgram.createSocket("udp4");
    udp.once("error", (err) => {
      try {
        udp.close();
      } catch {
        // ignore
      }
      resolve({ tailnetIps, udpBindOk: false, error: err.message });
    });
    udp.bind(0, tailnetIps[0]?.ip || "0.0.0.0", () => {
      const address = udp.address();
      udp.close(() => {
        resolve({
          tailnetIps,
          udpBindOk: true,
          boundPort: typeof address === "object" ? address.port : null,
        });
      });
    });
  });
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

const DEFAULT_OUTBOUND_GREETING =
  "Hello Sir. ULTRON here. Your call is connected. How may I assist you?";
const ACTIVE_POLL_INTERVAL_MS = 5_000;
const IDLE_POLL_INTERVAL_MS = 30_000;
const OUTBOUND_RING_TIMEOUT_MS = 45_000;

  const callManager = new VoipCallManager();
  const consumedJtis = new Set();
  const peers = new Map(); // clientId -> { socket, role, sub }
  let reconnectGraceTimer = null;
  let serverClosing = false;
  let activeHostPeer = null;
  let activeHostOfferSeq = 0;
  let pendingIceQueue = [];
  let activeTurnToken = "";
  let turnQueueTail = Promise.resolve();
  let activeTurnEpoch = 0;
  let activeTurnAbortController = null;
  let callHistory = [];
  let pollTimer = null;
  let pollInFlight = false;
  const hostId = cfg.hostId || os.hostname() || "linux-voip-host";
  const outboundCallMeta = new Map();
  const greetingSpokenCallIds = new Set();
  let assistantVoicePrefs = {
    ttsProviderPreference: "auto",
    kokoroVoiceId: "am_michael",
    piperCandidateId: null,
  };

  function isTurnStale(callId, turnEpoch, signal) {
    return (
      Boolean(signal?.aborted) ||
      turnEpoch !== activeTurnEpoch ||
      !activeHostPeer ||
      activeHostPeer.closed ||
      activeHostPeer.callId !== callId ||
      (callManager.activeCall && callManager.activeCall.callId !== callId)
    );
  }

  async function closeHostPeer(reason = "unspecified") {
    activeHostOfferSeq += 1;
    activeTurnEpoch += 1;
    pendingIceQueue = [];
    if (activeTurnAbortController) {
      activeTurnAbortController.abort(reason);
      activeTurnAbortController = null;
    }
    if (activeHostPeer) {
      const p = activeHostPeer;
      activeHostPeer = null;
      logVoip("webrtc.host_closing", {
        callId: p.callId,
        reason,
        alreadyClosed: p.closed,
      });
      await p.close();
    }
  }

  function enqueueTurnForCall(wavBuf, callId) {
    const outMeta = outboundCallMeta.get(callId);
    if (outMeta && !outMeta.greetingTriggered && !greetingSpokenCallIds.has(callId)) {
      logVoip("turn.ignored_pre_greeting", { callId, wavBytes: wavBuf.length });
      return Promise.resolve();
    }
    const queuedEpoch = activeTurnEpoch;
    const run = turnQueueTail.then(async () => {
      if (isTurnStale(callId, queuedEpoch, null)) {
        logVoip("turn.discarded_before_start", {
          callId,
          wavBytes: wavBuf.length,
        });
        return;
      }
      const turnAbort = new AbortController();
      activeTurnAbortController = turnAbort;
      try {
        await handleIncomingUtterance(wavBuf, callId, queuedEpoch, turnAbort.signal);
      } finally {
        if (activeTurnAbortController === turnAbort) {
          activeTurnAbortController = null;
        }
      }
    });
    turnQueueTail = run.catch(() => {});
    return run;
  }

  function clearOutboundRingTimer(callId) {
    const meta = outboundCallMeta.get(callId);
    if (meta?.ringTimer) {
      clearTimeout(meta.ringTimer);
      meta.ringTimer = null;
    }
  }

  async function ackRemoteCallState(callId, status, reason = "", error = "") {
    const meta = outboundCallMeta.get(callId);
    if (!meta?.fromRedis || !cfg.appUrl || !cfg.adminToken) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const res = await fetch(`${cfg.appUrl}/api/voip/host/ack`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.adminToken}`,
        },
        body: JSON.stringify({ callId, hostId, status, reason, error }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const code =
          typeof errJson?.code === "string"
            ? errJson.code.slice(0, 64)
            : `HTTP_${res.status}`;
        logVoip("outbound.ack_http_error", { callId, status, httpStatus: res.status, code });
      }
    } catch (err) {
      logVoip("outbound.ack_error", {
        callId,
        status,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  }

  function enqueueGreetingForCall(callId, greetingText) {
    const queuedEpoch = activeTurnEpoch;
    const run = turnQueueTail.then(async () => {
      if (isTurnStale(callId, queuedEpoch, null)) {
        logVoip("call.greeting_discarded_stale", { callId, stage: "pre_synth" });
        return;
      }
      const turnAbort = new AbortController();
      activeTurnAbortController = turnAbort;
      try {
        logVoip("call.greeting_start", { callId });
        const localTts = await synthesizeAssistantSpeechLocalWav(greetingText, {
          ...assistantVoicePrefs,
          callId,
          signal: turnAbort.signal,
          log: logVoip,
          executors: cfg.ttsExecutors,
          kokoroTimeoutMs: cfg.ttsKokoroTimeoutMs,
          piperTimeoutMs: cfg.ttsPiperTimeoutMs,
          cooldownMs: cfg.ttsCooldownMs,
        });
        if (localTts.cancelled || isTurnStale(callId, queuedEpoch, turnAbort.signal)) {
          logVoip("call.greeting_discarded_stale", { callId, stage: "post_synth" });
          return;
        }
        if (!localTts.ok) {
          logVoip("call.greeting_failed", {
            callId,
            reason: localTts.reason,
            errors: localTts.errors,
          });
          broadcast({
            type: "call.error",
            callId,
            code: "TTS_FAILED",
            error: "ULTRON failed to synthesize the opening greeting.",
          });
          return;
        }

        callHistory.push({ role: "assistant", content: greetingText });
        broadcast({
          type: "call.transcript",
          callId,
          transcript: "",
          reply: greetingText,
        });

        await activeHostPeer.streamWavAsRtp(localTts.wav);
        logVoip("call.greeting_done", {
          callId,
          ttsProvider: localTts.provider,
          ttsDurationMs: localTts.durationMs,
        });
      } catch (err) {
        if (!turnAbort.signal.aborted && err?.name !== "AbortError") {
          logVoip("call.greeting_exception", {
            callId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        if (activeTurnAbortController === turnAbort) {
          activeTurnAbortController = null;
        }
      }
    });
    turnQueueTail = run.catch(() => {});
    return run;
  }

  function maybeTriggerOutboundGreeting(callId) {
    const meta = outboundCallMeta.get(callId);
    if (!meta) return;
    if (greetingSpokenCallIds.has(callId) || meta.greetingTriggered) return;
    if (!meta.answered || !meta.audioReady) return;
    if (!activeHostPeer || activeHostPeer.closed || activeHostPeer.callId !== callId) {
      return;
    }
    if (
      !callManager.activeCall ||
      callManager.activeCall.callId !== callId ||
      callManager.activeCall.state !== "connected"
    ) {
      return;
    }
    meta.greetingTriggered = true;
    greetingSpokenCallIds.add(callId);
    if (meta.audioFallbackTimer) {
      clearTimeout(meta.audioFallbackTimer);
      meta.audioFallbackTimer = null;
    }
    void enqueueGreetingForCall(callId, meta.greetingText || DEFAULT_OUTBOUND_GREETING);
  }

  async function pollOutboundCallsOnce() {
    if (serverClosing || pollInFlight || !cfg.appUrl || !cfg.adminToken) {
      return null;
    }
    pollInFlight = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const mem = process.memoryUsage();
      const res = await fetch(`${cfg.appUrl}/api/voip/host/poll`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.adminToken}`,
        },
        body: JSON.stringify({
          hostId,
          activeCallId: callManager.activeCall?.callId || null,
          connectedClients: peers.size,
          memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
          uptimeSec: Math.round(process.uptime()),
        }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const code =
          typeof errJson?.code === "string"
            ? errJson.code.slice(0, 64)
            : `HTTP_${res.status}`;
        logVoip("outbound.poll_http_error", { status: res.status, code });
        return null;
      }
      const data = await res.json().catch(() => ({}));
      const claimed = data?.call;
      logVoip("outbound.heartbeat_ok", {
        hostId,
        connectedClients: peers.size,
        hasClaimedCall: Boolean(claimed && claimed.callId),
      });
      if (!claimed || !claimed.callId) return null;

      const started = callManager.startOutboundToAndroid(
        claimed.reason || "ULTRON incoming audio call",
        claimed.callId,
        claimed.greetingText || DEFAULT_OUTBOUND_GREETING
      );
      if (!started.ok) {
        logVoip("outbound.claim_rejected_busy", {
          callId: claimed.callId,
          activeCallId: callManager.activeCall?.callId || null,
        });
        outboundCallMeta.set(claimed.callId, { fromRedis: true });
        await ackRemoteCallState(claimed.callId, "failed", "CALL_ALREADY_ACTIVE");
        return null;
      }

      const ringMs = Number(cfg.ringTimeoutMs || OUTBOUND_RING_TIMEOUT_MS);
      const ringTimer = setTimeout(() => {
        const cur = callManager.activeCall;
        if (cur && cur.callId === claimed.callId && cur.state === "ringing") {
          const missedRes = callManager.transition(
            claimed.callId,
            "missed",
            "No answer before ring timeout"
          );
          if (missedRes.ok) {
            broadcast({ type: "call.state", call: missedRes.call });
          }
          void ackRemoteCallState(
            claimed.callId,
            "missed",
            "No answer before ring timeout"
          );
          void closeHostPeer("ring_timeout");
        }
      }, ringMs);
      ringTimer.unref?.();

      outboundCallMeta.set(claimed.callId, {
        fromRedis: true,
        greetingText: claimed.greetingText || DEFAULT_OUTBOUND_GREETING,
        answered: false,
        audioReady: false,
        greetingTriggered: false,
        ringTimer,
        audioFallbackTimer: null,
      });

      logVoip("outbound.call_ringing", {
        callId: claimed.callId,
        connectedClients: peers.size,
      });
      broadcast({ type: "call.incoming", call: started.call });
      return started.call;
    } catch (err) {
      logVoip("outbound.poll_error", {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      clearTimeout(timer);
      pollInFlight = false;
    }
  }

  function scheduleNextPoll() {
    if (serverClosing || !cfg.appUrl || !cfg.adminToken || cfg.enablePolling === false) {
      return;
    }
    if (pollTimer) clearTimeout(pollTimer);
    const isActive =
      peers.size > 0 ||
      Boolean(
        callManager.activeCall &&
          ["ringing", "connecting", "connected", "reconnecting"].includes(
            callManager.activeCall.state
          )
      );
    const delayMs = isActive
      ? Number(cfg.pollIntervalActiveMs || ACTIVE_POLL_INTERVAL_MS)
      : Number(cfg.pollIntervalIdleMs || IDLE_POLL_INTERVAL_MS);
    pollTimer = setTimeout(() => {
      void pollOutboundCallsOnce().finally(() => {
        scheduleNextPoll();
      });
    }, delayMs);
    pollTimer.unref?.();
  }

  async function handleIncomingUtterance(wavBuf, callId, turnEpoch = activeTurnEpoch, signal = null) {
    if (!cfg.appUrl) {
      logVoip("turn.skipped_no_app_url", { callId, wavBytes: wavBuf.length });
      return;
    }
    if (isTurnStale(callId, turnEpoch, signal)) {
      logVoip("turn.discarded_stale", { callId, stage: "pre_fetch" });
      return;
    }
    try {
      logVoip("turn.request_start", { callId, wavBytes: wavBuf.length });
      const resp = await fetch(`${cfg.appUrl}/api/voip/turn`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.adminToken}`,
          ...(activeTurnToken
            ? { "X-Ultron-Voip-Session": activeTurnToken }
            : {}),
        },
        body: JSON.stringify({
          audioBase64: wavBuf.toString("base64"),
          mimeType: "audio/wav",
          history: callHistory.slice(-10),
          ...assistantVoicePrefs,
        }),
        ...(signal ? { signal } : {}),
      });
      logVoip("turn.response", { callId, status: resp.status });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => "");
        let errJson = {};
        try {
          errJson = errText ? JSON.parse(errText) : {};
        } catch {
          errJson = {};
        }
        logVoip("turn.http_error", {
          callId,
          status: resp.status,
          code: errJson.code || "HTTP_ERROR",
          detail: errText.slice(0, 200),
        });
        if (resp.status === 401 || resp.status === 403) {
          broadcast({
            type: "call.auth_error",
            callId,
            code: errJson.code || "LOCKED",
            error:
              errJson.error ||
              "ULTRON Core authentication failed. Unlock ULTRON and reconnect.",
          });
          if (callManager.activeCall?.callId === callId) {
            const failRes = callManager.transition(
              callId,
              "failed",
              errJson.error || "ULTRON Core authentication failed"
            );
            if (failRes.ok) broadcast({ type: "call.state", call: failRes.call });
          }
          void closeHostPeer("turn_auth_failed");
        }
        return;
      }
      const data = await resp.json();
      if (isTurnStale(callId, turnEpoch, signal)) {
        logVoip("turn.discarded_stale", { callId, stage: "post_fetch" });
        return;
      }
      if (!data.transcript) {
        logVoip("turn.empty_transcript", { callId });
        return;
      }

      logVoip("turn.transcript_ready", {
        callId,
        transcriptLen: data.transcript.length,
        replyLen: data.reply ? data.reply.length : 0,
      });

      callHistory.push({ role: "user", content: data.transcript });
      if (data.reply) {
        callHistory.push({ role: "assistant", content: data.reply });
      }
      broadcast({
        type: "call.transcript",
        callId,
        transcript: data.transcript,
        reply: data.reply,
      });

      let wavOut = null;
      let ttsProvider = data.ttsProviderUsed || null;
      let ttsDurationMs = 0;
      let wavMetadata = null;

      if (data.audioBase64) {
        const candidateWav = Buffer.from(data.audioBase64, "base64");
        try {
          const inspected = inspectWavAndEncode8kMulawFrames(candidateWav);
          if (!inspected?.frames?.length) {
            throw new Error("EMPTY_PCMU_FRAMES");
          }
          wavOut = candidateWav;
          wavMetadata = {
            sampleRate: inspected.sampleRate,
            channels: inspected.channels,
            bitsPerSample: inspected.bitsPerSample,
            audioDurationMs: Math.round((inspected.durationSec || 0) * 1000),
            pcmuFrames: inspected.frames.length,
            pcmuBytes: inspected.frames.length * 160,
          };
        } catch (wavErr) {
          logVoip("turn.tts_failed", {
            callId,
            reason: wavErr instanceof Error ? wavErr.message : "INVALID_CLOUD_WAV",
            ttsProvider,
          });
          broadcast({
            type: "call.error",
            callId,
            code: "TTS_FAILED",
            error: "ULTRON received invalid audio from the speech endpoint.",
          });
          return;
        }
      } else if (data.spokenReply) {
        const localTts = await synthesizeAssistantSpeechLocalWav(data.spokenReply, {
          ...assistantVoicePrefs,
          callId,
          signal,
          log: logVoip,
          executors: cfg.ttsExecutors,
          kokoroTimeoutMs: cfg.ttsKokoroTimeoutMs,
          piperTimeoutMs: cfg.ttsPiperTimeoutMs,
          cooldownMs: cfg.ttsCooldownMs,
        });
        if (localTts.cancelled || isTurnStale(callId, turnEpoch, signal)) {
          logVoip("turn.discarded_stale", {
            callId,
            stage: "post_tts",
            ttsProvider: localTts.provider || null,
            reason: localTts.reason || "CALL_ENDED",
          });
          return;
        }
        if (!localTts.ok) {
          logVoip("turn.tts_failed", {
            callId,
            reason: localTts.reason,
            errors: localTts.errors,
          });
          broadcast({
            type: "call.error",
            callId,
            code: "TTS_FAILED",
            error: "ULTRON generated a reply, but local speech synthesis failed or timed out.",
          });
          return;
        }
        wavOut = localTts.wav;
        ttsProvider = localTts.provider;
        ttsDurationMs = localTts.durationMs;
        wavMetadata = localTts.metadata;
      }

      logVoip("turn.tts_result", {
        callId,
        ttsProvider,
        ttsDurationMs,
        wavOutBytes: wavOut ? wavOut.length : 0,
        ...(wavMetadata || {}),
      });

      if (wavOut && !isTurnStale(callId, turnEpoch, signal)) {
        await activeHostPeer.streamWavAsRtp(wavOut);
      }
    } catch (err) {
      if (signal?.aborted || err?.name === "AbortError") {
        logVoip("turn.aborted", { callId, reason: String(signal?.reason || "aborted") });
        return;
      }
      logVoip("turn.exception", {
        callId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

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
        webrtcHostActive: Boolean(activeHostPeer && !activeHostPeer.closed),
        memoryRssMb: Number((mem.rss / (1024 * 1024)).toFixed(1)),
        uptimeSec: Math.round(process.uptime()),
      });
    }

    if (req.method === "GET" && reqUrl.pathname === "/admin/tailnet-check") {
      const diag = await getTailnetUdpDiagnostics();
      return sendJson(res, 200, {
        ...diag,
        note:
          diag.tailnetIps.length > 0
            ? "Tailnet 100.x interface found; UDP media binding verified."
            : "No Tailscale 100.x interface detected. Tailscale Serve only proxies HTTPS/WSS signaling, not WebRTC UDP media.",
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
    logVoip("ws.connected", { clientId, role: auth.payload.role, peerCount: peers.size });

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
    if (callManager.activeCall?.state === "ringing") {
      sendToPeer(socket, {
        type: "call.incoming",
        call: callManager.activeCall,
      });
    }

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
            // Stay in 'connecting' until actual WebRTC ICE/DTLS connectivity is established
            logVoip("call.initiate", { callId: started.call.callId, state: started.call.state });
            broadcast({ type: "call.state", call: started.call });
          }
          continue;
        }

        if (msg.type === "call.answer" && msg.callId) {
          clearOutboundRingTimer(msg.callId);
          const meta = outboundCallMeta.get(msg.callId);
          if (meta) meta.answered = true;
          const res = callManager.transition(msg.callId, "connecting");
          if (res.ok) {
            logVoip("call.answer", { callId: msg.callId, state: res.call.state });
            broadcast({ type: "call.state", call: res.call });
            void ackRemoteCallState(msg.callId, "connecting");
          }
          continue;
        }

        if (msg.type === "call.audio_ready" && msg.callId) {
          const meta = outboundCallMeta.get(msg.callId);
          if (meta) {
            meta.audioReady = true;
            maybeTriggerOutboundGreeting(msg.callId);
          }
          continue;
        }

        if (msg.type === "call.barge_in" && msg.callId) {
          activeTurnEpoch += 1;
          activeHostPeer?.stopPlayback();
          broadcast({ type: "call.interrupted", callId: msg.callId });
          logVoip("call.barge_in_ws", { callId: msg.callId });
          continue;
        }

        if (msg.type === "call.reject" && msg.callId) {
          clearOutboundRingTimer(msg.callId);
          const res = callManager.transition(msg.callId, "rejected", "Rejected by user");
          if (res.ok) broadcast({ type: "call.state", call: res.call });
          void ackRemoteCallState(msg.callId, "rejected", "Rejected by user");
          void closeHostPeer("call_rejected");
          callHistory = [];
          continue;
        }

        if (msg.type === "call.hangup" && msg.callId) {
          clearOutboundRingTimer(msg.callId);
          const res = callManager.transition(msg.callId, "ended", "Ended by participant");
          if (res.ok) broadcast({ type: "call.state", call: res.call });
          void ackRemoteCallState(msg.callId, "ended", "Ended by participant");
          void closeHostPeer("call_hangup");
          callHistory = [];
          continue;
        }

        if (msg.type === "call.voice_prefs" && msg.prefs) {
          assistantVoicePrefs = {
            ...assistantVoicePrefs,
            ...msg.prefs,
          };
          continue;
        }

        if (msg.type === "call.session_auth" && typeof msg.turnToken === "string") {
          activeTurnToken = msg.turnToken.trim();
          logVoip("call.session_auth_updated", { hasToken: Boolean(activeTurnToken) });
          continue;
        }

        if (msg.type === "call.reconnect" && msg.callId) {
          if (callManager.activeCall?.callId === msg.callId) {
            const res = callManager.transition(msg.callId, "connected", "Reconnected");
            if (res.ok) broadcast({ type: "call.state", call: res.call });
          }
          continue;
        }

        const hasExternalHost = Array.from(peers.values()).some(
          (p) => p.role === "ultron_host"
        );

        if (msg.type === "webrtc.offer" && msg.sdp && !hasExternalHost) {
          const callId = callManager.activeCall?.callId || "call-direct";
          logVoip("webrtc.offer_received", { callId });
          if (!cfg.ttsExecutors) {
            warmupLocalTts({ ...assistantVoicePrefs, callId, log: logVoip });
          }
          void (async () => {
            await closeHostPeer("new_webrtc_offer");
            const offerSeq = activeHostOfferSeq;
            const hostPeerOpts = {
              callId,
              onIceCandidate: (candidate) => {
                sendToPeer(socket, { type: "webrtc.ice", candidate });
              },
              onConnectionState: (state) => {
                if (hostPeer !== activeHostPeer) return;
                const cur = callManager.activeCall;
                if (!cur || cur.callId !== callId) return;
                if (state === "connected" && cur.state !== "connected") {
                  const res = callManager.transition(callId, "connected");
                  if (res.ok) broadcast({ type: "call.state", call: res.call });
                  void ackRemoteCallState(callId, "connected");
                  const meta = outboundCallMeta.get(callId);
                  if (meta && !meta.greetingTriggered) {
                    maybeTriggerOutboundGreeting(callId);
                    if (!meta.audioReady && !meta.audioFallbackTimer) {
                      meta.audioFallbackTimer = setTimeout(() => {
                        meta.audioReady = true;
                        maybeTriggerOutboundGreeting(callId);
                      }, 400);
                      meta.audioFallbackTimer.unref?.();
                    }
                  }
                } else if (state === "disconnected" && cur.state === "connected") {
                  const res = callManager.transition(
                    callId,
                    "reconnecting",
                    "WebRTC media temporarily disconnected"
                  );
                  if (res.ok) broadcast({ type: "call.state", call: res.call });
                } else if (state === "failed" && cur.state !== "failed") {
                  const res = callManager.transition(
                    callId,
                    "failed",
                    "WebRTC ICE/DTLS media connection failed (UDP may be blocked)"
                  );
                  if (res.ok) broadcast({ type: "call.state", call: res.call });
                } else if (
                  state === "closed" &&
                  cur.state !== "ended" &&
                  cur.state !== "failed"
                ) {
                  const res = callManager.transition(callId, "ended", "WebRTC peer closed");
                  if (res.ok) broadcast({ type: "call.state", call: res.call });
                }
              },
              onUtterance: (wavBuf) => enqueueTurnForCall(wavBuf, callId),
              onBargeIn: () => {
                activeTurnEpoch += 1;
                broadcast({ type: "call.interrupted", callId });
              },
            };
            const hostPeer = cfg.createHostPeer
              ? cfg.createHostPeer(hostPeerOpts)
              : new UltronWebRtcHostPeer(hostPeerOpts);
            activeHostPeer = hostPeer;
            const answer = await hostPeer.handleOffer(msg.sdp);
            if (offerSeq !== activeHostOfferSeq || hostPeer.closed) {
              return;
            }
            sendToPeer(socket, { type: "webrtc.answer", sdp: answer });
            logVoip("webrtc.answer_sent", { callId });

            // Apply any ICE candidates buffered while closeHostPeer/handleOffer ran
            const buffered = pendingIceQueue.splice(0);
            for (const item of buffered) {
              if (item.offerSeq === offerSeq) {
                await hostPeer.addIceCandidate(item.candidate).catch((err) => {
                  logVoip("webrtc.ice_apply_error", {
                    callId,
                    error: err instanceof Error ? err.message : String(err),
                  });
                });
              }
            }
          })().catch((err) => {
            logVoip("webrtc.offer_error", {
              callId,
              error: err instanceof Error ? err.message : String(err),
            });
            sendToPeer(socket, {
              type: "call.error",
              error: err instanceof Error ? err.message : "WebRTC host offer failed",
            });
          });
          continue;
        }

        if (msg.type === "webrtc.ice" && msg.candidate && !hasExternalHost) {
          if (activeHostPeer && !activeHostPeer.closed) {
            void activeHostPeer.addIceCandidate(msg.candidate).catch((err) => {
              logVoip("webrtc.ice_apply_error", {
                callId: activeHostPeer?.callId,
                error: err instanceof Error ? err.message : String(err),
              });
            });
          } else {
            pendingIceQueue.push({
              offerSeq: activeHostOfferSeq,
              candidate: msg.candidate,
            });
            logVoip("webrtc.ice_queued_pre_peer", {
              queuedCount: pendingIceQueue.length,
            });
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
      logVoip("ws.disconnected", { clientId, peerCount: peers.size });
      if (
        !serverClosing &&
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
        if (reconnectGraceTimer) clearTimeout(reconnectGraceTimer);
        reconnectGraceTimer = setTimeout(() => {
          if (
            peers.size === 0 &&
            callManager.activeCall?.callId === callId &&
            callManager.activeCall.state === "reconnecting"
          ) {
            callManager.transition(callId, "failed", "Reconnect grace period expired");
          }
        }, 30_000);
        reconnectGraceTimer.unref?.();
      }
    });

    socket.on("error", () => {
      peers.delete(clientId);
    });
  });

  if (cfg.appUrl && cfg.adminToken && cfg.enablePolling !== false) {
    void pollOutboundCallsOnce().finally(() => {
      scheduleNextPoll();
    });
  }

  server.on("close", () => {
    serverClosing = true;
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    for (const meta of outboundCallMeta.values()) {
      if (meta.ringTimer) clearTimeout(meta.ringTimer);
      if (meta.audioFallbackTimer) clearTimeout(meta.audioFallbackTimer);
    }
    if (reconnectGraceTimer) {
      clearTimeout(reconnectGraceTimer);
      reconnectGraceTimer = null;
    }
    void closeHostPeer("server_shutdown");
    for (const peer of peers.values()) {
      if (!peer.socket.destroyed) {
        peer.socket.destroy();
      }
    }
    peers.clear();
  });

  return { server, cfg, callManager, pollOutboundCallsOnce };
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

import crypto from "node:crypto";

export function verifyBearerAdminToken(authHeader, expectedAdminToken) {
  if (!expectedAdminToken || typeof authHeader !== "string") {
    return false;
  }
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return false;
  }
  const incoming = Buffer.from(match[1].trim(), "utf8");
  const expected = Buffer.from(expectedAdminToken.trim(), "utf8");
  if (incoming.length !== expected.length || incoming.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(incoming, expected);
}

export function verifyVoipToken({
  token,
  secret,
  nowMs = Date.now(),
  consumedJtis = null,
  consumeOnSuccess = false,
}) {
  if (!token || !secret) {
    return { valid: false, reason: "MISSING_TOKEN_OR_SECRET" };
  }
  const parts = String(token).split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return { valid: false, reason: "MALFORMED_TOKEN" };
  }
  const [, encoded, sig] = parts;
  if (!encoded || !sig) {
    return { valid: false, reason: "MALFORMED_TOKEN" };
  }
  const expectedSig = crypto.createHmac("sha256", secret).update(encoded).digest();
  const actualSig = Buffer.from(sig, "base64url");
  if (
    expectedSig.length !== actualSig.length ||
    !crypto.timingSafeEqual(expectedSig, actualSig)
  ) {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { valid: false, reason: "INVALID_PAYLOAD" };
  }

  if (parsed.v !== 1 || !parsed.jti || !parsed.sub || typeof parsed.exp !== "number") {
    return { valid: false, reason: "INVALID_CLAIMS" };
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (nowSec >= parsed.exp) {
    return { valid: false, reason: "TOKEN_EXPIRED" };
  }
  if (consumedJtis && consumedJtis.has(parsed.jti)) {
    return { valid: false, reason: "TOKEN_REPLAYED" };
  }
  if (consumeOnSuccess && consumedJtis) {
    consumedJtis.add(parsed.jti);
  }
  return { valid: true, payload: parsed };
}

export class VoipCallManager {
  constructor() {
    this.activeCall = null;
  }

  startOutboundToAndroid(
    reason = "ULTRON incoming audio call",
    callIdOverride = null,
    greetingText = null
  ) {
    if (
      this.activeCall &&
      ["ringing", "connecting", "connected", "reconnecting"].includes(
        this.activeCall.state
      )
    ) {
      return { ok: false, reason: "CALL_ALREADY_ACTIVE", call: this.activeCall };
    }
    const now = new Date().toISOString();
    this.activeCall = {
      callId: callIdOverride || `call-${crypto.randomUUID().slice(0, 8)}`,
      direction: "outbound_to_android",
      state: "ringing",
      reason,
      ...(greetingText ? { greetingText } : {}),
      startedAt: now,
      updatedAt: now,
    };
    return { ok: true, call: this.activeCall };
  }

  startInboundFromAndroid() {
    if (
      this.activeCall &&
      ["ringing", "connecting", "connected", "reconnecting"].includes(
        this.activeCall.state
      )
    ) {
      return { ok: false, reason: "CALL_ALREADY_ACTIVE", call: this.activeCall };
    }
    const now = new Date().toISOString();
    this.activeCall = {
      callId: `call-${crypto.randomUUID().slice(0, 8)}`,
      direction: "inbound_to_ultron",
      state: "connecting",
      startedAt: now,
      updatedAt: now,
    };
    return { ok: true, call: this.activeCall };
  }

  transition(callId, nextState, reason) {
    if (!this.activeCall || this.activeCall.callId !== callId) {
      return { ok: false, reason: "CALL_NOT_FOUND" };
    }
    const now = new Date().toISOString();
    const isTerminal =
      nextState === "ended" ||
      nextState === "failed" ||
      nextState === "missed" ||
      nextState === "rejected";
    this.activeCall = {
      ...this.activeCall,
      state: nextState,
      ...(reason ? { reason } : {}),
      updatedAt: now,
      ...(isTerminal ? { endedAt: now } : {}),
    };
    return { ok: true, call: this.activeCall };
  }
}

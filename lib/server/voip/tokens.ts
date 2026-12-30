import crypto from "node:crypto";
import type { VoipRole, VoipTokenPayload } from "./types";

const MAX_TTL_SECONDS = 300;
const DEFAULT_TTL_SECONDS = 120;

export function getVoipConfig() {
  const httpUrl = (process.env.ULTRON_VOIP_HTTP_URL || "").trim().replace(/\/+$/, "");
  const wsUrl = (process.env.ULTRON_VOIP_WS_URL || "").trim().replace(/\/+$/, "");
  const secret = (process.env.ULTRON_VOIP_SECRET || "").trim();
  const adminToken = (process.env.ULTRON_VOIP_ADMIN_TOKEN || "").trim();

  const wsConfigured = Boolean(wsUrl && secret);
  const turnConfigured = Boolean(adminToken);
  const httpAdminConfigured = Boolean(httpUrl && adminToken);
  const configured = Boolean(httpUrl && wsUrl && secret && adminToken);
  return {
    configured,
    wsConfigured,
    turnConfigured,
    httpAdminConfigured,
    httpUrl,
    wsUrl,
    secret,
    adminToken,
  };
}

export function issueVoipCallToken(params: {
  secret: string;
  subject: string;
  role: VoipRole;
  callId?: string;
  ttlSeconds?: number;
  nowMs?: number;
}): { token: string; payload: VoipTokenPayload } {
  if (!params.secret || params.secret.length < 16) {
    throw new Error("ULTRON_VOIP_SECRET must be at least 16 characters.");
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = Math.min(
    MAX_TTL_SECONDS,
    Math.max(15, Math.round(params.ttlSeconds ?? DEFAULT_TTL_SECONDS))
  );
  const payload: VoipTokenPayload = {
    v: 1,
    jti: crypto.randomUUID(),
    sub: params.subject,
    role: params.role,
    ...(params.callId ? { callId: params.callId } : {}),
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", params.secret)
    .update(encoded)
    .digest("base64url");
  return {
    token: `v1.${encoded}.${sig}`,
    payload,
  };
}

export function verifyVoipCallToken(params: {
  token: string;
  secret: string;
  nowMs?: number;
  consumedJtis?: Set<string>;
  consumeOnSuccess?: boolean;
}): { valid: boolean; payload?: VoipTokenPayload; reason?: string } {
  if (!params.token || !params.secret) {
    return { valid: false, reason: "MISSING_TOKEN_OR_SECRET" };
  }
  const parts = params.token.split(".");
  if (parts.length !== 3 || parts[0] !== "v1") {
    return { valid: false, reason: "MALFORMED_TOKEN" };
  }
  const [, encoded, sig] = parts;
  if (!encoded || !sig) {
    return { valid: false, reason: "MALFORMED_TOKEN" };
  }
  const expectedSig = crypto
    .createHmac("sha256", params.secret)
    .update(encoded)
    .digest();
  const actualSig = Buffer.from(sig, "base64url");
  if (
    expectedSig.length !== actualSig.length ||
    !crypto.timingSafeEqual(expectedSig, actualSig)
  ) {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }

  let parsed: VoipTokenPayload;
  try {
    parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8")
    ) as VoipTokenPayload;
  } catch {
    return { valid: false, reason: "INVALID_PAYLOAD" };
  }

  if (parsed.v !== 1 || !parsed.jti || !parsed.sub || typeof parsed.exp !== "number") {
    return { valid: false, reason: "INVALID_CLAIMS" };
  }
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  if (nowSec >= parsed.exp) {
    return { valid: false, reason: "TOKEN_EXPIRED" };
  }
  if (params.consumedJtis?.has(parsed.jti)) {
    return { valid: false, reason: "TOKEN_REPLAYED" };
  }
  if (params.consumeOnSuccess && params.consumedJtis) {
    params.consumedJtis.add(parsed.jti);
  }
  return { valid: true, payload: parsed };
}

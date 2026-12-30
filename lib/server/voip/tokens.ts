import crypto from "node:crypto";
import { getAccessPasscodeConfig, getSessionSecret } from "@/lib/env";
import type { VoipRole, VoipTokenPayload } from "./types";

const MAX_TTL_SECONDS = 300;
const DEFAULT_TTL_SECONDS = 120;
const MAX_TURN_SESSION_TTL_SECONDS = 3600;
const DEFAULT_TURN_SESSION_TTL_SECONDS = 1800;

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

function getVoipTurnSigningKey(voipSecret: string, sessionSecret: string): string {
  return `${voipSecret}:${sessionSecret}`;
}

export function issueVoipTurnSessionToken(params: {
  voipSecret: string;
  sessionSecret?: string;
  subject?: string;
  ttlSeconds?: number;
  nowMs?: number;
}): { turnToken: string; expiresAt: number } {
  if (!params.voipSecret || params.voipSecret.length < 16) {
    throw new Error("ULTRON_VOIP_SECRET must be at least 16 characters.");
  }
  const sSecret = params.sessionSecret ?? getSessionSecret();
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const ttl = Math.min(
    MAX_TURN_SESSION_TTL_SECONDS,
    Math.max(60, Math.round(params.ttlSeconds ?? DEFAULT_TURN_SESSION_TTL_SECONDS))
  );
  const payload = {
    v: 1,
    scope: "voip_turn",
    sub: params.subject ?? "boss",
    jti: crypto.randomUUID(),
    iat: nowSec,
    exp: nowSec + ttl,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", getVoipTurnSigningKey(params.voipSecret, sSecret))
    .update(encoded)
    .digest("base64url");
  return {
    turnToken: `vt1.${encoded}.${sig}`,
    expiresAt: payload.exp * 1000,
  };
}

export function verifyVoipHostAdminBearer(request: Request): {
  ok: boolean;
  status: number;
  code: string;
  error: string;
} {
  const cfg = getVoipConfig();
  if (!cfg.turnConfigured || !cfg.adminToken) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_HOST_TOKEN",
      error: "VoIP host authentication is not configured.",
    };
  }
  const authHeader = request.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_HOST_TOKEN",
      error: "Missing VoIP host bearer token.",
    };
  }
  const incomingAdmin = Buffer.from(match[1].trim(), "utf8");
  const expectedAdmin = Buffer.from(cfg.adminToken, "utf8");
  if (
    incomingAdmin.length !== expectedAdmin.length ||
    !crypto.timingSafeEqual(incomingAdmin, expectedAdmin)
  ) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_HOST_TOKEN",
      error: "Invalid VoIP host credentials.",
    };
  }
  return { ok: true, status: 200, code: "OK", error: "" };
}

export function verifyVoipTurnAuthRequest(
  request: Request,
  deps?: {
    nowMs?: number;
    sessionSecret?: string;
    passcodeConfigured?: boolean;
    nodeEnv?: string;
  }
): {
  ok: boolean;
  status: number;
  code: string;
  error: string;
  sub?: string;
} {
  const passcodeConfigured =
    deps?.passcodeConfigured ?? getAccessPasscodeConfig().configured;
  const nodeEnv = deps?.nodeEnv ?? process.env.NODE_ENV;
  if (!passcodeConfigured && nodeEnv === "production") {
    return {
      ok: false,
      status: 401,
      code: "PASSCODE_UNCONFIGURED",
      error: "ULTRON_ACCESS_PASSCODE is not configured. Locked in fail-closed mode.",
    };
  }

  const cfg = getVoipConfig();
  if (!cfg.turnConfigured || !cfg.adminToken) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_HOST_TOKEN",
      error: "VoIP host authentication is not configured.",
    };
  }

  const authHeader = request.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_HOST_TOKEN",
      error: "Missing VoIP host bearer token.",
    };
  }
  const incomingAdmin = Buffer.from(match[1].trim(), "utf8");
  const expectedAdmin = Buffer.from(cfg.adminToken, "utf8");
  if (
    incomingAdmin.length !== expectedAdmin.length ||
    !crypto.timingSafeEqual(incomingAdmin, expectedAdmin)
  ) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_HOST_TOKEN",
      error: "Invalid VoIP host credentials.",
    };
  }

  const turnToken = (request.headers.get("x-ultron-voip-session") || "").trim();
  if (!turnToken || !cfg.secret) {
    return {
      ok: false,
      status: 401,
      code: "LOCKED",
      error: "Ultron Core VoIP session is missing. Authenticate in the app first.",
    };
  }

  const parts = turnToken.split(".");
  if (parts.length !== 3 || parts[0] !== "vt1" || !parts[1] || !parts[2]) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_SESSION",
      error: "Malformed VoIP session token.",
    };
  }

  const sSecret = deps?.sessionSecret ?? getSessionSecret();
  const expectedSig = crypto
    .createHmac("sha256", getVoipTurnSigningKey(cfg.secret, sSecret))
    .update(parts[1])
    .digest();
  const actualSig = Buffer.from(parts[2], "base64url");
  if (
    expectedSig.length !== actualSig.length ||
    !crypto.timingSafeEqual(expectedSig, actualSig)
  ) {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_SESSION",
      error: "Invalid VoIP session signature.",
    };
  }

  let parsed: { scope?: string; sub?: string; exp?: number };
  try {
    parsed = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8")
    ) as { scope?: string; sub?: string; exp?: number };
  } catch {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_SESSION",
      error: "Invalid VoIP session payload.",
    };
  }

  if (parsed.scope !== "voip_turn") {
    return {
      ok: false,
      status: 401,
      code: "INVALID_VOIP_SESSION",
      error: "Invalid VoIP session scope.",
    };
  }
  if (parsed.sub !== "boss") {
    return {
      ok: false,
      status: 403,
      code: "UNAUTHORIZED_USER",
      error: "User is not authorized to access ULTRON Core.",
    };
  }
  const nowSec = Math.floor((deps?.nowMs ?? Date.now()) / 1000);
  if (typeof parsed.exp !== "number" || nowSec >= parsed.exp) {
    return {
      ok: false,
      status: 401,
      code: "VOIP_SESSION_EXPIRED",
      error: "VoIP user session expired. Unlock ULTRON and reconnect the call.",
    };
  }

  return {
    ok: true,
    status: 200,
    code: "OK",
    error: "",
    sub: parsed.sub,
  };
}

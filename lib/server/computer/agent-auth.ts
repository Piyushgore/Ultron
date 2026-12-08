import crypto from "node:crypto";
import { getAgentConfig } from "@/lib/env";
import { getComputerKeys } from "@/lib/server/computer/keys";

const MAX_CLOCK_SKEW_MS = 60_000;
const NONCE_TTL_SECONDS = 120;

export interface AgentAuthConfigOverride {
  agentToken?: string | null;
  agentTokenPrevious?: string | null;
  keyPrefix?: string;
}

export type NonceConsumeFn = (nonceKey: string, ttlSeconds: number) => Promise<boolean>;

function timingSafeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function matchAgentBearerToken(
  bearerToken: string | null | undefined,
  override?: AgentAuthConfigOverride
): string | null {
  if (!bearerToken) {
    return null;
  }
  const cfg = getAgentConfig();
  const primary =
    override?.agentToken !== undefined ? override.agentToken : cfg.agentToken;
  const previous =
    override?.agentTokenPrevious !== undefined
      ? override.agentTokenPrevious
      : cfg.agentTokenPrevious;

  if (primary && timingSafeMatch(bearerToken, primary)) {
    return primary;
  }
  if (previous && timingSafeMatch(bearerToken, previous)) {
    return previous;
  }
  return null;
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) {
    return null;
  }
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

export function computeAgentRequestSignature(params: {
  token: string;
  timestamp: string;
  nonce: string;
  method: string;
  pathname: string;
  rawBody: string;
}): string {
  const bodySha256 = crypto
    .createHash("sha256")
    .update(params.rawBody, "utf8")
    .digest("hex");
  const canonical = `${params.timestamp}.${params.nonce}.${params.method.toUpperCase()}.${params.pathname}.${bodySha256}`;
  return crypto
    .createHmac("sha256", params.token)
    .update(canonical, "utf8")
    .digest("hex");
}

export interface InvalidAgentTokenDiagnostics {
  vercelEnv: string | null;
  primaryConfigured: boolean;
  previousConfigured: boolean;
  bearerReceived: boolean;
  configuredPrimaryLength: number;
  incomingBearerLength: number;
  primaryMatched: boolean;
  previousMatched: boolean;
  vercelGitCommitSha: string | null;
}

/**
 * TEMPORARY diagnostic helper for INVALID_AGENT_TOKEN failures.
 * Never includes secret values, headers, signatures, cookies, or request bodies.
 */
export function buildInvalidAgentTokenDiagnostics(params: {
  primary: string | null | undefined;
  previous: string | null | undefined;
  bearer: string | null | undefined;
}): InvalidAgentTokenDiagnostics {
  const primary = params.primary ?? "";
  const previous = params.previous ?? "";
  const bearer = params.bearer ?? "";

  return {
    vercelEnv: process.env.VERCEL_ENV || null,
    primaryConfigured: Boolean(primary),
    previousConfigured: Boolean(previous),
    bearerReceived: Boolean(bearer),
    configuredPrimaryLength: primary ? primary.length : 0,
    incomingBearerLength: bearer ? bearer.length : 0,
    primaryMatched: Boolean(primary && bearer && timingSafeMatch(bearer, primary)),
    previousMatched: Boolean(previous && bearer && timingSafeMatch(bearer, previous)),
    vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
  };
}

export function verifyAgentProxyHeaders(
  request: Request,
  override?: AgentAuthConfigOverride & { nowMs?: number }
): { ok: boolean; status: number; code: string; matchedToken?: string } {
  const cfg = getAgentConfig();
  const primary =
    override?.agentToken !== undefined ? override.agentToken : cfg.agentToken;
  const previous =
    override?.agentTokenPrevious !== undefined
      ? override.agentTokenPrevious
      : cfg.agentTokenPrevious;

  if (!primary && !previous) {
    return { ok: false, status: 401, code: "AGENT_TOKEN_UNCONFIGURED" };
  }

  const bearer = extractBearerToken(request);
  const matchedToken = matchAgentBearerToken(bearer, override);
  if (!matchedToken) {
    console.warn(
      "[agent-auth-diag] INVALID_AGENT_TOKEN",
      buildInvalidAgentTokenDiagnostics({ primary, previous, bearer })
    );
    return { ok: false, status: 401, code: "INVALID_AGENT_TOKEN" };
  }

  const tsRaw = request.headers.get("x-ultron-timestamp");
  const nonce = request.headers.get("x-ultron-nonce");
  const sig = request.headers.get("x-ultron-signature");

  if (!tsRaw || !nonce || !sig) {
    return { ok: false, status: 401, code: "MISSING_AGENT_SIGNATURE_HEADERS" };
  }

  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(nonce)) {
    return { ok: false, status: 401, code: "INVALID_AGENT_NONCE" };
  }

  const tsNum = Number(tsRaw);
  const now = override?.nowMs ?? Date.now();
  if (!Number.isFinite(tsNum) || Math.abs(now - tsNum) > MAX_CLOCK_SKEW_MS) {
    return { ok: false, status: 401, code: "AGENT_TIMESTAMP_EXPIRED" };
  }

  return { ok: true, status: 200, code: "OK", matchedToken };
}

export async function verifySignedAgentRequest(params: {
  request: Request;
  rawBody: string;
  consumeNonce: NonceConsumeFn;
  override?: AgentAuthConfigOverride & { nowMs?: number };
}): Promise<{ ok: boolean; status: number; code: string }> {
  const headerCheck = verifyAgentProxyHeaders(params.request, params.override);
  if (!headerCheck.ok || !headerCheck.matchedToken) {
    return {
      ok: false,
      status: headerCheck.status,
      code: headerCheck.code,
    };
  }

  const timestamp = params.request.headers.get("x-ultron-timestamp")!;
  const nonce = params.request.headers.get("x-ultron-nonce")!;
  const actualSig = params.request.headers.get("x-ultron-signature")!;
  const pathname = new URL(params.request.url).pathname;

  const expectedSig = computeAgentRequestSignature({
    token: headerCheck.matchedToken,
    timestamp,
    nonce,
    method: params.request.method,
    pathname,
    rawBody: params.rawBody,
  });

  if (actualSig.length !== expectedSig.length) {
    return { ok: false, status: 401, code: "INVALID_AGENT_SIGNATURE" };
  }

  try {
    const sigMatch = crypto.timingSafeEqual(
      Buffer.from(actualSig, "hex"),
      Buffer.from(expectedSig, "hex")
    );
    if (!sigMatch) {
      return { ok: false, status: 401, code: "INVALID_AGENT_SIGNATURE" };
    }
  } catch {
    return { ok: false, status: 401, code: "INVALID_AGENT_SIGNATURE" };
  }

  const keys = getComputerKeys(params.override?.keyPrefix);
  const fresh = await params.consumeNonce(
    keys.nonceKey(nonce),
    NONCE_TTL_SECONDS
  );
  if (!fresh) {
    return { ok: false, status: 409, code: "REPLAY_DETECTED" };
  }

  return { ok: true, status: 200, code: "OK" };
}

import crypto from "node:crypto";
import { getCloudWorkerConfig } from "@/lib/env";

const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_JWKS_URL =
  "https://token.actions.githubusercontent.com/.well-known/jwks";
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;

export interface GitHubOidcClaims {
  iss: string;
  aud: string | string[];
  sub?: string;
  exp: number;
  iat: number;
  repository: string;
  repository_owner?: string;
  event_name: string;
  ref: string;
  run_id: string;
  run_attempt?: string;
  workflow?: string;
  workflow_ref?: string;
  job_workflow_ref?: string;
  sha?: string;
}

export interface JwkKey {
  kid: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

export interface OidcVerifyDeps {
  fetchFn?: typeof fetch;
  now?: () => number;
  configOverride?: {
    owner: string;
    repository: string;
    workflow: string;
    ref: string;
    oidcAudience: string;
  };
  jwksOverride?: JwkKey[];
}

let cachedJwks: { keys: JwkKey[]; fetchedAt: number } | null = null;

function decodeBase64UrlJson<T>(segment: string): T {
  const json = Buffer.from(segment, "base64url").toString("utf8");
  return JSON.parse(json) as T;
}

async function getGitHubJwks(
  fetchFn: typeof fetch,
  forceRefresh = false,
  nowMs = Date.now()
): Promise<JwkKey[]> {
  if (
    !forceRefresh &&
    cachedJwks &&
    nowMs - cachedJwks.fetchedAt < JWKS_CACHE_TTL_MS
  ) {
    return cachedJwks.keys;
  }

  const res = await fetchFn(GITHUB_JWKS_URL, { cache: "no-store" });
  if (!res.ok) {
    throw new Error(`Failed to fetch GitHub OIDC JWKS (${res.status}).`);
  }
  const body = (await res.json()) as { keys?: JwkKey[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error("GitHub OIDC JWKS response contained no signing keys.");
  }
  cachedJwks = { keys: body.keys, fetchedAt: nowMs };
  return body.keys;
}

export async function verifyGitHubOidcToken(
  authorizationHeader: string | null | undefined,
  deps: OidcVerifyDeps = {}
): Promise<GitHubOidcClaims> {
  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    throw new Error("Missing Bearer OIDC token.");
  }
  const token = authorizationHeader.slice("Bearer ".length).trim();
  const parts = token.split(".");
  if (parts.length !== 3) {
    throw new Error("Malformed OIDC JWT.");
  }

  const [headerB64, payloadB64, sigB64] = parts;
  const header = decodeBase64UrlJson<{ alg?: string; kid?: string }>(headerB64);
  if (header.alg !== "RS256" || !header.kid) {
    throw new Error("Unsupported OIDC JWT algorithm or missing kid.");
  }

  const nowMs = (deps.now ?? Date.now)();
  const fetchFn = deps.fetchFn ?? fetch;

  let jwk: JwkKey | undefined;
  if (deps.jwksOverride) {
    jwk = deps.jwksOverride.find((k) => k.kid === header.kid);
  } else {
    const keys = await getGitHubJwks(fetchFn, false, nowMs);
    jwk = keys.find((k) => k.kid === header.kid);
    if (!jwk) {
      // Support key rotation by refreshing JWKS once on unknown kid
      const refreshed = await getGitHubJwks(fetchFn, true, nowMs);
      jwk = refreshed.find((k) => k.kid === header.kid);
    }
  }

  if (!jwk) {
    throw new Error("Unknown GitHub OIDC signing key.");
  }

  const publicKey = crypto.createPublicKey({
    key: jwk as unknown as crypto.JsonWebKey,
    format: "jwk",
  });
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signature = Buffer.from(sigB64, "base64url");
  const sigValid = crypto.verify(
    "RSA-SHA256",
    signingInput,
    publicKey,
    signature
  );
  if (!sigValid) {
    throw new Error("Invalid OIDC JWT signature.");
  }

  const claims = decodeBase64UrlJson<GitHubOidcClaims>(payloadB64);
  const cfg = deps.configOverride ?? getCloudWorkerConfig();
  if (!cfg.owner || !cfg.repository) {
    throw new Error("Cloud worker repository is not configured on ULTRON.");
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (claims.iss !== GITHUB_OIDC_ISSUER) {
    throw new Error("Invalid OIDC issuer.");
  }
  const audMatch = Array.isArray(claims.aud)
    ? claims.aud.includes(cfg.oidcAudience)
    : claims.aud === cfg.oidcAudience;
  if (!audMatch) {
    throw new Error("Invalid OIDC audience.");
  }
  if (!Number.isFinite(claims.exp) || claims.exp < nowSec - 30) {
    throw new Error("Expired OIDC token.");
  }
  if (!Number.isFinite(claims.iat) || claims.iat > nowSec + 30) {
    throw new Error("OIDC token issued in the future.");
  }

  const expectedRepo = `${cfg.owner}/${cfg.repository}`;
  if (claims.repository !== expectedRepo) {
    throw new Error("OIDC repository mismatch.");
  }
  if (claims.event_name !== "workflow_dispatch") {
    throw new Error("OIDC event_name must be workflow_dispatch.");
  }
  const expectedRef = `refs/heads/${cfg.ref}`;
  if (claims.ref !== expectedRef) {
    throw new Error("OIDC branch ref mismatch.");
  }

  const wfRef = claims.job_workflow_ref || claims.workflow_ref || "";
  const expectedWfPrefix = `${expectedRepo}/.github/workflows/${cfg.workflow}@`;
  if (!wfRef.startsWith(expectedWfPrefix)) {
    throw new Error("OIDC workflow identity mismatch.");
  }
  if (!claims.run_id) {
    throw new Error("Missing GitHub run_id claim.");
  }

  return claims;
}

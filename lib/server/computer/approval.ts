import crypto from "node:crypto";
import { getAgentConfig, normalizePemEnv } from "@/lib/env";
import {
  classifyProposalRisk,
  maxRiskTier,
  validateProposalPolicy,
} from "@/lib/server/computer/policy";
import type {
  ApprovalSignatureEnvelope,
  CanonicalApprovalPayload,
  ComputerRiskTier,
  ComputerSensitivity,
  ComputerStep,
  ComputerTarget,
  ComputerTaskMeta,
  PendingProposalTokenClaims,
} from "@/lib/server/computer/types";

export const DEFAULT_PROPOSAL_TOKEN_TTL_MS = 180_000;
export const DEFAULT_APPROVAL_KEY_ID = "ed25519-v1";
const VALID_APPROVAL_KEY_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/;

function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
}

function timingSafeEqualHex(expectedHex: string, actualHex: unknown): boolean {
  if (!isSha256Hex(expectedHex) || !isSha256Hex(actualHex)) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(
      Buffer.from(expectedHex.toLowerCase(), "hex"),
      Buffer.from(actualHex.toLowerCase(), "hex")
    );
  } catch {
    return false;
  }
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      if (record[key] !== undefined) {
        sorted[key] = sortKeysDeep(record[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function canonicalizeJson(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value));
}

export function normalizeStepForApproval(
  step: ComputerStep,
  index: number
): ComputerStep {
  const normalized: ComputerStep = {
    index,
    kind: step.kind,
  };
  if (step.targetUrl !== undefined) normalized.targetUrl = step.targetUrl;
  if (step.windowTitle !== undefined) normalized.windowTitle = step.windowTitle;
  if (step.recipient !== undefined) normalized.recipient = step.recipient;
  if (step.selector !== undefined) normalized.selector = step.selector;
  if (step.text !== undefined) normalized.text = step.text;
  if (step.keyCombo !== undefined) normalized.keyCombo = step.keyCombo;
  if (step.x !== undefined) normalized.x = step.x;
  if (step.y !== undefined) normalized.y = step.y;
  if (step.scrollAmount !== undefined) normalized.scrollAmount = step.scrollAmount;
  if (step.scrollDirection !== undefined) {
    normalized.scrollDirection = step.scrollDirection;
  }
  if (step.waitMs !== undefined) normalized.waitMs = step.waitMs;
  if (step.appId !== undefined) normalized.appId = step.appId;
  if (step.includeWindowTitle !== undefined) {
    normalized.includeWindowTitle = step.includeWindowTitle;
  }
  if (step.postcondition !== undefined) {
    normalized.postcondition = {
      type: step.postcondition.type,
      value: step.postcondition.value,
    };
  }
  return normalized;
}

export function buildCanonicalApprovalPayload(
  input: Omit<CanonicalApprovalPayload, "v">
): CanonicalApprovalPayload {
  return {
    v: 1,
    taskId: input.taskId,
    riskTier: input.riskTier,
    sensitivity: input.sensitivity,
    target: input.target,
    expiresAt: input.expiresAt,
    steps: input.steps.map((s, idx) => normalizeStepForApproval(s, idx)),
  };
}

export function computeApprovalHash(payload: CanonicalApprovalPayload): string {
  const canonical = canonicalizeJson(payload);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

function measureSecretEntropyBytes(secret: string): number {
  if (/^[0-9a-fA-F]+$/.test(secret) && secret.length % 2 === 0) {
    return secret.length / 2;
  }
  if (/^[A-Za-z0-9+/=_-]+$/.test(secret) && secret.length >= 43) {
    const normalized = secret.replace(/-/g, "+").replace(/_/g, "/");
    return Buffer.from(normalized, "base64").length;
  }
  return Buffer.byteLength(secret, "utf8");
}

export function requireDedicatedApprovalSecret(
  overrideSecret?: string | null
): string {
  const secret =
    overrideSecret !== undefined
      ? overrideSecret
      : getAgentConfig().approvalSecret;
  if (!secret) {
    throw new Error(
      "ULTRON_AGENT_APPROVAL_SECRET is missing. Never fall back to ULTRON_AGENT_TOKEN."
    );
  }
  const trimmed = secret.trim();
  const byteLen = measureSecretEntropyBytes(trimmed);
  const distinctChars = new Set(trimmed).size;
  if (byteLen < 32 || distinctChars < 10) {
    throw new Error(
      "ULTRON_AGENT_APPROVAL_SECRET must be at least 32 bytes of cryptographic randomness."
    );
  }
  return trimmed;
}

export function parseEd25519PrivateKey(pem: string): crypto.KeyObject {
  const normalized = normalizePemEnv(pem);
  if (!normalized) {
    throw new Error("ULTRON_APPROVAL_PRIVATE_KEY is missing.");
  }
  const keyObj = crypto.createPrivateKey({ key: normalized, format: "pem" });
  if (keyObj.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `ULTRON_APPROVAL_PRIVATE_KEY must be an Ed25519 private key (got ${keyObj.asymmetricKeyType || "unknown"}).`
    );
  }
  return keyObj;
}

export function parseEd25519PublicKey(pem: string): crypto.KeyObject {
  const normalized = normalizePemEnv(pem);
  if (!normalized) {
    throw new Error("ULTRON_APPROVAL_PUBLIC_KEY is missing.");
  }
  const keyObj = crypto.createPublicKey({ key: normalized, format: "pem" });
  if (keyObj.asymmetricKeyType !== "ed25519") {
    throw new Error(
      `ULTRON_APPROVAL_PUBLIC_KEY must be an Ed25519 public key (got ${keyObj.asymmetricKeyType || "unknown"}).`
    );
  }
  return keyObj;
}

export function computePublicKeyFingerprint(
  publicKey: crypto.KeyObject | string
): string {
  const keyObj =
    typeof publicKey === "string" ? parseEd25519PublicKey(publicKey) : publicKey;
  const der = keyObj.export({ format: "der", type: "spki" });
  return crypto.createHash("sha256").update(der).digest("hex").slice(0, 12);
}

export function validateApprovalKeyPair(params: {
  privateKeyPem: string;
  publicKeyPem?: string | null;
}): { ok: boolean; fingerprint: string; reason?: string } {
  const priv = parseEd25519PrivateKey(params.privateKeyPem);
  const derivedPub = crypto.createPublicKey(priv);
  const derivedDer = derivedPub.export({ format: "der", type: "spki" });
  const fingerprint = crypto
    .createHash("sha256")
    .update(derivedDer)
    .digest("hex")
    .slice(0, 12);

  if (params.publicKeyPem) {
    const providedPub = parseEd25519PublicKey(params.publicKeyPem);
    const providedDer = providedPub.export({ format: "der", type: "spki" });
    if (
      derivedDer.length !== providedDer.length ||
      !crypto.timingSafeEqual(derivedDer, providedDer)
    ) {
      return {
        ok: false,
        fingerprint,
        reason: "APPROVAL_KEY_PAIR_MISMATCH",
      };
    }
  }

  return { ok: true, fingerprint };
}

function resolveSigningKey(params: {
  approvalPrivateKey?: string | null;
  approvalKeyId?: string | null;
}): { privateKey: crypto.KeyObject; keyId: string; publicKey: crypto.KeyObject } {
  const cfg = getAgentConfig();
  const rawPriv =
    params.approvalPrivateKey !== undefined
      ? params.approvalPrivateKey
      : cfg.approvalPrivateKey;
  if (!rawPriv) {
    throw new Error(
      "ULTRON_APPROVAL_PRIVATE_KEY is missing. Dedicated Ed25519 private key is required for task signing."
    );
  }
  const keyId = (
    params.approvalKeyId !== undefined ? params.approvalKeyId : cfg.approvalKeyId
  )?.trim() || DEFAULT_APPROVAL_KEY_ID;
  if (!VALID_APPROVAL_KEY_ID_RE.test(keyId)) {
    throw new Error("ULTRON_APPROVAL_KEY_ID contains invalid characters.");
  }
  const privateKey = parseEd25519PrivateKey(rawPriv);
  const publicKey = crypto.createPublicKey(privateKey);
  if (params.approvalPrivateKey === undefined && cfg.approvalPublicKey) {
    const check = validateApprovalKeyPair({
      privateKeyPem: rawPriv,
      publicKeyPem: cfg.approvalPublicKey,
    });
    if (!check.ok) {
      throw new Error(
        "ULTRON_APPROVAL_PRIVATE_KEY does not match ULTRON_APPROVAL_PUBLIC_KEY."
      );
    }
  }
  return { privateKey, keyId, publicKey };
}

function resolveVerificationPublicKey(params: {
  approvalPublicKey?: string | null;
  approvalPrivateKey?: string | null;
}): { ok: true; publicKey: crypto.KeyObject } | { ok: false; reason: string } {
  const cfg = getAgentConfig();

  if (params.approvalPublicKey !== undefined) {
    if (!params.approvalPublicKey) {
      return { ok: false, reason: "APPROVAL_PUBLIC_KEY_UNCONFIGURED" };
    }
    try {
      return { ok: true, publicKey: parseEd25519PublicKey(params.approvalPublicKey) };
    } catch {
      return { ok: false, reason: "APPROVAL_PUBLIC_KEY_INVALID" };
    }
  }

  if (params.approvalPrivateKey !== undefined) {
    if (!params.approvalPrivateKey) {
      return { ok: false, reason: "APPROVAL_PUBLIC_KEY_UNCONFIGURED" };
    }
    try {
      const priv = parseEd25519PrivateKey(params.approvalPrivateKey);
      return { ok: true, publicKey: crypto.createPublicKey(priv) };
    } catch {
      return { ok: false, reason: "APPROVAL_PUBLIC_KEY_INVALID" };
    }
  }

  if (cfg.approvalPublicKey) {
    try {
      return { ok: true, publicKey: parseEd25519PublicKey(cfg.approvalPublicKey) };
    } catch {
      return { ok: false, reason: "APPROVAL_PUBLIC_KEY_INVALID" };
    }
  }

  if (cfg.approvalPrivateKey) {
    try {
      const priv = parseEd25519PrivateKey(cfg.approvalPrivateKey);
      return { ok: true, publicKey: crypto.createPublicKey(priv) };
    } catch {
      return { ok: false, reason: "APPROVAL_PUBLIC_KEY_INVALID" };
    }
  }

  return { ok: false, reason: "APPROVAL_PUBLIC_KEY_UNCONFIGURED" };
}

export function buildApprovalSigningInput(params: {
  keyId: string;
  taskId: string;
  approvalHash: string;
  expiresAt: number;
}): string {
  return `ultron-approval-v2:${params.keyId}:${params.taskId}:${params.approvalHash}:${params.expiresAt}`;
}

export function signApprovalPayload(params: {
  payload: CanonicalApprovalPayload;
  approvalPrivateKey?: string | null;
  approvalKeyId?: string | null;
}): { approvalHash: string; approvalSignature: ApprovalSignatureEnvelope } {
  const { privateKey, keyId } = resolveSigningKey({
    approvalPrivateKey: params.approvalPrivateKey,
    approvalKeyId: params.approvalKeyId,
  });
  const canonical = canonicalizeJson(params.payload);
  const approvalHash = crypto
    .createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex");
  const signingInput = buildApprovalSigningInput({
    keyId,
    taskId: params.payload.taskId,
    approvalHash,
    expiresAt: params.payload.expiresAt,
  });
  const sig = crypto
    .sign(null, Buffer.from(signingInput, "utf8"), privateKey)
    .toString("base64url");

  return {
    approvalHash,
    approvalSignature: {
      v: 2,
      alg: "Ed25519",
      keyId,
      sig,
    },
  };
}

export function verifyApprovalIntegrity(params: {
  meta: Pick<
    ComputerTaskMeta,
    "taskId" | "riskTier" | "sensitivity" | "target" | "expiresAt" | "approvalHash"
  >;
  steps: ComputerStep[];
  approvalSignature?: ApprovalSignatureEnvelope | null;
  legacyApprovalMac?: string;
  approvalPublicKey?: string | null;
  approvalPrivateKey?: string | null;
  expectedKeyId?: string | null;
  nowMs?: number;
}): { valid: boolean; reason?: string } {
  const now = params.nowMs ?? Date.now();
  if (now > params.meta.expiresAt) {
    return { valid: false, reason: "APPROVAL_EXPIRED" };
  }

  const envelope = params.approvalSignature;
  if (!envelope) {
    if (params.legacyApprovalMac) {
      return { valid: false, reason: "LEGACY_APPROVAL_FORMAT_REJECTED" };
    }
    return { valid: false, reason: "MISSING_APPROVAL_SIGNATURE" };
  }

  if (typeof envelope !== "object" || envelope.v !== 2) {
    return { valid: false, reason: "UNSUPPORTED_APPROVAL_VERSION" };
  }
  if (envelope.alg !== "Ed25519") {
    return { valid: false, reason: "UNSUPPORTED_APPROVAL_ALGORITHM" };
  }
  if (
    typeof envelope.keyId !== "string" ||
    !VALID_APPROVAL_KEY_ID_RE.test(envelope.keyId)
  ) {
    return { valid: false, reason: "INVALID_APPROVAL_KEY_ID" };
  }

  const expectedKeyId =
    params.expectedKeyId !== undefined
      ? params.expectedKeyId
      : getAgentConfig().approvalKeyId;
  if (expectedKeyId && envelope.keyId !== expectedKeyId) {
    return { valid: false, reason: "UNKNOWN_APPROVAL_KEY_ID" };
  }

  const keyRes = resolveVerificationPublicKey({
    approvalPublicKey: params.approvalPublicKey,
    approvalPrivateKey: params.approvalPrivateKey,
  });
  if (!keyRes.ok) {
    return { valid: false, reason: keyRes.reason };
  }

  const reconstructed = buildCanonicalApprovalPayload({
    taskId: params.meta.taskId,
    riskTier: params.meta.riskTier,
    sensitivity: params.meta.sensitivity,
    target: params.meta.target,
    expiresAt: params.meta.expiresAt,
    steps: params.steps,
  });

  const actualHash = computeApprovalHash(reconstructed);
  if (!timingSafeEqualHex(actualHash, params.meta.approvalHash)) {
    return { valid: false, reason: "APPROVAL_HASH_MISMATCH" };
  }

  if (typeof envelope.sig !== "string" || envelope.sig.length === 0) {
    return { valid: false, reason: "APPROVAL_SIGNATURE_MALFORMED" };
  }

  let sigBuf: Buffer;
  try {
    sigBuf = Buffer.from(envelope.sig, "base64url");
  } catch {
    return { valid: false, reason: "APPROVAL_SIGNATURE_MALFORMED" };
  }
  if (sigBuf.length !== 64) {
    return { valid: false, reason: "APPROVAL_SIGNATURE_MALFORMED" };
  }

  const signingInput = buildApprovalSigningInput({
    keyId: envelope.keyId,
    taskId: params.meta.taskId,
    approvalHash: actualHash,
    expiresAt: params.meta.expiresAt,
  });

  let verified = false;
  try {
    verified = crypto.verify(
      null,
      Buffer.from(signingInput, "utf8"),
      keyRes.publicKey,
      sigBuf
    );
  } catch {
    verified = false;
  }

  if (!verified) {
    return { valid: false, reason: "APPROVAL_SIGNATURE_INVALID" };
  }

  return { valid: true };
}

export interface ApprovalVerificationDiagnostics {
  vercelEnv: string | null;
  vercelGitCommitSha: string | null;
  taskId: string;
  keySource: string;
  keyConfigured: boolean;
  keyId: string | null;
  expectedKeyId: string | null;
  keyFingerprint: string | null;
  envelopeVersion: number | null;
  algorithm: string | null;
  approvalHashPrefix: string;
  sigPrefix: string;
  sigLength: number;
  expiresAt: number;
  canonicalPayloadBytes: number;
  hashMatched: boolean;
  sigVerified: boolean;
  valid: boolean;
  reason: string | null;
}

/**
 * Safe diagnostic helper for Ed25519 approval verification.
 * Never includes private keys, full signatures, or full approval payloads.
 */
export function buildApprovalDiagnostics(params: {
  meta: Pick<
    ComputerTaskMeta,
    "taskId" | "riskTier" | "sensitivity" | "target" | "expiresAt" | "approvalHash"
  >;
  steps: ComputerStep[];
  approvalSignature?: ApprovalSignatureEnvelope | null;
  legacyApprovalMac?: string;
  approvalPublicKey?: string | null;
  approvalPrivateKey?: string | null;
  expectedKeyId?: string | null;
  keySource?: string;
  nowMs?: number;
}): ApprovalVerificationDiagnostics {
  const envelope = params.approvalSignature;
  const keyRes = resolveVerificationPublicKey({
    approvalPublicKey: params.approvalPublicKey,
    approvalPrivateKey: params.approvalPrivateKey,
  });
  const keyFingerprint = keyRes.ok
    ? computePublicKeyFingerprint(keyRes.publicKey)
    : null;

  const reconstructed = buildCanonicalApprovalPayload({
    taskId: params.meta.taskId,
    riskTier: params.meta.riskTier,
    sensitivity: params.meta.sensitivity,
    target: params.meta.target,
    expiresAt: params.meta.expiresAt,
    steps: params.steps,
  });
  const canonical = canonicalizeJson(reconstructed);
  const actualHash = crypto
    .createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex");
  const hashMatched = timingSafeEqualHex(actualHash, params.meta.approvalHash);

  const check = verifyApprovalIntegrity({
    meta: params.meta,
    steps: params.steps,
    approvalSignature: params.approvalSignature,
    legacyApprovalMac: params.legacyApprovalMac,
    approvalPublicKey: params.approvalPublicKey,
    approvalPrivateKey: params.approvalPrivateKey,
    expectedKeyId: params.expectedKeyId,
    nowMs: params.nowMs,
  });

  const expectedKeyId =
    params.expectedKeyId !== undefined
      ? params.expectedKeyId
      : getAgentConfig().approvalKeyId;

  return {
    vercelEnv: process.env.VERCEL_ENV || null,
    vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
    taskId: params.meta.taskId,
    keySource:
      params.keySource ||
      (params.approvalPublicKey !== undefined
        ? "override_public"
        : params.approvalPrivateKey !== undefined
          ? "override_private"
          : "env_var"),
    keyConfigured: keyRes.ok,
    keyId: envelope && typeof envelope.keyId === "string" ? envelope.keyId : null,
    expectedKeyId: expectedKeyId || null,
    keyFingerprint,
    envelopeVersion:
      envelope && typeof envelope.v === "number" ? envelope.v : null,
    algorithm:
      envelope && typeof envelope.alg === "string" ? envelope.alg : null,
    approvalHashPrefix: actualHash.slice(0, 12),
    sigPrefix:
      envelope && typeof envelope.sig === "string" ? envelope.sig.slice(0, 12) : "",
    sigLength:
      envelope && typeof envelope.sig === "string" ? envelope.sig.length : 0,
    expiresAt: params.meta.expiresAt,
    canonicalPayloadBytes: Buffer.byteLength(canonical, "utf8"),
    hashMatched,
    sigVerified: check.valid,
    valid: check.valid,
    reason: check.reason || null,
  };
}

interface SignedProposalEnvelope extends PendingProposalTokenClaims {
  mac: string;
}

function buildCanonicalProposalBody(params: {
  proposalId: string;
  issuedAt: number;
  expiresAt: number;
  target: ComputerTarget;
  riskTier: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  summary: string;
  steps: ComputerStep[];
}) {
  return {
    v: 1 as const,
    proposalId: params.proposalId,
    issuedAt: params.issuedAt,
    expiresAt: params.expiresAt,
    target: params.target,
    riskTier: params.riskTier,
    sensitivity: params.sensitivity,
    summary: params.summary.trim(),
    steps: params.steps.map((s, idx) => normalizeStepForApproval(s, idx)),
  };
}

export function issueProposalToken(params: {
  target: ComputerTarget;
  riskTier?: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  summary: string;
  steps: ComputerStep[];
  approvalSecret?: string | null;
  nowMs?: number;
  ttlMs?: number;
  allowedApps?: string[];
  readOnlyAuthOrigins?: string[];
}): {
  proposalToken: string;
  proposalId: string;
  issuedAt: number;
  expiresAt: number;
  riskTier: ComputerRiskTier;
} {
  const summary = String(params.summary || "").trim();
  if (!summary || !Array.isArray(params.steps) || params.steps.length === 0) {
    throw new Error("Proposal must include a non-empty summary and steps.");
  }

  const computedRisk = classifyProposalRisk(params.steps);
  const effectiveRisk = maxRiskTier(params.riskTier ?? "low", computedRisk);
  const policy = validateProposalPolicy({
    target: params.target,
    riskTier: effectiveRisk,
    sensitivity: params.sensitivity,
    approvalScope: effectiveRisk === "high" ? "explicit_high" : "standard",
    steps: params.steps,
    allowedApps: params.allowedApps,
    readOnlyAuthOrigins: params.readOnlyAuthOrigins,
  });
  if (!policy.valid) {
    throw new Error(`Policy rejected proposal: ${policy.reason}`);
  }

  const secret = requireDedicatedApprovalSecret(params.approvalSecret);
  const now = params.nowMs ?? Date.now();
  const ttl =
    typeof params.ttlMs === "number" && params.ttlMs > 0
      ? Math.min(params.ttlMs, DEFAULT_PROPOSAL_TOKEN_TTL_MS * 2)
      : DEFAULT_PROPOSAL_TOKEN_TTL_MS;
  const expiresAt = now + ttl;
  const proposalId = `prop-${now}-${crypto.randomUUID()}`;

  const canonical = buildCanonicalProposalBody({
    proposalId,
    issuedAt: now,
    expiresAt,
    target: params.target,
    riskTier: effectiveRisk,
    sensitivity: params.sensitivity,
    summary,
    steps: params.steps,
  });

  const proposalHash = crypto
    .createHash("sha256")
    .update(canonicalizeJson(canonical), "utf8")
    .digest("hex");

  const macInput = `ultron-proposal-v1:${proposalId}:${now}:${expiresAt}:${params.target}:${effectiveRisk}:${params.sensitivity}:${proposalHash}`;
  const mac = crypto
    .createHmac("sha256", secret)
    .update(macInput, "utf8")
    .digest("hex");

  const envelope: SignedProposalEnvelope = {
    v: 1,
    proposalId,
    issuedAt: now,
    expiresAt,
    target: params.target,
    riskTier: effectiveRisk,
    sensitivity: params.sensitivity,
    proposalHash,
    mac,
  };

  return {
    proposalToken: Buffer.from(JSON.stringify(envelope), "utf8").toString(
      "base64url"
    ),
    proposalId,
    issuedAt: now,
    expiresAt,
    riskTier: effectiveRisk,
  };
}

export function verifyProposalToken(params: {
  proposalToken: string;
  target: ComputerTarget;
  riskTier?: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  summary: string;
  steps: ComputerStep[];
  approvalSecret?: string | null;
  nowMs?: number;
}):
  | { valid: true; claims: PendingProposalTokenClaims }
  | { valid: false; code: string; reason: string } {
  let secret: string;
  try {
    secret = requireDedicatedApprovalSecret(params.approvalSecret);
  } catch {
    return {
      valid: false,
      code: "APPROVAL_SECRET_UNCONFIGURED",
      reason: "Dedicated approval secret is not configured.",
    };
  }

  let envelope: SignedProposalEnvelope;
  try {
    const rawJson = Buffer.from(params.proposalToken, "base64url").toString(
      "utf8"
    );
    envelope = JSON.parse(rawJson) as SignedProposalEnvelope;
  } catch {
    return {
      valid: false,
      code: "INVALID_PROPOSAL_TOKEN",
      reason: "Malformed proposal token.",
    };
  }

  if (
    !envelope ||
    envelope.v !== 1 ||
    typeof envelope.proposalId !== "string" ||
    !/^prop-[A-Za-z0-9-]+$/.test(envelope.proposalId) ||
    typeof envelope.issuedAt !== "number" ||
    typeof envelope.expiresAt !== "number" ||
    !Number.isFinite(envelope.issuedAt) ||
    !Number.isFinite(envelope.expiresAt) ||
    envelope.expiresAt <= envelope.issuedAt ||
    (envelope.target !== "browser" && envelope.target !== "desktop") ||
    !["low", "medium", "high"].includes(envelope.riskTier) ||
    !["public", "authenticated"].includes(envelope.sensitivity) ||
    !isSha256Hex(envelope.proposalHash) ||
    !isSha256Hex(envelope.mac)
  ) {
    return {
      valid: false,
      code: "INVALID_PROPOSAL_TOKEN",
      reason: "Invalid proposal token structure.",
    };
  }

  const now = params.nowMs ?? Date.now();
  if (now > envelope.expiresAt) {
    return {
      valid: false,
      code: "PROPOSAL_TOKEN_EXPIRED",
      reason: "Proposal token has expired; request a fresh proposal.",
    };
  }

  const macInput = `ultron-proposal-v1:${envelope.proposalId}:${envelope.issuedAt}:${envelope.expiresAt}:${envelope.target}:${envelope.riskTier}:${envelope.sensitivity}:${envelope.proposalHash}`;
  const expectedMac = crypto
    .createHmac("sha256", secret)
    .update(macInput, "utf8")
    .digest("hex");

  if (!timingSafeEqualHex(expectedMac, envelope.mac)) {
    return {
      valid: false,
      code: "PROPOSAL_MAC_INVALID",
      reason: "Proposal token signature failed verification.",
    };
  }

  if (
    params.target !== envelope.target ||
    params.sensitivity !== envelope.sensitivity
  ) {
    return {
      valid: false,
      code: "PROPOSAL_PAYLOAD_MISMATCH",
      reason: "Submitted target or sensitivity does not match signed proposal.",
    };
  }

  const serverRisk = classifyProposalRisk(params.steps);
  if (maxRiskTier(envelope.riskTier, serverRisk) !== envelope.riskTier) {
    return {
      valid: false,
      code: "PROPOSAL_RISK_MISMATCH",
      reason: "Server risk classification exceeds signed proposal risk tier.",
    };
  }

  if (params.riskTier && params.riskTier !== envelope.riskTier) {
    return {
      valid: false,
      code: "PROPOSAL_RISK_MISMATCH",
      reason: "Submitted riskTier does not match signed proposal.",
    };
  }

  const reconstructed = buildCanonicalProposalBody({
    proposalId: envelope.proposalId,
    issuedAt: envelope.issuedAt,
    expiresAt: envelope.expiresAt,
    target: params.target,
    riskTier: envelope.riskTier,
    sensitivity: params.sensitivity,
    summary: String(params.summary || "").trim(),
    steps: params.steps,
  });
  const actualHash = crypto
    .createHash("sha256")
    .update(canonicalizeJson(reconstructed), "utf8")
    .digest("hex");

  if (!timingSafeEqualHex(actualHash, envelope.proposalHash)) {
    return {
      valid: false,
      code: "PROPOSAL_PAYLOAD_MISMATCH",
      reason: "Submitted proposal steps or summary were modified.",
    };
  }

  return {
    valid: true,
    claims: {
      v: 1,
      proposalId: envelope.proposalId,
      issuedAt: envelope.issuedAt,
      expiresAt: envelope.expiresAt,
      target: envelope.target,
      riskTier: envelope.riskTier,
      sensitivity: envelope.sensitivity,
      proposalHash: envelope.proposalHash,
    },
  };
}

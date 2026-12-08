import crypto from "node:crypto";
import { getAgentConfig } from "@/lib/env";
import {
  classifyProposalRisk,
  maxRiskTier,
  validateProposalPolicy,
} from "@/lib/server/computer/policy";
import type {
  CanonicalApprovalPayload,
  ComputerRiskTier,
  ComputerSensitivity,
  ComputerStep,
  ComputerTarget,
  ComputerTaskMeta,
  PendingProposalTokenClaims,
} from "@/lib/server/computer/types";

export const DEFAULT_PROPOSAL_TOKEN_TTL_MS = 180_000;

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

export function signApprovalPayload(params: {
  payload: CanonicalApprovalPayload;
  approvalSecret?: string | null;
}): { approvalHash: string; approvalMac: string } {
  const secret = requireDedicatedApprovalSecret(params.approvalSecret);
  const canonical = canonicalizeJson(params.payload);
  const approvalHash = crypto
    .createHash("sha256")
    .update(canonical, "utf8")
    .digest("hex");
  const macInput = `${params.payload.taskId}:${approvalHash}:${params.payload.expiresAt}`;
  const approvalMac = crypto
    .createHmac("sha256", secret)
    .update(macInput, "utf8")
    .digest("hex");
  return { approvalHash, approvalMac };
}

export function verifyApprovalIntegrity(params: {
  meta: Pick<
    ComputerTaskMeta,
    "taskId" | "riskTier" | "sensitivity" | "target" | "expiresAt" | "approvalHash"
  >;
  steps: ComputerStep[];
  approvalMac: string;
  approvalSecret?: string | null;
  nowMs?: number;
}): { valid: boolean; reason?: string } {
  const now = params.nowMs ?? Date.now();
  if (now > params.meta.expiresAt) {
    return { valid: false, reason: "APPROVAL_EXPIRED" };
  }

  let secret: string;
  try {
    secret = requireDedicatedApprovalSecret(params.approvalSecret);
  } catch {
    return { valid: false, reason: "APPROVAL_SECRET_UNCONFIGURED" };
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

  const macInput = `${params.meta.taskId}:${actualHash}:${params.meta.expiresAt}`;
  const expectedMac = crypto
    .createHmac("sha256", secret)
    .update(macInput, "utf8")
    .digest("hex");

  if (!timingSafeEqualHex(expectedMac, params.approvalMac)) {
    return { valid: false, reason: "APPROVAL_MAC_MISMATCH" };
  }

  return { valid: true };
}

export interface ApprovalVerificationDiagnostics {
  vercelEnv: string | null;
  vercelGitCommitSha: string | null;
  taskId: string;
  keySource: string;
  keyConfigured: boolean;
  keyLength: number;
  keyFingerprint: string | null;
  approvalHashPrefix: string;
  receivedMacPrefix: string;
  expectedMacPrefix: string | null;
  receivedMacLength: number;
  expectedMacLength: number;
  expiresAt: number;
  canonicalPayloadBytes: number;
  hashMatched: boolean;
  macMatched: boolean;
  valid: boolean;
  reason: string | null;
}

function shortSha256Prefix(value: string, len = 12): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex").slice(0, len);
}

/**
 * TEMPORARY safe diagnostic helper for APPROVAL_MAC_MISMATCH investigation.
 * Never includes raw secrets, full MACs, or full approval payloads.
 */
export function buildApprovalDiagnostics(params: {
  meta: Pick<
    ComputerTaskMeta,
    "taskId" | "riskTier" | "sensitivity" | "target" | "expiresAt" | "approvalHash"
  >;
  steps: ComputerStep[];
  approvalMac: string;
  approvalSecret?: string | null;
  secretSource?: string;
  nowMs?: number;
}): ApprovalVerificationDiagnostics {
  const now = params.nowMs ?? Date.now();
  const rawSecret =
    params.approvalSecret !== undefined
      ? params.approvalSecret
      : getAgentConfig().approvalSecret;
  const trimmedSecret = typeof rawSecret === "string" ? rawSecret.trim() : "";

  let validSecret: string | null = null;
  let secretErrReason: string | null = null;
  try {
    validSecret = requireDedicatedApprovalSecret(params.approvalSecret);
  } catch {
    secretErrReason = "APPROVAL_SECRET_UNCONFIGURED";
  }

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

  let expectedMac: string | null = null;
  let macMatched = false;
  if (validSecret) {
    const macInput = `${params.meta.taskId}:${actualHash}:${params.meta.expiresAt}`;
    expectedMac = crypto
      .createHmac("sha256", validSecret)
      .update(macInput, "utf8")
      .digest("hex");
    macMatched = timingSafeEqualHex(expectedMac, params.approvalMac);
  }

  let reason: string | null = null;
  let valid = false;
  if (now > params.meta.expiresAt) {
    reason = "APPROVAL_EXPIRED";
  } else if (secretErrReason) {
    reason = secretErrReason;
  } else if (!hashMatched) {
    reason = "APPROVAL_HASH_MISMATCH";
  } else if (!macMatched) {
    reason = "APPROVAL_MAC_MISMATCH";
  } else {
    valid = true;
  }

  return {
    vercelEnv: process.env.VERCEL_ENV || null,
    vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
    taskId: params.meta.taskId,
    keySource: params.secretSource || (params.approvalSecret !== undefined ? "override" : "env_var"),
    keyConfigured: Boolean(trimmedSecret),
    keyLength: trimmedSecret.length,
    keyFingerprint: trimmedSecret ? shortSha256Prefix(trimmedSecret) : null,
    approvalHashPrefix: actualHash.slice(0, 12),
    receivedMacPrefix:
      typeof params.approvalMac === "string" ? params.approvalMac.slice(0, 12) : "",
    expectedMacPrefix: expectedMac ? expectedMac.slice(0, 12) : null,
    receivedMacLength:
      typeof params.approvalMac === "string" ? params.approvalMac.length : 0,
    expectedMacLength: expectedMac ? expectedMac.length : 0,
    expiresAt: params.meta.expiresAt,
    canonicalPayloadBytes: Buffer.byteLength(canonical, "utf8"),
    hashMatched,
    macMatched,
    valid,
    reason,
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

import { verifyApprovalIntegrity } from "@/lib/server/computer/approval";
import {
  type DnsLookupFn,
  validateProposalPolicy,
  validateRuntimeBrowserDestination,
} from "@/lib/server/computer/policy";
import type { ComputerStep, ComputerTaskRecord } from "@/lib/server/computer/types";
import type { LocalAgentConfig } from "./config";

export interface LocalTaskValidationResult {
  valid: boolean;
  reason?: string;
  approvedOrigins: string[];
}

export async function validateClaimedTaskLocally(params: {
  task: ComputerTaskRecord;
  config: LocalAgentConfig;
  nowMs?: number;
  lookupFn?: DnsLookupFn;
}): Promise<LocalTaskValidationResult> {
  const now = params.nowMs ?? Date.now();
  const { meta, payload } = params.task;

  if (!meta || !payload) {
    return { valid: false, reason: "MALFORMED_TASK_RECORD", approvedOrigins: [] };
  }
  if (meta.status !== "leased" || !meta.leaseId) {
    return { valid: false, reason: "TASK_NOT_LEASED", approvedOrigins: [] };
  }
  if (!Number.isFinite(meta.expiresAt) || now > meta.expiresAt) {
    return { valid: false, reason: "TASK_EXPIRED", approvedOrigins: [] };
  }
  if (!Number.isFinite(meta.leaseExpiresAt) || now > meta.leaseExpiresAt) {
    return { valid: false, reason: "LEASE_EXPIRED", approvedOrigins: [] };
  }
  if (!Array.isArray(payload.steps) || payload.steps.length === 0) {
    return { valid: false, reason: "EMPTY_STEPS", approvedOrigins: [] };
  }
  if (payload.steps.length !== meta.totalSteps) {
    return { valid: false, reason: "STEP_COUNT_MISMATCH", approvedOrigins: [] };
  }

  // Always verify Ed25519 approval signature locally (never accept unsigned or legacy HMAC tasks)
  const integrity = verifyApprovalIntegrity({
    meta,
    steps: payload.steps,
    approvalSignature: payload.approvalSignature,
    legacyApprovalMac: payload.approvalMac,
    approvalPublicKey: params.config.approvalPublicKey ?? null,
    expectedKeyId: params.config.approvalKeyId ?? null,
    nowMs: now,
  });
  if (!integrity.valid) {
    return {
      valid: false,
      reason: integrity.reason || "APPROVAL_INTEGRITY_FAILED",
      approvedOrigins: [],
    };
  }

  const policy = validateProposalPolicy({
    target: meta.target,
    riskTier: meta.riskTier,
    sensitivity: meta.sensitivity,
    approvalScope: meta.approvalScope,
    steps: payload.steps,
    allowedApps: params.config.allowedApps,
    readOnlyAuthOrigins: params.config.readOnlyAuthOrigins,
  });

  if (!policy.valid) {
    return {
      valid: false,
      reason: policy.reason || "POLICY_REJECTED",
      approvedOrigins: [],
    };
  }

  // Revalidate all step URLs with DNS resolution before starting execution
  for (const step of payload.steps) {
    if (step.targetUrl) {
      const dest = await validateRuntimeBrowserDestination({
        approvedOrigins: policy.approvedOrigins,
        destinationUrl: step.targetUrl,
        isTopLevelNavigation: true,
        sensitivity: meta.sensitivity,
        readOnlyAuthOrigins: params.config.readOnlyAuthOrigins,
        lookupFn: params.lookupFn,
      });
      if (!dest.allowed) {
        return {
          valid: false,
          reason: dest.reason || "DESTINATION_BLOCKED",
          approvedOrigins: [],
        };
      }
    }
  }

  return {
    valid: true,
    approvedOrigins: policy.approvedOrigins,
  };
}

export function isSideEffectingStep(step: ComputerStep): boolean {
  return (
    step.kind === "browser.click" ||
    step.kind === "browser.type" ||
    step.kind === "browser.press" ||
    step.kind === "desktop.click" ||
    step.kind === "desktop.double_click" ||
    step.kind === "desktop.type" ||
    step.kind === "desktop.type_text" ||
    step.kind === "desktop.hotkey" ||
    step.kind === "desktop.launch_app" ||
    step.kind === "desktop.launch_allowed_app"
  );
}

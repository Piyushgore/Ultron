import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { verifyProposalToken } from "@/lib/server/computer/approval";
import type { DnsLookupFn } from "@/lib/server/computer/policy";
import {
  EnqueueRejectedError,
  enqueueApprovedComputerTask,
} from "@/lib/server/computer/queue";
import {
  BudgetGuardError,
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";
import type {
  ComputerApprovalScope,
  ComputerRiskTier,
  ComputerSensitivity,
  ComputerStep,
  ComputerTarget,
} from "@/lib/server/computer/types";

export async function handleComputerPropose(
  request: Request,
  deps?: {
    authenticated?: boolean;
    redis?: ComputerRedisClient;
    approvalSecret?: string | null;
    approvalPrivateKey?: string | null;
    approvalKeyId?: string | null;
    vaultSecret?: string;
    dnsLookup?: DnsLookupFn;
    nowMs?: number;
  }
) {
  const authed =
    deps?.authenticated !== undefined
      ? deps.authenticated
      : await isRequestAuthenticated();
  if (!authed) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON body.", code: "INVALID_JSON" },
      { status: 400 }
    );
  }

  if (body?.approvalScope !== undefined) {
    return NextResponse.json(
      {
        error:
          "Clients cannot specify approvalScope; permissions are strictly server-derived.",
        code: "CLIENT_APPROVAL_SCOPE_FORBIDDEN",
      },
      { status: 403 }
    );
  }

  if (body?.confirmed !== true) {
    return NextResponse.json(
      {
        error: "Deliberate user confirmation is required before enqueueing.",
        code: "CONFIRMATION_REQUIRED",
      },
      { status: 403 }
    );
  }

  const proposalToken =
    typeof body?.proposalToken === "string" ? body.proposalToken.trim() : "";
  if (!proposalToken) {
    return NextResponse.json(
      {
        error: "Valid server-issued proposalToken is required.",
        code: "MISSING_PROPOSAL_TOKEN",
      },
      { status: 403 }
    );
  }

  const summary = String(body?.summary || "").trim();
  const target = body?.target as ComputerTarget;
  const riskTier = body?.riskTier as ComputerRiskTier | undefined;
  const sensitivity = (body?.sensitivity || "public") as ComputerSensitivity;
  const steps = Array.isArray(body?.steps) ? (body.steps as ComputerStep[]) : [];

  if (
    !summary ||
    (target !== "browser" && target !== "desktop") ||
    !["public", "authenticated", "restricted"].includes(sensitivity) ||
    steps.length === 0
  ) {
    return NextResponse.json(
      { error: "Invalid computer task proposal fields." },
      { status: 400 }
    );
  }

  const tokenCheck = verifyProposalToken({
    proposalToken,
    target,
    riskTier,
    sensitivity,
    summary,
    steps,
    approvalSecret: deps?.approvalSecret,
    nowMs: deps?.nowMs,
  });

  if (!tokenCheck.valid) {
    return NextResponse.json(
      { error: tokenCheck.reason, code: tokenCheck.code },
      { status: 403 }
    );
  }

  const verifiedClaims = tokenCheck.claims;
  if (verifiedClaims.riskTier === "high" && body?.confirmHighRisk !== true) {
    return NextResponse.json(
      {
        error:
          "Explicit high-risk confirmation (confirmHighRisk: true) is required for high-risk actions.",
        code: "HIGH_RISK_CONFIRMATION_REQUIRED",
      },
      { status: 403 }
    );
  }

  const derivedApprovalScope: ComputerApprovalScope =
    verifiedClaims.riskTier === "high" ? "explicit_high" : "standard";

  try {
    const result = await enqueueApprovedComputerTask({
      summary,
      target: verifiedClaims.target,
      riskTier: verifiedClaims.riskTier,
      sensitivity: verifiedClaims.sensitivity,
      approvalScope: derivedApprovalScope,
      steps,
      nowMs: deps?.nowMs,
      proposalId: verifiedClaims.proposalId,
      proposalExpiresAt: verifiedClaims.expiresAt,
      approvalSecret: deps?.approvalSecret,
      approvalPrivateKey: deps?.approvalPrivateKey,
      approvalKeyId: deps?.approvalKeyId,
      vaultSecret: deps?.vaultSecret,
      dnsLookup: deps?.dnsLookup,
      redis: deps?.redis,
    });

    return NextResponse.json({
      ok: true,
      taskId: result.taskId,
      meta: result.meta,
      budget: result.budget,
    });
  } catch (err) {
    if (err instanceof EnqueueRejectedError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          proposalId: verifiedClaims.proposalId,
          ...(err.existingTaskId ? { existingTaskId: err.existingTaskId } : {}),
          ...(err.attemptedTaskId ? { attemptedTaskId: err.attemptedTaskId } : {}),
        },
        { status: err.status }
      );
    }
    if (err instanceof BudgetGuardError) {
      return NextResponse.json(
        { error: err.message, code: err.code, budget: err.budget },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }
    if (err instanceof ComputerQueueUnavailableError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          proposalId: verifiedClaims.proposalId,
        },
        { status: 503 }
      );
    }
    const msg = err instanceof Error ? err.message : "Failed to queue task.";
    const status = msg.startsWith("Policy rejected") ? 400 : 500;
    return NextResponse.json({ error: msg }, { status });
  }
}

export async function POST(request: Request) {
  return handleComputerPropose(request);
}

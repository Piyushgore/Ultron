import { NextResponse } from "next/server";
import { authenticateAgentRoute } from "@/app/api/agent/_shared";
import type { AgentAuthConfigOverride } from "@/lib/server/computer/agent-auth";
import {
  encryptSensitivePayload,
  reportTaskProgress,
} from "@/lib/server/computer/queue";
import {
  BudgetGuardError,
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";
import type {
  ComputerStepOutcome,
  ComputerTaskStatus,
} from "@/lib/server/computer/types";

const ALLOWED_REPORT_STATUSES = new Set<ComputerTaskStatus>([
  "running",
  "needs_approval",
  "completed",
  "failed",
  "aborted",
  "outcome_unknown",
]);

export async function handleAgentReport(
  request: Request,
  deps?: {
    redis?: ComputerRedisClient;
    authOverride?: AgentAuthConfigOverride & { nowMs?: number };
    vaultSecret?: string;
    nowMs?: number;
  }
) {
  const auth = await authenticateAgentRoute<{
    taskId?: string;
    leaseId?: string;
    nextStatus?: ComputerTaskStatus;
    currentStepIndex?: number;
    abortCode?: string;
    outcomes?: ComputerStepOutcome[];
    screenshotDataUrl?: string;
  }>({
    request,
    redis: deps?.redis,
    authOverride: deps?.authOverride,
  });

  if (!auth.ok) {
    return auth.response;
  }

  const taskId = String(auth.body?.taskId || "").trim();
  const leaseId = String(auth.body?.leaseId || "").trim();
  const nextStatus = auth.body?.nextStatus;
  const currentStepIndex = Number(auth.body?.currentStepIndex ?? 0);

  if (
    !taskId ||
    !leaseId ||
    !nextStatus ||
    !ALLOWED_REPORT_STATUSES.has(nextStatus) ||
    !Number.isInteger(currentStepIndex) ||
    currentStepIndex < 0
  ) {
    return NextResponse.json(
      { error: "Invalid report payload." },
      { status: 400 }
    );
  }

  let encryptedScreenshot: string | undefined;
  if (
    typeof auth.body?.screenshotDataUrl === "string" &&
    auth.body.screenshotDataUrl.startsWith("data:image/jpeg;base64,")
  ) {
    if (auth.body.screenshotDataUrl.length > 350_000) {
      return NextResponse.json(
        { error: "Screenshot exceeds maximum allowed size." },
        { status: 413 }
      );
    }
    encryptedScreenshot = encryptSensitivePayload(
      auth.body.screenshotDataUrl,
      deps?.vaultSecret
    );
  }

  try {
    const res = await reportTaskProgress({
      taskId,
      leaseId,
      nextStatus,
      currentStepIndex,
      abortCode: auth.body?.abortCode
        ? String(auth.body.abortCode).slice(0, 64)
        : undefined,
      outcomes: Array.isArray(auth.body?.outcomes)
        ? auth.body.outcomes
        : undefined,
      encryptedScreenshot,
      nowMs: deps?.nowMs,
      vaultSecret: deps?.vaultSecret,
      redis: auth.redis,
    });
    if (!res.ok) {
      return NextResponse.json(res, { status: 409 });
    }
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof BudgetGuardError) {
      return NextResponse.json(
        { error: err.message, code: err.code, budget: err.budget },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }
    if (err instanceof ComputerQueueUnavailableError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 503 }
      );
    }
    const msg = err instanceof Error ? err.message : "Report failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handleAgentReport(request);
}

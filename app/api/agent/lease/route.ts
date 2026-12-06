import { NextResponse } from "next/server";
import { authenticateAgentRoute } from "@/app/api/agent/_shared";
import type { AgentAuthConfigOverride } from "@/lib/server/computer/agent-auth";
import { renewTaskLease } from "@/lib/server/computer/queue";
import {
  BudgetGuardError,
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";

export async function handleAgentLease(
  request: Request,
  deps?: {
    redis?: ComputerRedisClient;
    authOverride?: AgentAuthConfigOverride & { nowMs?: number };
    nowMs?: number;
  }
) {
  const auth = await authenticateAgentRoute<{
    taskId?: string;
    leaseId?: string;
    currentStepIndex?: number;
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
  const currentStepIndex = Number(auth.body?.currentStepIndex ?? 0);

  if (!taskId || !leaseId || !Number.isInteger(currentStepIndex) || currentStepIndex < 0) {
    return NextResponse.json(
      { error: "taskId, leaseId, and currentStepIndex are required." },
      { status: 400 }
    );
  }

  try {
    const res = await renewTaskLease({
      taskId,
      leaseId,
      currentStepIndex,
      nowMs: deps?.nowMs,
      redis: auth.redis,
    });
    if (!res.ok) {
      const status = res.code === "KILL_SWITCH_ACTIVE" ? 410 : 409;
      return NextResponse.json(res, { status });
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
    const msg = err instanceof Error ? err.message : "Lease renewal failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handleAgentLease(request);
}

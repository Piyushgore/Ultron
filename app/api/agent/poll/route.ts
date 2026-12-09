import { NextResponse } from "next/server";
import { authenticateAgentRoute } from "@/app/api/agent/_shared";
import type { AgentAuthConfigOverride } from "@/lib/server/computer/agent-auth";
import { pollAndClaimNextTask } from "@/lib/server/computer/queue";
import {
  BudgetGuardError,
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";
import type { AgentHeartbeatState } from "@/lib/server/computer/types";

export async function handleAgentPoll(
  request: Request,
  deps?: {
    redis?: ComputerRedisClient;
    authOverride?: AgentAuthConfigOverride & { nowMs?: number };
    approvalSecret?: string | null;
    approvalPublicKey?: string | null;
    approvalPrivateKey?: string | null;
    approvalKeyId?: string | null;
    vaultSecret?: string;
    nowMs?: number;
  }
) {
  if (process.env.VERCEL_ENV === "preview") {
    console.info("[poll-route-diag] request_received", {
      vercelEnv: process.env.VERCEL_ENV,
      vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
      path: new URL(request.url).pathname,
    });
  }

  const auth = await authenticateAgentRoute<{
    agentId?: string;
    sweepQueue?: boolean;
    heartbeat?: AgentHeartbeatState;
  }>({
    request,
    redis: deps?.redis,
    authOverride: deps?.authOverride,
  });

  if (!auth.ok) {
    return auth.response;
  }

  const agentId = String(auth.body?.agentId || "").trim();
  if (!agentId) {
    return NextResponse.json(
      { error: "agentId is required.", code: "INVALID_AGENT_ID" },
      { status: 400 }
    );
  }

  try {
    const result = await pollAndClaimNextTask({
      agentId,
      sweepQueue: Boolean(auth.body?.sweepQueue),
      heartbeat: auth.body?.heartbeat,
      nowMs: deps?.nowMs,
      approvalSecret: deps?.approvalSecret,
      approvalPublicKey: deps?.approvalPublicKey,
      approvalPrivateKey: deps?.approvalPrivateKey,
      approvalKeyId: deps?.approvalKeyId,
      vaultSecret: deps?.vaultSecret,
      redis: auth.redis,
    });
    if (result.ecoStandby) {
      return NextResponse.json(
        {
          ...result,
          code: "BUDGET_GUARD_ACTIVE",
          retryAfterSeconds: 60,
        },
        {
          status: 429,
          headers: { "Retry-After": "60" },
        }
      );
    }
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof BudgetGuardError) {
      return NextResponse.json(
        {
          error: err.message,
          code: err.code,
          ecoStandby: true,
          killSwitch: false,
          task: null,
          retryAfterSeconds: 60,
          budget: err.budget,
        },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }
    if (err instanceof ComputerQueueUnavailableError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 503 }
      );
    }
    const msg = err instanceof Error ? err.message : "Poll failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handleAgentPoll(request);
}

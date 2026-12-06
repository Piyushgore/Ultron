import { NextResponse } from "next/server";
import { authenticateAgentRoute } from "@/app/api/agent/_shared";
import type { AgentAuthConfigOverride } from "@/lib/server/computer/agent-auth";
import { triggerEmergencyStop } from "@/lib/server/computer/queue";
import {
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";

export async function handleAgentStop(
  request: Request,
  deps?: {
    redis?: ComputerRedisClient;
    authOverride?: AgentAuthConfigOverride & { nowMs?: number };
    nowMs?: number;
  }
) {
  const auth = await authenticateAgentRoute<{ reason?: string }>({
    request,
    redis: deps?.redis,
    authOverride: deps?.authOverride,
    allowBudgetBypassForEmergencyStop: true,
  });

  if (!auth.ok) {
    return auth.response;
  }

  const reason =
    String(auth.body?.reason || "LOCAL_HOTKEY_STOP")
      .replace(/[^A-Z0-9_]/gi, "_")
      .slice(0, 48) || "LOCAL_HOTKEY_STOP";

  try {
    const res = await triggerEmergencyStop({
      reason,
      nowMs: deps?.nowMs,
      redis: auth.redis,
    });
    if (!res.ok || !res.killConfirmed) {
      const status =
        res.code === "EMERGENCY_STOP_RESERVE_EXHAUSTED" ? 429 : 503;
      return NextResponse.json(res, { status });
    }
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof ComputerQueueUnavailableError) {
      return NextResponse.json(
        {
          ok: false,
          killConfirmed: false,
          localStopRequired: true,
          error: err.message,
          code: err.code,
        },
        { status: 503 }
      );
    }
    const msg = err instanceof Error ? err.message : "Emergency stop failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handleAgentStop(request);
}

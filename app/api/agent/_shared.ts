import { NextResponse } from "next/server";
import {
  type AgentAuthConfigOverride,
  verifySignedAgentRequest,
} from "@/lib/server/computer/agent-auth";
import { consumeAgentNonce } from "@/lib/server/computer/queue";
import {
  BudgetGuardError,
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
  getAuthoritativeComputerRedis,
} from "@/lib/server/computer/redis";

export async function authenticateAgentRoute<T = Record<string, unknown>>(params: {
  request: Request;
  redis?: ComputerRedisClient;
  authOverride?: AgentAuthConfigOverride & { nowMs?: number };
  allowBudgetBypassForEmergencyStop?: boolean;
}): Promise<
  | { ok: true; body: T; redis: ComputerRedisClient }
  | { ok: false; response: NextResponse }
> {
  let rawBody = "";
  try {
    rawBody = await params.request.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Failed to read request body.", code: "INVALID_BODY" },
        { status: 400 }
      ),
    };
  }

  let redis: ComputerRedisClient;
  try {
    redis = params.redis || getAuthoritativeComputerRedis();
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Computer queue unavailable.";
    return {
      ok: false,
      response: NextResponse.json(
        {
          ...(params.allowBudgetBypassForEmergencyStop
            ? { ok: false, killConfirmed: false, localStopRequired: true }
            : {}),
          error: msg,
          code: "COMPUTER_QUEUE_UNAVAILABLE",
        },
        { status: 503 }
      ),
    };
  }

  try {
    const auth = await verifySignedAgentRequest({
      request: params.request,
      rawBody,
      consumeNonce: (nonceKey, ttlSeconds) =>
        consumeAgentNonce(nonceKey, ttlSeconds, redis, {
          allowBypassForSafety: Boolean(
            params.allowBudgetBypassForEmergencyStop
          ),
          nowMs: params.authOverride?.nowMs,
        }),
      override: params.authOverride,
    });

    if (!auth.ok) {
      return {
        ok: false,
        response: NextResponse.json(
          { error: "Agent authentication failed.", code: auth.code },
          { status: auth.status }
        ),
      };
    }
  } catch (err) {
    if (err instanceof BudgetGuardError) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            error: err.message,
            code: params.allowBudgetBypassForEmergencyStop
              ? "EMERGENCY_STOP_RESERVE_EXHAUSTED"
              : err.code,
            ecoStandby: true,
            killSwitch: false,
            task: null,
            ...(params.allowBudgetBypassForEmergencyStop
              ? { ok: false, killConfirmed: false, localStopRequired: true }
              : {}),
            retryAfterSeconds: err.budget.reserveExhausted ? 300 : 60,
            budget: err.budget,
          },
          {
            status: 429,
            headers: {
              "Retry-After": err.budget.reserveExhausted ? "300" : "60",
            },
          }
        ),
      };
    }
    if (err instanceof ComputerQueueUnavailableError) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            ...(params.allowBudgetBypassForEmergencyStop
              ? { ok: false, killConfirmed: false, localStopRequired: true }
              : {}),
            error: err.message,
            code: err.code,
          },
          { status: 503 }
        ),
      };
    }
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Agent authentication error.", code: "AUTH_ERROR" },
        { status: 401 }
      ),
    };
  }

  let parsed: T;
  try {
    parsed = (rawBody.trim() ? JSON.parse(rawBody) : {}) as T;
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Invalid JSON body.", code: "INVALID_JSON" },
        { status: 400 }
      ),
    };
  }

  return { ok: true, body: parsed, redis };
}

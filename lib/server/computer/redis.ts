import { getComputerBudgetConfig, getRemoteVaultConfig } from "@/lib/env";
import type { BudgetStatus } from "@/lib/server/computer/types";

export const BUDGET_USAGE_TTL_SEC = 40 * 24 * 60 * 60;
/**
 * Upstash command-counting assumptions for BUDGET_INCR_LUA_SCRIPT:
 * - Upstash bills 1 command for EVAL plus 1 command per redis.call / redis.pcall executed inside Lua.
 * - Allowed path: EVAL (1) + GET (1) + INCRBY (1) + TTL (1) + optional EXPIRE (0 or 1) = 4 or 5 commands.
 * - Rejected path within rejectCeiling: EVAL (1) + GET (1) + INCRBY 3/4 (1) + optional EXPIRE on new key (0 or 1) = 3 or 4 commands.
 * - Rejected path above rejectCeiling: EVAL (1) + GET (1) = 2 commands (no write; triggers 300s local cooldown).
 * - Actual account-wide Upstash usage cannot be guaranteed solely from internal counters while non-CU vault-store traffic remains estimated via static existingTrafficBuffer.
 */
export const BUDGET_ACCOUNTING_SELF_COST = 5;
export const BUDGET_GUARD_COOLDOWN_MS = 60_000;
export const BUDGET_RESERVE_EXHAUSTED_COOLDOWN_MS = 300_000;

export interface BudgetChargeOptions {
  allowBypassForSafety?: boolean;
  nowMs?: number;
}

export const BUDGET_INCR_LUA_SCRIPT = `
local usageKey = KEYS[1]
local charge = tonumber(ARGV[1])
local existingBuffer = tonumber(ARGV[2])
local normalCeiling = tonumber(ARGV[3])
local ttlSec = tonumber(ARGV[4])
local allowExceed = tonumber(ARGV[5])
local rejectCeiling = tonumber(ARGV[6] or ARGV[3])
local emergencyStopCeiling = tonumber(ARGV[7] or ARGV[3])

local cur = tonumber(redis.call("GET", usageKey) or "0")
local projected = cur + charge + existingBuffer

if allowExceed == 0 then
  if projected > normalCeiling then
    local rejectCost = (cur == 0) and 4 or 3
    if (cur + rejectCost + existingBuffer) <= rejectCeiling then
      local nextRejected = redis.call("INCRBY", usageKey, rejectCost)
      if cur == 0 then
        redis.call("EXPIRE", usageKey, ttlSec)
      end
      return cjson.encode({ ok = false, current = nextRejected, projected = cur + charge, reserveExhausted = false })
    end
    return cjson.encode({ ok = false, current = cur, projected = cur + charge, reserveExhausted = true })
  end
else
  if projected > emergencyStopCeiling then
    return cjson.encode({ ok = false, current = cur, projected = cur + charge, emergencyExhausted = true })
  end
end

local nextVal = redis.call("INCRBY", usageKey, charge)
if redis.call("TTL", usageKey) < 0 then
  redis.call("EXPIRE", usageKey, ttlSec)
end
return cjson.encode({ ok = true, current = nextVal, projected = nextVal })
`;

export function budgetUsageKey(monthKey = currentMonthKey()): string {
  return `ultron:cu:usage:${monthKey}`;
}

export function currentMonthKey(): string {
  return new Date().toISOString().slice(0, 7);
}

export class ComputerQueueUnavailableError extends Error {
  readonly status = 503;
  readonly code = "COMPUTER_QUEUE_UNAVAILABLE";

  constructor(message: string) {
    super(message);
    this.name = "ComputerQueueUnavailableError";
  }
}

export class BudgetGuardError extends Error {
  readonly status = 429;
  readonly code = "BUDGET_GUARD_ACTIVE";
  readonly budget: BudgetStatus;

  constructor(message: string, budget: BudgetStatus) {
    super(message);
    this.name = "BudgetGuardError";
    this.budget = budget;
  }
}

export interface ComputerRedisClient {
  command<T = unknown>(args: Array<string | number>): Promise<T>;
  pipeline<T = unknown[]>(commands: Array<Array<string | number>>): Promise<T>;
  evalScript<T = unknown>(
    script: string,
    keys: string[],
    args: Array<string | number>
  ): Promise<T>;
  chargeAndAssertBudget(
    plannedOpCommands: number,
    options?: BudgetChargeOptions
  ): Promise<BudgetStatus>;
  refundUnusedReservation?(
    unusedOpCommands: number,
    options?: { allowBypassForSafety?: boolean; nowMs?: number }
  ): Promise<BudgetStatus | null>;
  getSharedBudgetStatus(): Promise<BudgetStatus>;
}

export function computeBudgetCeilings(
  monthlyLimit: number,
  failSafeRatio: number
): {
  normalCeiling: number;
  enforcementReserve: number;
  rejectCeiling: number;
  stopReserve: number;
  emergencyStopCeiling: number;
  remainingHeadroom: number;
} {
  const normalCeiling = Math.floor(monthlyLimit * failSafeRatio);
  const safetyZone = Math.max(0, monthlyLimit - normalCeiling);
  const enforcementReserve = Math.min(2000, Math.floor(safetyZone * 0.04));
  const rejectCeiling = normalCeiling + enforcementReserve;
  const stopReserve = Math.min(20000, Math.floor(safetyZone * 0.4));
  const emergencyStopCeiling = rejectCeiling + stopReserve;
  const remainingHeadroom = Math.max(0, monthlyLimit - emergencyStopCeiling);
  return {
    normalCeiling,
    enforcementReserve,
    rejectCeiling,
    stopReserve,
    emergencyStopCeiling,
    remainingHeadroom,
  };
}

export function computeBudgetStatusFromCount(
  estimatedComputerCommands: number,
  monthKey = currentMonthKey(),
  overrideConfig?: Partial<ReturnType<typeof getComputerBudgetConfig>>,
  extraFlags?: { reserveExhausted?: boolean }
): BudgetStatus {
  const cfg = { ...getComputerBudgetConfig(), ...overrideConfig };
  const estimatedTotalCommands =
    estimatedComputerCommands + cfg.existingTrafficBuffer;
  const warningThreshold = Math.floor(cfg.monthlyLimit * cfg.warningRatio);
  const ceilings = computeBudgetCeilings(cfg.monthlyLimit, cfg.failSafeRatio);

  return {
    monthKey,
    estimatedTotalCommands,
    estimatedComputerCommands,
    existingTrafficBuffer: cfg.existingTrafficBuffer,
    monthlyLimit: cfg.monthlyLimit,
    warningThreshold,
    failSafeThreshold: ceilings.normalCeiling,
    normalCeiling: ceilings.normalCeiling,
    rejectCeiling: ceilings.rejectCeiling,
    emergencyStopCeiling: ceilings.emergencyStopCeiling,
    remainingHeadroom: ceilings.remainingHeadroom,
    warningActive: estimatedTotalCommands >= warningThreshold,
    failSafeActive: estimatedTotalCommands >= ceilings.normalCeiling,
    ...(extraFlags?.reserveExhausted ? { reserveExhausted: true } : {}),
    estimated: true,
    accountTotalIsEstimated: true,
    existingBufferMode: "static_estimate",
    accountingNote:
      "Internal computer-use counter plus static existingTrafficBuffer estimate; not actual Upstash Console billing usage.",
  };
}

export class UpstashComputerRedisClient implements ComputerRedisClient {
  private readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly budgetOverride?: Partial<
    ReturnType<typeof getComputerBudgetConfig>
  >;
  private budgetBlockedCache: {
    monthKey: string;
    blockedUntilMs: number;
    budget: BudgetStatus;
  } | null = null;

  constructor(params: {
    url: string;
    token: string;
    fetchImpl?: typeof fetch;
    budgetOverride?: Partial<ReturnType<typeof getComputerBudgetConfig>>;
  }) {
    this.url = params.url.replace(/\/+$/, "");
    this.token = params.token;
    this.fetchImpl = params.fetchImpl || fetch;
    this.budgetOverride = params.budgetOverride;
  }

  async command<T = unknown>(args: Array<string | number>): Promise<T> {
    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(args),
      cache: "no-store",
    }).catch((err) => {
      throw new ComputerQueueUnavailableError(
        `Upstash Redis unreachable: ${err instanceof Error ? err.message : String(err)}`
      );
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ComputerQueueUnavailableError(
        `Upstash Redis error (${res.status}): ${text.slice(0, 160)}`
      );
    }

    const data = (await res.json()) as { result?: T; error?: string };
    if (data.error) {
      throw new ComputerQueueUnavailableError(`Redis command error: ${data.error}`);
    }
    return data.result as T;
  }

  async pipeline<T = unknown[]>(
    commands: Array<Array<string | number>>
  ): Promise<T> {
    const res = await this.fetchImpl(`${this.url}/pipeline`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(commands),
      cache: "no-store",
    }).catch((err) => {
      throw new ComputerQueueUnavailableError(
        `Upstash Redis pipeline unreachable: ${err instanceof Error ? err.message : String(err)}`
      );
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ComputerQueueUnavailableError(
        `Upstash Redis pipeline error (${res.status}): ${text.slice(0, 160)}`
      );
    }

    const rows = (await res.json()) as Array<{ result?: unknown; error?: string }>;
    for (const row of rows) {
      if (row.error) {
        throw new ComputerQueueUnavailableError(
          `Redis pipeline item error: ${row.error}`
        );
      }
    }
    return rows.map((r) => r.result) as T;
  }

  async evalScript<T = unknown>(
    script: string,
    keys: string[],
    args: Array<string | number>
  ): Promise<T> {
    const evalArgs: Array<string | number> = [
      "EVAL",
      script,
      keys.length,
      ...keys,
      ...args,
    ];

    const res = await this.fetchImpl(this.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(evalArgs),
      cache: "no-store",
    }).catch((err) => {
      throw new ComputerQueueUnavailableError(
        `Upstash Redis EVAL unreachable: ${err instanceof Error ? err.message : String(err)}`
      );
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ComputerQueueUnavailableError(
        `Upstash Redis EVAL error (${res.status}): ${text.slice(0, 160)}`
      );
    }

    const data = (await res.json()) as { result?: T; error?: string };
    if (data.error) {
      throw new ComputerQueueUnavailableError(`Redis EVAL error: ${data.error}`);
    }
    return data.result as T;
  }

  async chargeAndAssertBudget(
    plannedOpCommands: number,
    options?: BudgetChargeOptions
  ): Promise<BudgetStatus> {
    const monthKey = currentMonthKey();
    const now = options?.nowMs ?? Date.now();
    const cfg = { ...getComputerBudgetConfig(), ...this.budgetOverride };
    const ceilings = computeBudgetCeilings(cfg.monthlyLimit, cfg.failSafeRatio);
    const totalCharge =
      Math.max(0, Math.ceil(plannedOpCommands)) + BUDGET_ACCOUNTING_SELF_COST;
    const allowExceed = options?.allowBypassForSafety ? 1 : 0;

    if (
      !options?.allowBypassForSafety &&
      this.budgetBlockedCache &&
      this.budgetBlockedCache.monthKey === monthKey &&
      now < this.budgetBlockedCache.blockedUntilMs
    ) {
      const cached = this.budgetBlockedCache.budget;
      throw new BudgetGuardError(
        `Estimated monthly Redis usage (${cached.estimatedTotalCommands}/${cfg.monthlyLimit}) exceeds fail-safe ceiling (${ceilings.normalCeiling}). Computer queueing paused to protect free tier (cooldown active).`,
        cached
      );
    }

    let rawResult: string;
    try {
      rawResult = await this.evalScript<string>(
        BUDGET_INCR_LUA_SCRIPT,
        [budgetUsageKey(monthKey)],
        [
          totalCharge,
          cfg.existingTrafficBuffer,
          ceilings.normalCeiling,
          BUDGET_USAGE_TTL_SEC,
          allowExceed,
          ceilings.rejectCeiling,
          ceilings.emergencyStopCeiling,
        ]
      );
    } catch (err) {
      throw err instanceof ComputerQueueUnavailableError
        ? err
        : new ComputerQueueUnavailableError(
            "Shared budget accounting unavailable; refusing computer-use operation."
          );
    }

    const parsed = JSON.parse(rawResult) as {
      ok: boolean;
      current: number;
      projected: number;
      reserveExhausted?: boolean;
      emergencyExhausted?: boolean;
    };
    const status = computeBudgetStatusFromCount(
      parsed.current,
      monthKey,
      this.budgetOverride,
      { reserveExhausted: parsed.reserveExhausted }
    );

    if (!parsed.ok) {
      const blockedStatus: BudgetStatus = {
        ...status,
        failSafeActive: true,
        ...(parsed.reserveExhausted ? { reserveExhausted: true } : {}),
      };
      if (!options?.allowBypassForSafety) {
        const cooldownMs = parsed.reserveExhausted
          ? BUDGET_RESERVE_EXHAUSTED_COOLDOWN_MS
          : BUDGET_GUARD_COOLDOWN_MS;
        this.budgetBlockedCache = {
          monthKey,
          blockedUntilMs: now + cooldownMs,
          budget: blockedStatus,
        };
      }
      const ceilingLabel = options?.allowBypassForSafety
        ? ceilings.emergencyStopCeiling
        : ceilings.normalCeiling;
      throw new BudgetGuardError(
        `Estimated monthly Redis usage (${parsed.projected + cfg.existingTrafficBuffer}/${cfg.monthlyLimit}) exceeds ${options?.allowBypassForSafety ? "emergency-stop" : "fail-safe"} ceiling (${ceilingLabel}).`,
        blockedStatus
      );
    }

    if (status.failSafeActive && !options?.allowBypassForSafety) {
      this.budgetBlockedCache = {
        monthKey,
        blockedUntilMs: now + BUDGET_GUARD_COOLDOWN_MS,
        budget: status,
      };
    }

    return status;
  }

  async refundUnusedReservation(
    unusedOpCommands: number,
    options?: { allowBypassForSafety?: boolean; nowMs?: number }
  ): Promise<BudgetStatus | null> {
    const unused = Math.floor(unusedOpCommands);
    if (unused < 5) {
      return null;
    }
    const netRefund = unused - 1;
    const monthKey = currentMonthKey();
    const now = options?.nowMs ?? Date.now();
    try {
      const nextVal = await this.command<number>([
        "INCRBY",
        budgetUsageKey(monthKey),
        -netRefund,
      ]);
      const status = computeBudgetStatusFromCount(
        Math.max(0, Number(nextVal || 0)),
        monthKey,
        this.budgetOverride
      );
      if (status.failSafeActive && !options?.allowBypassForSafety) {
        this.budgetBlockedCache = {
          monthKey,
          blockedUntilMs: now + BUDGET_GUARD_COOLDOWN_MS,
          budget: status,
        };
      }
      return status;
    } catch {
      return null;
    }
  }

  async getSharedBudgetStatus(): Promise<BudgetStatus> {
    const monthKey = currentMonthKey();
    const raw = await this.command<string | null>([
      "GET",
      budgetUsageKey(monthKey),
    ]);
    const count = Number(raw || "0");
    if (!Number.isFinite(count) || count < 0) {
      throw new ComputerQueueUnavailableError(
        "Shared budget counter returned invalid data."
      );
    }
    return computeBudgetStatusFromCount(count, monthKey, this.budgetOverride);
  }
}

let cachedDefaultClient: {
  url: string;
  token: string;
  client: UpstashComputerRedisClient;
} | null = null;

export function getAuthoritativeComputerRedis(override?: {
  url?: string | null;
  token?: string | null;
  fetchImpl?: typeof fetch;
  budgetOverride?: Partial<ReturnType<typeof getComputerBudgetConfig>>;
}): ComputerRedisClient {
  const remote = getRemoteVaultConfig();
  const url = override?.url !== undefined ? override.url : remote.url;
  const token = override?.token !== undefined ? override.token : remote.token;

  if (!url || !token) {
    throw new ComputerQueueUnavailableError(
      "UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required for the computer-use task queue. Local filesystem fallback is disabled."
    );
  }

  if (!override) {
    if (
      cachedDefaultClient &&
      cachedDefaultClient.url === url &&
      cachedDefaultClient.token === token
    ) {
      return cachedDefaultClient.client;
    }
    const client = new UpstashComputerRedisClient({ url, token });
    cachedDefaultClient = { url, token, client };
    return client;
  }

  return new UpstashComputerRedisClient({
    url,
    token,
    fetchImpl: override?.fetchImpl,
    budgetOverride: override?.budgetOverride,
  });
}

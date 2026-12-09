import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import {
  computeAgentRequestSignature,
  verifyAgentProxyHeaders,
  verifySignedAgentRequest,
} from "@/lib/server/computer/agent-auth";
import {
  buildCanonicalApprovalPayload,
  signApprovalPayload,
  verifyApprovalIntegrity,
} from "@/lib/server/computer/approval";
import {
  evaluateScreenshotPrivacy,
  redactSensitiveText,
  revalidateRuntimeNavigation,
  sanitizeLocalUiMetadata,
  validateProposalPolicy,
  validateTargetUrl,
} from "@/lib/server/computer/policy";
import {
  CLAIM_LUA_SCRIPT,
  ENQUEUE_LUA_SCRIPT,
  FENCE_COOLDOWN_MS,
  HEAD_KEY,
  LEASE_RENEW_LUA_SCRIPT,
  LEASE_TTL_MS,
  REPORT_LUA_SCRIPT,
  RESET_LUA_SCRIPT,
  STOP_LUA_SCRIPT,
  decryptSensitivePayload,
  enqueueApprovedComputerTask,
  metaKey,
  payloadKey,
  pollAndClaimNextTask,
  readTaskMeta,
  renewTaskLease,
  reportTaskProgress,
  resetEmergencyStop,
  triggerEmergencyStop,
} from "@/lib/server/computer/queue";
import {
  BUDGET_ACCOUNTING_SELF_COST,
  BUDGET_INCR_LUA_SCRIPT,
  BudgetGuardError,
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
  computeBudgetStatusFromCount,
  getAuthoritativeComputerRedis,
} from "@/lib/server/computer/redis";
import type {
  ApprovalSignatureEnvelope,
  BudgetStatus,
  ComputerStep,
} from "@/lib/server/computer/types";

const TEST_ED25519 = crypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const WRONG_ED25519 = crypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
process.env.ULTRON_APPROVAL_PRIVATE_KEY = TEST_ED25519.privateKey;

class InMemoryRedisMock implements ComputerRedisClient {
  private strings = new Map<string, { value: string; expiresAt: number | null }>();
  private hashes = new Map<
    string,
    { fields: Map<string, string>; expiresAt: number | null }
  >();
  private lists = new Map<string, string[]>();
  private nowFn: () => number;
  private estimatedCommands = 0;
  private monthlyLimit: number;
  private existingBuffer: number;

  constructor(options?: {
    nowFn?: () => number;
    monthlyLimit?: number;
    existingBuffer?: number;
  }) {
    this.nowFn = options?.nowFn || (() => Date.now());
    this.monthlyLimit = options?.monthlyLimit ?? 500000;
    this.existingBuffer = options?.existingBuffer ?? 100000;
  }

  private pruneKey(key: string): void {
    const now = this.nowFn();
    const s = this.strings.get(key);
    if (s && s.expiresAt !== null && now >= s.expiresAt) {
      this.strings.delete(key);
    }
    const h = this.hashes.get(key);
    if (h && h.expiresAt !== null && now >= h.expiresAt) {
      this.hashes.delete(key);
    }
  }

  getRawString(key: string): string | null {
    this.pruneKey(key);
    return this.strings.get(key)?.value ?? null;
  }

  getRawHash(key: string): Record<string, string> | null {
    this.pruneKey(key);
    const h = this.hashes.get(key);
    if (!h) return null;
    return Object.fromEntries(h.fields.entries());
  }

  setRawString(key: string, value: string, ttlSec?: number): void {
    const expiresAt =
      ttlSec !== undefined ? this.nowFn() + ttlSec * 1000 : null;
    this.strings.set(key, { value, expiresAt });
  }

  deleteKey(key: string): void {
    this.strings.delete(key);
    this.hashes.delete(key);
    this.lists.delete(key);
  }

  async chargeAndAssertBudget(
    plannedOpCommands: number,
    options?: { allowBypassForSafety?: boolean }
  ): Promise<BudgetStatus> {
    const totalCharge =
      Math.max(0, Math.ceil(plannedOpCommands)) + BUDGET_ACCOUNTING_SELF_COST;
    const raw = await this.evalScript<string>(
      BUDGET_INCR_LUA_SCRIPT,
      ["ultron:cu:usage:2026-12"],
      [
        totalCharge,
        this.existingBuffer,
        Math.floor(this.monthlyLimit * 0.9),
        3456000,
        options?.allowBypassForSafety ? 1 : 0,
      ]
    );
    const parsed = JSON.parse(raw) as { ok: boolean; current: number };
    const status = computeBudgetStatusFromCount(parsed.current, "2026-12", {
      monthlyLimit: this.monthlyLimit,
      existingTrafficBuffer: this.existingBuffer,
    });
    if (!parsed.ok && !options?.allowBypassForSafety) {
      throw new BudgetGuardError("Budget fail-safe active", status);
    }
    return status;
  }

  async getSharedBudgetStatus(): Promise<BudgetStatus> {
    return computeBudgetStatusFromCount(this.estimatedCommands, "2026-12", {
      monthlyLimit: this.monthlyLimit,
      existingTrafficBuffer: this.existingBuffer,
    });
  }

  async command<T = unknown>(args: Array<string | number>): Promise<T> {
    const cmd = String(args[0]).toUpperCase();

    if (cmd === "GET") {
      const k = String(args[1]);
      this.pruneKey(k);
      return (this.strings.get(k)?.value ?? null) as T;
    }

    if (cmd === "MGET") {
      const out = args.slice(1).map((raw) => {
        const k = String(raw);
        this.pruneKey(k);
        return this.strings.get(k)?.value ?? null;
      });
      return out as T;
    }

    if (cmd === "SET") {
      const k = String(args[1]);
      const val = String(args[2]);
      const flags = args.slice(3).map((x) => String(x).toUpperCase());
      const nx = flags.includes("NX");
      const exIdx = flags.indexOf("EX");
      const ttlSec = exIdx >= 0 ? Number(args[3 + exIdx + 1]) : undefined;
      this.pruneKey(k);
      if (nx && (this.strings.has(k) || this.hashes.has(k))) {
        return null as T;
      }
      this.setRawString(k, val, ttlSec);
      return "OK" as T;
    }

    if (cmd === "DEL") {
      let deleted = 0;
      for (const raw of args.slice(1)) {
        const k = String(raw);
        if (this.strings.delete(k) || this.hashes.delete(k) || this.lists.delete(k)) {
          deleted += 1;
        }
      }
      return deleted as T;
    }

    if (cmd === "LLEN") {
      const k = String(args[1]);
      return (this.lists.get(k)?.length ?? 0) as T;
    }

    if (cmd === "HGETALL") {
      const k = String(args[1]);
      return this.getRawHash(k) as T;
    }

    if (cmd === "INCRBY") {
      const k = String(args[1]);
      const delta = Number(args[2]);
      const next = Number(this.getRawString(k) || "0") + delta;
      this.estimatedCommands = next;
      this.setRawString(k, String(next), 3456000);
      return next as T;
    }

    throw new Error(`Unsupported mock Redis command: ${cmd}`);
  }

  async pipeline<T = unknown[]>(
    commands: Array<Array<string | number>>
  ): Promise<T> {
    const results: unknown[] = [];
    for (const c of commands) {
      results.push(await this.command(c));
    }
    return results as T;
  }

  async evalScript<T = unknown>(
    script: string,
    keys: string[],
    args: Array<string | number>
  ): Promise<T> {
    if (script === BUDGET_INCR_LUA_SCRIPT) {
      const [usageKey] = keys;
      const charge = Number(args[0]);
      const existingBuffer = Number(args[1]);
      const failSafeThreshold = Number(args[2]);
      const allowExceed = Number(args[4]);
      const rejectCeiling = Number(args[5] ?? failSafeThreshold);
      const emergencyStopCeiling = Number(args[6] ?? failSafeThreshold);
      const cur = Number(this.getRawString(usageKey) || "0");
      if (allowExceed === 0 && cur + charge + existingBuffer > failSafeThreshold) {
        return JSON.stringify({
          ok: false,
          current: cur,
          projected: cur + charge,
          reserveExhausted: cur + 3 + existingBuffer > rejectCeiling,
        }) as T;
      }
      if (allowExceed === 1 && cur + charge + existingBuffer > emergencyStopCeiling) {
        return JSON.stringify({
          ok: false,
          current: cur,
          projected: cur + charge,
          emergencyExhausted: true,
        }) as T;
      }
      const nextVal = cur + charge;
      this.estimatedCommands = nextVal;
      this.setRawString(usageKey, String(nextVal), Number(args[3]));
      return JSON.stringify({
        ok: true,
        current: nextVal,
        projected: nextVal,
      }) as T;
    }

    if (script === ENQUEUE_LUA_SCRIPT) {
      const [pKey, mKey, qKey, hKey, kKey, propKey, stopGenKey] = keys;
      if (this.getRawString(kKey)) {
        return JSON.stringify({ ok: false, code: "KILL_SWITCH_ACTIVE" }) as T;
      }
      if (!this.getRawString(pKey)) {
        return JSON.stringify({ ok: false, code: "PAYLOAD_MISSING" }) as T;
      }
      if (this.hashes.has(mKey)) {
        return JSON.stringify({ ok: false, code: "TASK_ID_COLLISION" }) as T;
      }
      const stopGen = this.getRawString(stopGenKey) || "0";
      const ttlSec = Number(args[11]);
      const taskId = String(args[0]);
      this.setRawString(propKey, `committed|${taskId}`, Number(args[13] || ttlSec));
      const fields = new Map<string, string>([
        ["taskId", taskId],
        ["status", "queued"],
        ["committed", "1"],
        ["stopGen", stopGen],
        ["riskTier", String(args[1])],
        ["sensitivity", String(args[2])],
        ["target", String(args[3])],
        ["createdAt", String(args[4])],
        ["expiresAt", String(args[5])],
        ["attempts", "0"],
        ["maxAttempts", String(args[6])],
        ["leaseId", ""],
        ["leaseExpiresAt", "0"],
        ["claimedBy", ""],
        ["currentStepIndex", "0"],
        ["totalSteps", String(args[7])],
        ["approvalHash", String(args[8])],
        ["approvalScope", String(args[9])],
        ["approvedAt", String(args[10])],
        ["abortCode", ""],
        ["updatedAt", String(args[10])],
      ]);
      this.hashes.set(mKey, {
        fields,
        expiresAt: this.nowFn() + ttlSec * 1000,
      });
      const pEntry = this.strings.get(pKey);
      if (pEntry) {
        pEntry.expiresAt = this.nowFn() + ttlSec * 1000;
      }
      const list = this.lists.get(qKey) || [];
      list.unshift(String(args[0]));
      this.lists.set(qKey, list);
      this.setRawString(hKey, "1");
      return JSON.stringify({ ok: true, code: "QUEUED" }) as T;
    }

    if (script === CLAIM_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      const nowMs = Number(args[0]);
      const leaseId = String(args[1]);
      const leaseTtlMs = Number(args[2]);
      const agentId = String(args[4]);
      const fenceCooldownMs = Number(args[5]);
      const terminalTtlSec = Number(args[6]);
      const activeTtlSec = Number(args[7]);

      const qList = this.lists.get(qKey) || [];
      if (this.getRawString(kKey)) {
        this.setRawString(hKey, qList.length > 0 ? "1" : "0");
        return JSON.stringify({ status: "KILL_ACTIVE" }) as T;
      }

      const activeId = this.getRawString(aKey);
      if (activeId) {
        const aMeta = this.hashes.get(metaKey(activeId));
        const aStatus = aMeta?.fields.get("status");
        const aLeaseExp = Number(aMeta?.fields.get("leaseExpiresAt") || "0");
        if (aStatus === "leased" || aStatus === "running") {
          if (nowMs < aLeaseExp + fenceCooldownMs) {
            return JSON.stringify({
              status: "ACTIVE_BUSY",
              activeTaskId: activeId,
            }) as T;
          }
          const aRisk = aMeta!.fields.get("riskTier");
          const aSens = aMeta!.fields.get("sensitivity");
          const aAttempts = Number(aMeta!.fields.get("attempts") || "0");
          const aMax = Number(aMeta!.fields.get("maxAttempts") || "1");
          this.strings.delete(aKey);
          if (aRisk === "low" && aSens === "public" && aAttempts < aMax) {
            aMeta!.fields.set("status", "queued");
            aMeta!.fields.set("leaseId", "");
            aMeta!.fields.set("leaseExpiresAt", "0");
            aMeta!.fields.set("updatedAt", String(nowMs));
            qList.push(activeId);
            this.lists.set(qKey, qList);
            this.setRawString(hKey, "1");
          } else {
            aMeta!.fields.set("status", "outcome_unknown");
            aMeta!.fields.set("abortCode", "LEASE_EXPIRED_OUTCOME_UNKNOWN");
            aMeta!.fields.set("leaseId", "");
            aMeta!.fields.set("updatedAt", String(nowMs));
            aMeta!.expiresAt = this.nowFn() + terminalTtlSec * 1000;
            const pEntry = this.strings.get(payloadKey(activeId));
            if (pEntry) pEntry.expiresAt = this.nowFn() + terminalTtlSec * 1000;
            return JSON.stringify({
              status: "OUTCOME_UNKNOWN",
              taskId: activeId,
            }) as T;
          }
        } else {
          this.strings.delete(aKey);
        }
      }

      while (true) {
        const nextId = qList.pop();
        this.lists.set(qKey, qList);
        this.setRawString(hKey, qList.length > 0 ? "1" : "0");
        if (!nextId) {
          return JSON.stringify({ status: "EMPTY" }) as T;
        }
        const mKey = metaKey(nextId);
        const pKey = payloadKey(nextId);
        this.pruneKey(mKey);
        this.pruneKey(pKey);
        const mHash = this.hashes.get(mKey);
        const pStr = this.strings.get(pKey);
        if (!mHash || !pStr) {
          this.deleteKey(mKey);
          this.deleteKey(pKey);
          continue;
        }
        const tStatus = mHash.fields.get("status");
        const expAt = Number(mHash.fields.get("expiresAt") || "0");
        if (nowMs > expAt) {
          mHash.fields.set("status", "expired");
          mHash.fields.set("abortCode", "TASK_EXPIRED");
          mHash.fields.set("updatedAt", String(nowMs));
          mHash.expiresAt = this.nowFn() + terminalTtlSec * 1000;
          pStr.expiresAt = this.nowFn() + terminalTtlSec * 1000;
        } else if (tStatus === "queued") {
          const attempts = Number(mHash.fields.get("attempts") || "0") + 1;
          const leaseExp = nowMs + leaseTtlMs;
          mHash.fields.set("status", "leased");
          mHash.fields.set("leaseId", leaseId);
          mHash.fields.set("leaseExpiresAt", String(leaseExp));
          mHash.fields.set("claimedBy", agentId);
          mHash.fields.set("attempts", String(attempts));
          mHash.fields.set("updatedAt", String(nowMs));
          mHash.expiresAt = this.nowFn() + activeTtlSec * 1000;
          pStr.expiresAt = this.nowFn() + activeTtlSec * 1000;
          this.setRawString(aKey, nextId, activeTtlSec);
          return JSON.stringify({
            status: "CLAIMED",
            taskId: nextId,
            leaseId,
            leaseExpiresAt: leaseExp,
          }) as T;
        }
      }
    }

    if (script === LEASE_RENEW_LUA_SCRIPT) {
      const [mKey, pKey, aKey, kKey] = keys;
      const nowMs = Number(args[0]);
      const leaseId = String(args[1]);
      const leaseTtlMs = Number(args[2]);
      const stepIndex = String(args[4]);
      const activeTtlSec = Number(args[5]);
      const taskId = String(args[6]);

      if (this.getRawString(kKey)) {
        return JSON.stringify({ ok: false, code: "KILL_SWITCH_ACTIVE" }) as T;
      }
      const mHash = this.hashes.get(mKey);
      const pStr = this.strings.get(pKey);
      if (!mHash || !pStr) {
        return JSON.stringify({ ok: false, code: "TASK_MISSING" }) as T;
      }
      const curStatus = mHash.fields.get("status");
      const curLease = mHash.fields.get("leaseId");
      const curExp = Number(mHash.fields.get("leaseExpiresAt") || "0");
      if ((curStatus !== "leased" && curStatus !== "running") || curLease !== leaseId) {
        return JSON.stringify({ ok: false, code: "LEASE_CONFLICT" }) as T;
      }
      if (nowMs > curExp) {
        return JSON.stringify({ ok: false, code: "LEASE_EXPIRED" }) as T;
      }
      const nextExp = nowMs + leaseTtlMs;
      mHash.fields.set("status", "running");
      mHash.fields.set("leaseExpiresAt", String(nextExp));
      mHash.fields.set("currentStepIndex", stepIndex);
      mHash.fields.set("updatedAt", String(nowMs));
      mHash.expiresAt = this.nowFn() + activeTtlSec * 1000;
      pStr.expiresAt = this.nowFn() + activeTtlSec * 1000;
      this.setRawString(aKey, taskId, activeTtlSec);
      return JSON.stringify({ ok: true, leaseExpiresAt: nextExp }) as T;
    }

    if (script === REPORT_LUA_SCRIPT) {
      const [mKey, pKey, aKey, kKey] = keys;
      const taskId = String(args[0]);
      const leaseId = String(args[1]);
      let nextStatus = String(args[2]);
      const stepIndex = String(args[3]);
      let abortCode = String(args[4]);
      const nowMs = Number(args[5]);
      const leaseTtlMs = Number(args[6]);
      const activeTtlSec = Number(args[8]);
      const terminalTtlSec = Number(args[9]);

      const mHash = this.hashes.get(mKey);
      if (!mHash) {
        return JSON.stringify({ ok: false, code: "TASK_MISSING" }) as T;
      }
      const curStatus = mHash.fields.get("status");
      const curLease = mHash.fields.get("leaseId");
      if (curStatus === "aborted") {
        return JSON.stringify({ ok: false, code: "TASK_ALREADY_ABORTED" }) as T;
      }
      if ((curStatus !== "leased" && curStatus !== "running") || curLease !== leaseId) {
        return JSON.stringify({ ok: false, code: "LEASE_CONFLICT" }) as T;
      }
      if (this.getRawString(kKey) && nextStatus === "running") {
        nextStatus = "aborted";
        abortCode = "KILL_SWITCH_ACTIVE";
      }
      const isTerminal = [
        "completed",
        "failed",
        "aborted",
        "expired",
        "outcome_unknown",
        "needs_approval",
      ].includes(nextStatus);

      const pStr = this.strings.get(pKey);
      if (isTerminal) {
        mHash.fields.set("status", nextStatus);
        mHash.fields.set("currentStepIndex", stepIndex);
        mHash.fields.set("abortCode", abortCode);
        mHash.fields.set("leaseId", "");
        mHash.fields.set("leaseExpiresAt", "0");
        mHash.fields.set("updatedAt", String(nowMs));
        this.strings.delete(aKey);
        mHash.expiresAt = this.nowFn() + terminalTtlSec * 1000;
        if (pStr) pStr.expiresAt = this.nowFn() + terminalTtlSec * 1000;
        return JSON.stringify({
          ok: true,
          status: nextStatus,
          terminal: true,
        }) as T;
      }

      const nextExp = nowMs + leaseTtlMs;
      mHash.fields.set("status", "running");
      mHash.fields.set("currentStepIndex", stepIndex);
      mHash.fields.set("leaseExpiresAt", String(nextExp));
      mHash.fields.set("updatedAt", String(nowMs));
      mHash.expiresAt = this.nowFn() + activeTtlSec * 1000;
      if (pStr) pStr.expiresAt = this.nowFn() + activeTtlSec * 1000;
      this.setRawString(aKey, taskId, activeTtlSec);
      return JSON.stringify({
        ok: true,
        status: "running",
        leaseExpiresAt: nextExp,
        terminal: false,
      }) as T;
    }

    if (script === STOP_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      const nowMs = String(args[0]);
      const reason = String(args[1]);
      const killTtlSec = Number(args[2]);
      const terminalTtlSec = Number(args[3]);
      this.setRawString(kKey, `${reason}:${nowMs}`, killTtlSec);

      const activeId = this.getRawString(aKey);
      if (activeId) {
        const aMeta = this.hashes.get(metaKey(activeId));
        if (aMeta) {
          aMeta.fields.set("status", "aborted");
          aMeta.fields.set("abortCode", reason);
          aMeta.fields.set("leaseId", "");
          aMeta.fields.set("leaseExpiresAt", "0");
          aMeta.fields.set("updatedAt", nowMs);
          aMeta.expiresAt = this.nowFn() + terminalTtlSec * 1000;
        }
        const aPayload = this.strings.get(payloadKey(activeId));
        if (aPayload) aPayload.expiresAt = this.nowFn() + terminalTtlSec * 1000;
        this.strings.delete(aKey);
      }

      const qList = this.lists.get(qKey) || [];
      let abortedQueued = 0;
      while (qList.length > 0) {
        const qId = qList.pop()!;
        abortedQueued += 1;
        const qMeta = this.hashes.get(metaKey(qId));
        if (qMeta) {
          qMeta.fields.set("status", "aborted");
          qMeta.fields.set("abortCode", reason);
          qMeta.fields.set("updatedAt", nowMs);
          qMeta.expiresAt = this.nowFn() + terminalTtlSec * 1000;
        }
        const qPayload = this.strings.get(payloadKey(qId));
        if (qPayload) qPayload.expiresAt = this.nowFn() + terminalTtlSec * 1000;
      }
      this.lists.set(qKey, qList);
      this.setRawString(hKey, "0");
      return JSON.stringify({ ok: true, killConfirmed: true, abortedQueued }) as T;
    }

    if (script === RESET_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      const nowMs = Number(args[0]);
      const fenceCooldownMs = Number(args[1]);
      const qList = this.lists.get(qKey) || [];
      if (qList.length > 0) {
        this.setRawString(hKey, "1");
        return JSON.stringify({ ok: false, code: "QUEUE_NOT_EMPTY" }) as T;
      }
      const activeId = this.getRawString(aKey);
      if (activeId) {
        const aMeta = this.hashes.get(metaKey(activeId));
        const aStatus = aMeta?.fields.get("status");
        const aLeaseExp = Number(aMeta?.fields.get("leaseExpiresAt") || "0");
        if (
          (aStatus === "leased" || aStatus === "running") &&
          nowMs < aLeaseExp + fenceCooldownMs
        ) {
          const retryAfterSeconds = Math.ceil(
            (aLeaseExp + fenceCooldownMs - nowMs) / 1000
          );
          return JSON.stringify({
            ok: false,
            code: "ACTIVE_WORKER_COOLING_DOWN",
            retryAfterSeconds,
          }) as T;
        }
        this.strings.delete(aKey);
      }
      this.strings.delete(kKey);
      this.setRawString(hKey, "0");
      return JSON.stringify({ ok: true }) as T;
    }

    throw new Error("Unknown Lua script");
  }
}

const TEST_APPROVAL_SECRET = "9f4b3c8a1d7e2056f8a9c4b1e3d70259a8c4e1b7d30952f6a1c8e4b2d90753a1";
const TEST_VAULT_SECRET = "vault-secret-dedicated-1234567890-abcdef";
const TEST_AGENT_TOKEN = "agent-token-dedicated-1234567890-abcdef";
const TEST_PREV_TOKEN = "agent-token-previous-0987654321-fedcba";

const PUBLIC_DNS_LOOKUP = async () => [{ address: "93.184.216.34", family: 4 }];

test("authoritative Redis fails closed when Upstash credentials are missing", () => {
  assert.throws(
    () => getAuthoritativeComputerRedis({ url: null, token: null }),
    (err: unknown) =>
      err instanceof ComputerQueueUnavailableError &&
      err.status === 503 &&
      err.code === "COMPUTER_QUEUE_UNAVAILABLE"
  );
});

test("approval signing requires dedicated ULTRON_AGENT_APPROVAL_SECRET without fallback", () => {
  const payload = buildCanonicalApprovalPayload({
    taskId: "cu-1",
    riskTier: "low",
    sensitivity: "public",
    target: "browser",
    expiresAt: Date.now() + 60_000,
    steps: [
      {
        index: 0,
        kind: "browser.extract_summary",
        targetUrl: "https://example.com",
      },
    ],
  });

  assert.throws(
    () => signApprovalPayload({ payload, approvalPrivateKey: null }),
    /ULTRON_APPROVAL_PRIVATE_KEY is missing/
  );

  const signed = signApprovalPayload({
    payload,
    approvalPrivateKey: TEST_ED25519.privateKey,
  });

  const ok = verifyApprovalIntegrity({
    meta: {
      taskId: payload.taskId,
      riskTier: payload.riskTier,
      sensitivity: payload.sensitivity,
      target: payload.target,
      expiresAt: payload.expiresAt,
      approvalHash: signed.approvalHash,
    },
    steps: payload.steps,
    approvalSignature: signed.approvalSignature,
    approvalPublicKey: TEST_ED25519.publicKey,
  });
  assert.equal(ok.valid, true);

  const wrongKey = verifyApprovalIntegrity({
    meta: {
      taskId: payload.taskId,
      riskTier: payload.riskTier,
      sensitivity: payload.sensitivity,
      target: payload.target,
      expiresAt: payload.expiresAt,
      approvalHash: signed.approvalHash,
    },
    steps: payload.steps,
    approvalSignature: signed.approvalSignature,
    approvalPublicKey: WRONG_ED25519.publicKey,
  });
  assert.equal(wrongKey.valid, false);
  assert.equal(wrongKey.reason, "APPROVAL_SIGNATURE_INVALID");
});

test("encrypted metadata separation keeps URLs/text out of Redis meta hash", async () => {
  const now = 1_765_000_000_000;
  const redis = new InMemoryRedisMock({ nowFn: () => now });
  const secretSteps: ComputerStep[] = [
    {
      index: 0,
      kind: "browser.type",
      targetUrl: "https://empowerlife4u.example/portal",
      selector: "#client-note",
      text: "Private coaching note for Rahul",
      recipient: "rahul@example.com",
      postcondition: { type: "textContains", value: "Saved" },
    },
  ];

  const { taskId } = await enqueueApprovedComputerTask({
    summary: "Update Rahul's coaching note",
    target: "browser",
    riskTier: "high",
    sensitivity: "public",
    approvalScope: "explicit_high",
    steps: secretSteps,
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });

  const rawMeta = redis.getRawHash(metaKey(taskId));
  assert.ok(rawMeta);
  const metaSerialized = JSON.stringify(rawMeta);
  assert.equal(metaSerialized.includes("empowerlife4u.example"), false);
  assert.equal(metaSerialized.includes("Private coaching note"), false);
  assert.equal(metaSerialized.includes("rahul@example.com"), false);
  assert.equal(metaSerialized.includes("#client-note"), false);
  assert.equal(rawMeta.riskTier, "high");
  assert.equal(rawMeta.status, "queued");

  const rawPayload = redis.getRawString(payloadKey(taskId));
  assert.ok(rawPayload);
  assert.equal(rawPayload.includes("Private coaching note"), false);
  assert.equal(
    decryptSensitivePayload(rawPayload, "wrong-vault-secret-000000000000"),
    null
  );
  const decrypted = decryptSensitivePayload<{ steps: ComputerStep[] }>(
    rawPayload,
    TEST_VAULT_SECRET
  );
  assert.equal(decrypted?.steps[0].text, "Private coaching note for Rahul");
});

test("queue survives past 5 minutes and recovers if queue hint is missing", async () => {
  let now = 1_765_000_000_000;
  const redis = new InMemoryRedisMock({ nowFn: () => now });

  const { taskId } = await enqueueApprovedComputerTask({
    summary: "Check NPTEL announcements",
    target: "browser",
    riskTier: "low",
    sensitivity: "public",
    approvalScope: "autonomous_read",
    expiresInMs: 600_000,
    steps: [
      {
        index: 0,
        kind: "browser.extract_summary",
        targetUrl: "https://example.com",
      },
    ],
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });

  now += 360_000;
  redis.setRawString(HEAD_KEY, "0");

  const normalPoll = await pollAndClaimNextTask({
    agentId: "agent-1",
    sweepQueue: false,
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(normalPoll.task, null);

  const sweepPoll = await pollAndClaimNextTask({
    agentId: "agent-1",
    sweepQueue: true,
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(sweepPoll.task?.meta.taskId, taskId);
  assert.equal(sweepPoll.task?.meta.status, "leased");
});

test("long >45s action stays alive via lease heartbeat; expired side-effecting task becomes outcome_unknown", async () => {
  let now = 1_765_000_000_000;
  const redis = new InMemoryRedisMock({ nowFn: () => now });

  const { taskId } = await enqueueApprovedComputerTask({
    summary: "Open VS Code",
    target: "desktop",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [{ index: 0, kind: "desktop.launch_app", appId: "code" }],
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });

  const claimed = await pollAndClaimNextTask({
    agentId: "agent-1",
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.ok(claimed.task);
  const leaseId = claimed.task.meta.leaseId;

  for (const delta of [12_000, 12_000, 12_000, 12_000]) {
    now += delta;
    const renewed = await renewTaskLease({
      taskId,
      leaseId,
      currentStepIndex: 0,
      nowMs: now,
      redis,
    });
    assert.equal(renewed.ok, true);
  }

  now += 50_000;
  const duringCooldown = await pollAndClaimNextTask({
    agentId: "agent-2",
    sweepQueue: true,
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(duringCooldown.task, null);
  assert.equal(duringCooldown.outcomeUnknownTaskId, undefined);

  now += FENCE_COOLDOWN_MS + 1000;
  const afterCooldown = await pollAndClaimNextTask({
    agentId: "agent-2",
    sweepQueue: true,
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(afterCooldown.task, null);
  assert.equal(afterCooldown.outcomeUnknownTaskId, taskId);

  const metaAfter = await readTaskMeta(taskId, redis);
  assert.equal(metaAfter?.status, "outcome_unknown");
  assert.equal(metaAfter?.attempts, 1);

  const staleReport = await reportTaskProgress({
    taskId,
    leaseId,
    nextStatus: "completed",
    currentStepIndex: 1,
    nowMs: now,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(staleReport.ok, false);
  assert.equal(staleReport.code, "LEASE_CONFLICT");
});

test("duplicate concurrent claims allow only one winner and missing payload is rejected", async () => {
  let now = 1_765_000_000_000;
  const redis = new InMemoryRedisMock({ nowFn: () => now });

  await enqueueApprovedComputerTask({
    summary: "Read page",
    target: "browser",
    riskTier: "low",
    sensitivity: "public",
    approvalScope: "autonomous_read",
    steps: [
      {
        index: 0,
        kind: "browser.extract_summary",
        targetUrl: "https://example.com",
      },
    ],
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });

  const [a, b] = await Promise.all([
    pollAndClaimNextTask({
      agentId: "worker-a",
      nowMs: now,
      approvalSecret: TEST_APPROVAL_SECRET,
      vaultSecret: TEST_VAULT_SECRET,
      redis,
    }),
    pollAndClaimNextTask({
      agentId: "worker-b",
      nowMs: now,
      approvalSecret: TEST_APPROVAL_SECRET,
      vaultSecret: TEST_VAULT_SECRET,
      redis,
    }),
  ]);

  const winners = [a.task, b.task].filter(Boolean);
  assert.equal(winners.length, 1);

  now += 1000;
  const { taskId: brokenId } = await enqueueApprovedComputerTask({
    summary: "Broken payload task",
    target: "browser",
    riskTier: "low",
    sensitivity: "public",
    approvalScope: "autonomous_read",
    steps: [
      {
        index: 0,
        kind: "browser.extract_summary",
        targetUrl: "https://example.com",
      },
    ],
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });
  await reportTaskProgress({
    taskId: winners[0]!.meta.taskId,
    leaseId: winners[0]!.meta.leaseId,
    nextStatus: "completed",
    currentStepIndex: 1,
    nowMs: now,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });

  redis.deleteKey(payloadKey(brokenId));
  const brokenClaim = await pollAndClaimNextTask({
    agentId: "worker-a",
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(brokenClaim.task, null);
  assert.equal(await readTaskMeta(brokenId, redis), null);
});

test("tampered approval payload is rejected and never returned as executable", async () => {
  const now = 1_765_000_000_000;
  const redis = new InMemoryRedisMock({ nowFn: () => now });

  const { taskId } = await enqueueApprovedComputerTask({
    summary: "Open example.com",
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [
      {
        index: 0,
        kind: "browser.navigate",
        targetUrl: "https://example.com",
      },
    ],
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });

  const cipher = redis.getRawString(payloadKey(taskId))!;
  const decrypted = decryptSensitivePayload<{
    summary: string;
    steps: ComputerStep[];
    approvalSignature: ApprovalSignatureEnvelope;
  }>(cipher, TEST_VAULT_SECRET)!;
  decrypted.steps[0].targetUrl = "https://evil.example";
  const { encryptSensitivePayload } = await import("@/lib/server/computer/queue");
  redis.setRawString(
    payloadKey(taskId),
    encryptSensitivePayload(decrypted, TEST_VAULT_SECRET),
    1800
  );

  const claim = await pollAndClaimNextTask({
    agentId: "agent-1",
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(claim.task, null);
  const meta = await readTaskMeta(taskId, redis);
  assert.equal(meta?.status, "failed");
  assert.equal(meta?.abortCode, "APPROVAL_HASH_MISMATCH");
});

test("emergency stop aborts queued/active work and reset enforces active cooldown", async () => {
  let now = 1_765_000_000_000;
  const redis = new InMemoryRedisMock({ nowFn: () => now });

  const { taskId } = await enqueueApprovedComputerTask({
    summary: "Navigate",
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [
      { index: 0, kind: "browser.navigate", targetUrl: "https://example.com" },
    ],
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });

  const claimed = await pollAndClaimNextTask({
    agentId: "agent-1",
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.ok(claimed.task);

  const stopRes = await triggerEmergencyStop({
    reason: "USER_UI_STOP",
    nowMs: now,
    redis,
  });
  assert.equal(stopRes.ok, true);
  assert.equal((await readTaskMeta(taskId, redis))?.status, "aborted");

  const pollStopped = await pollAndClaimNextTask({
    agentId: "agent-1",
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  assert.equal(pollStopped.killSwitch, true);
  assert.equal(pollStopped.task, null);

  await assert.rejects(
    () =>
      enqueueApprovedComputerTask({
        summary: "Blocked while kill active",
        target: "browser",
        riskTier: "low",
        sensitivity: "public",
        approvalScope: "autonomous_read",
        steps: [
          {
            index: 0,
            kind: "browser.extract_summary",
            targetUrl: "https://example.com",
          },
        ],
        nowMs: now,
        approvalSecret: TEST_APPROVAL_SECRET,
        vaultSecret: TEST_VAULT_SECRET,
        dnsLookup: PUBLIC_DNS_LOOKUP,
        redis,
      }),
    /KILL_SWITCH_ACTIVE/
  );

  const resetOk = await resetEmergencyStop({ nowMs: now, redis });
  assert.equal(resetOk.ok, true);

  const { taskId: activeId } = await enqueueApprovedComputerTask({
    summary: "Active work",
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [
      { index: 0, kind: "browser.navigate", targetUrl: "https://example.com" },
    ],
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    dnsLookup: PUBLIC_DNS_LOOKUP,
    redis,
  });
  await pollAndClaimNextTask({
    agentId: "agent-1",
    nowMs: now,
    approvalSecret: TEST_APPROVAL_SECRET,
    vaultSecret: TEST_VAULT_SECRET,
    redis,
  });
  const resetBlocked = await resetEmergencyStop({ nowMs: now, redis });
  assert.equal(resetBlocked.ok, false);
  assert.equal(resetBlocked.code, "ACTIVE_WORKER_COOLING_DOWN");
  assert.equal((await readTaskMeta(activeId, redis))?.status, "leased");

  now += LEASE_TTL_MS + FENCE_COOLDOWN_MS + 1000;
  const resetAfterCooldown = await resetEmergencyStop({ nowMs: now, redis });
  assert.equal(resetAfterCooldown.ok, true);
});

test("policy enforces redirect origin revalidation, authenticated read-only scopes, and fail-closed privacy", () => {
  assert.equal(validateTargetUrl("http://127.0.0.1:3000").valid, false);
  assert.equal(validateTargetUrl("file:///etc/passwd").valid, false);
  assert.equal(validateTargetUrl("https://accounts.google.com/signin").valid, false);

  const deniedAuth = validateProposalPolicy({
    target: "browser",
    riskTier: "low",
    sensitivity: "authenticated",
    approvalScope: "autonomous_read",
    steps: [
      {
        index: 0,
        kind: "browser.extract_summary",
        targetUrl: "https://studio.youtube.com",
      },
    ],
    readOnlyAuthOrigins: [],
  });
  assert.equal(deniedAuth.valid, false);
  assert.equal(deniedAuth.reason, "AUTHENTICATED_ORIGIN_SCOPE_NOT_GRANTED");

  const allowedAuth = validateProposalPolicy({
    target: "browser",
    riskTier: "low",
    sensitivity: "authenticated",
    approvalScope: "autonomous_read",
    steps: [
      {
        index: 0,
        kind: "browser.extract_summary",
        targetUrl: "https://studio.youtube.com/channel",
      },
    ],
    readOnlyAuthOrigins: ["https://studio.youtube.com"],
  });
  assert.equal(allowedAuth.valid, true);

  const redirectDenied = revalidateRuntimeNavigation({
    approvedOrigins: allowedAuth.approvedOrigins,
    observedUrl: "https://evil-redirect.example/login",
    sensitivity: "authenticated",
    readOnlyAuthOrigins: ["https://studio.youtube.com"],
  });
  assert.equal(redirectDenied.allowed, false);
  assert.equal(redirectDenied.reason, "ORIGIN_MISMATCH_TRANSFER_BLOCKED");

  const blockedTerminal = validateProposalPolicy({
    target: "desktop",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [{ index: 0, kind: "desktop.launch_app", appId: "gnome-terminal" }],
    allowedApps: ["code", "libreoffice", "nautilus"],
  });
  assert.equal(blockedTerminal.valid, false);
  assert.equal(blockedTerminal.reason, "APP_NOT_ALLOWLISTED");

  assert.equal(
    evaluateScreenshotPrivacy({
      target: "browser",
      url: "https://example.com/dashboard",
      hasVisiblePasswordOrOtpInput: true,
      domAccessible: true,
    }).allowed,
    false
  );
  assert.equal(
    evaluateScreenshotPrivacy({
      target: "browser",
      url: "https://example.com/dashboard",
      domAccessible: false,
    }).allowed,
    false
  );
  assert.equal(
    evaluateScreenshotPrivacy({
      target: "desktop",
      windowTitle: "Bitwarden - Vault",
    }).allowed,
    false
  );
  assert.equal(
    evaluateScreenshotPrivacy({
      target: "desktop",
      windowTitle: "",
    }).allowed,
    false
  );

  assert.deepEqual(
    sanitizeLocalUiMetadata({
      target: "desktop",
      windowTitle: "LibreOffice Writer",
      includeWindowTitle: false,
    }),
    {}
  );

  const redacted = redactSensitiveText("token Bearer abcdefghijklmnop12345");
  assert.equal(redacted.safe, true);
  assert.equal(redacted.text.includes("abcdefghijklmnop12345"), false);

  const uncertain = redactSensitiveText("password=mySuperSecretValue");
  assert.equal(uncertain.safe, false);
});

test("agent auth supports token rotation, signature checks, and replay protection", async () => {
  const usedNonces = new Set<string>();
  const consumeNonce = async (key: string) => {
    if (usedNonces.has(key)) return false;
    usedNonces.add(key);
    return true;
  };

  const now = 1_765_000_000_000;
  const nonce = crypto.randomBytes(16).toString("hex");
  const rawBody = JSON.stringify({ agentId: "pc-1" });
  const sig = computeAgentRequestSignature({
    token: TEST_PREV_TOKEN,
    timestamp: String(now),
    nonce,
    method: "POST",
    pathname: "/api/agent/poll",
    rawBody,
  });

  const makeReq = () =>
    new Request("https://ultron.example/api/agent/poll", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${TEST_PREV_TOKEN}`,
        "x-ultron-timestamp": String(now),
        "x-ultron-nonce": nonce,
        "x-ultron-signature": sig,
      },
      body: rawBody,
    });

  const proxyOk = verifyAgentProxyHeaders(makeReq(), {
    agentToken: TEST_AGENT_TOKEN,
    agentTokenPrevious: TEST_PREV_TOKEN,
    nowMs: now,
  });
  assert.equal(proxyOk.ok, true);

  const first = await verifySignedAgentRequest({
    request: makeReq(),
    rawBody,
    consumeNonce,
    override: {
      agentToken: TEST_AGENT_TOKEN,
      agentTokenPrevious: TEST_PREV_TOKEN,
      nowMs: now,
    },
  });
  assert.equal(first.ok, true);

  const replay = await verifySignedAgentRequest({
    request: makeReq(),
    rawBody,
    consumeNonce,
    override: {
      agentToken: TEST_AGENT_TOKEN,
      agentTokenPrevious: TEST_PREV_TOKEN,
      nowMs: now,
    },
  });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, "REPLAY_DETECTED");
});

test("command budget guard trips fail-safe before reaching Upstash monthly cap", async () => {
  const status = computeBudgetStatusFromCount(0, "2026-12", {
    monthlyLimit: 500000,
    existingTrafficBuffer: 100000,
    warningRatio: 0.75,
    failSafeRatio: 0.9,
  });
  assert.equal(status.estimated, true);
  assert.equal(status.failSafeActive, false);

  const highUsageRedis = new InMemoryRedisMock({
    monthlyLimit: 500000,
    existingBuffer: 451000,
  });

  await assert.rejects(
    () =>
      enqueueApprovedComputerTask({
        summary: "Should be blocked by budget guard",
        target: "browser",
        riskTier: "low",
        sensitivity: "public",
        approvalScope: "autonomous_read",
        steps: [
          {
            index: 0,
            kind: "browser.extract_summary",
            targetUrl: "https://example.com",
          },
        ],
        approvalSecret: TEST_APPROVAL_SECRET,
        vaultSecret: TEST_VAULT_SECRET,
        dnsLookup: PUBLIC_DNS_LOOKUP,
        redis: highUsageRedis,
      }),
    (err: unknown) =>
      err instanceof BudgetGuardError &&
      err.status === 429 &&
      err.code === "BUDGET_GUARD_ACTIVE"
  );

  const stopStillWorks = await triggerEmergencyStop({
    reason: "USER_UI_STOP",
    redis: highUsageRedis,
  });
  assert.equal(stopStillWorks.ok, true);
});

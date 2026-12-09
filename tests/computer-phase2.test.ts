import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { handleAgentLease } from "@/app/api/agent/lease/route";
import { handleAgentPoll } from "@/app/api/agent/poll/route";
import { handleAgentReport } from "@/app/api/agent/report/route";
import { handleAgentStop } from "@/app/api/agent/stop/route";
import { handleComputerPropose } from "@/app/api/computer/propose/route";
import {
  buildComputerProposeRequestBody,
  submitComputerProposalApproval,
} from "@/lib/client/computer-proposal-client";
import { validateChatReplyPayload } from "@/lib/server/ai/validation";
import { computeAgentRequestSignature } from "@/lib/server/computer/agent-auth";
import {
  buildCanonicalApprovalPayload,
  issueProposalToken,
  requireDedicatedApprovalSecret,
  signApprovalPayload,
  verifyApprovalIntegrity,
} from "@/lib/server/computer/approval";
import {
  classifyProposalRisk,
  classifyStepRisk,
  isPrivateOrRestrictedIp,
  validateProposalPolicy,
  validateRuntimeBrowserDestination,
  validateTargetUrlWithDns,
} from "@/lib/server/computer/policy";
import {
  CLAIM_LUA_SCRIPT,
  CLAIM_WORST_CASE_OPS,
  ENQUEUE_LUA_SCRIPT,
  EnqueueRejectedError,
  FENCE_COOLDOWN_MS,
  HEAD_KEY,
  KILL_KEY,
  LEASE_RENEW_LUA_SCRIPT,
  MAX_CLAIM_SCAN_ITERATIONS,
  MAX_STOP_DRAIN_BATCH,
  QUEUE_KEY,
  REPORT_LUA_SCRIPT,
  RESET_LUA_SCRIPT,
  STOP_BATCH_WORST_CASE_OPS,
  STOP_GEN_KEY,
  STOP_KILL_ONLY_OPS,
  STOP_LUA_SCRIPT,
  enqueueApprovedComputerTask,
  getComputerSystemStatus,
  metaKey,
  payloadKey,
  pollAndClaimNextTask,
  proposalUsedKey,
  readTaskMeta,
  reconcileOutcomeUnknownTask,
  reconcileProposalEnqueue,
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
  UpstashComputerRedisClient,
  budgetUsageKey,
} from "@/lib/server/computer/redis";
import type { ComputerStep } from "@/lib/server/computer/types";

const TEST_ED25519 = crypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
process.env.ULTRON_APPROVAL_PRIVATE_KEY = TEST_ED25519.privateKey;

const AGENT_TOKEN = "agent-token-primary-32bytes-abcdef123456";
const PREV_TOKEN = "agent-token-previous-32bytes-654321fedcba";
const APPROVAL_SECRET =
  "a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff";
const VAULT_SECRET = "vault-secret-phase2-32bytes-abcdef123456";

class SharedUpstashRestStore {
  private strings = new Map<string, string>();
  private hashes = new Map<string, Map<string, string>>();
  private lists = new Map<string, string[]>();
  private nowFn: () => number;
  actualRedisCommands = 0;
  httpRequests = 0;
  failEnqueueStage: string | null = null;
  failRollback = false;
  failAfterCommitTimeout = false;
  failPipeline = false;
  failKillConfirm = false;
  failStopGenIncr = false;
  crashStopAfterFirstBatch = false;

  constructor(nowFn = () => Date.now()) {
    this.nowFn = nowFn;
  }

  seedHash(k: string, entries: Record<string, string>): void {
    this.hashes.set(k, new Map(Object.entries(entries)));
  }

  seedString(k: string, val: string): void {
    this.strings.set(k, val);
  }

  seedListPush(k: string, id: string): void {
    const q = this.lists.get(k) || [];
    q.unshift(id);
    this.lists.set(k, q);
  }

  getList(k: string): string[] {
    return [...(this.lists.get(k) || [])];
  }

  getHash(k: string): Map<string, string> | undefined {
    return this.hashes.get(k);
  }

  getStr(k: string): string | undefined {
    return this.strings.get(k);
  }

  makeFetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      this.httpRequests += 1;
      const url = String(input);
      const body = JSON.parse(String(init?.body || "[]"));
      if (url.endsWith("/pipeline")) {
        if (this.failPipeline) {
          throw new Error("Simulated pipeline failure");
        }
        const rows = (body as Array<Array<string | number>>).map((cmd) => ({
          result: this.execCommand(cmd),
        }));
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      const cmdArr = body as Array<string | number>;
      const result = this.execCommand(cmdArr);
      if (
        String(cmdArr[0]).toUpperCase() === "EVAL" &&
        String(cmdArr[1]) === ENQUEUE_LUA_SCRIPT &&
        this.failAfterCommitTimeout
      ) {
        this.failAfterCommitTimeout = false;
        throw new Error("Simulated network timeout after commit");
      }
      return new Response(JSON.stringify({ result }), { status: 200 });
    }) as typeof fetch;
  }

  private countActualNonBudgetOps(args: Array<string | number>): void {
    const cmd = String(args[0]).toUpperCase();
    if (cmd === "EVAL" && String(args[1]) === BUDGET_INCR_LUA_SCRIPT) {
      return;
    }
    this.actualRedisCommands += 1;
  }

  execCommand(args: Array<string | number>, internalCount = true): unknown {
    const cmd = String(args[0]).toUpperCase();
    if (internalCount) {
      this.countActualNonBudgetOps(args);
    }
    if (cmd === "GET") {
      return this.strings.get(String(args[1])) ?? null;
    }
    if (cmd === "MGET") {
      return args.slice(1).map((k) => this.strings.get(String(k)) ?? null);
    }
    if (cmd === "SET") {
      const k = String(args[1]);
      const v = String(args[2]);
      const nx = args.slice(3).some((f) => String(f).toUpperCase() === "NX");
      if (nx && (this.strings.has(k) || this.hashes.has(k))) {
        return null;
      }
      this.strings.set(k, v);
      return "OK";
    }
    if (cmd === "INCRBY") {
      const k = String(args[1]);
      const delta = Number(args[2]);
      const next = Number(this.strings.get(k) || "0") + delta;
      this.strings.set(k, String(next));
      return next;
    }
    if (cmd === "DEL") {
      let n = 0;
      for (const k of args.slice(1).map(String)) {
        if (this.strings.delete(k) || this.hashes.delete(k) || this.lists.delete(k)) {
          n += 1;
        }
      }
      return n;
    }
    if (cmd === "LLEN") {
      return (this.lists.get(String(args[1])) || []).length;
    }
    if (cmd === "HGETALL") {
      const h = this.hashes.get(String(args[1]));
      return h ? Object.fromEntries(h.entries()) : {};
    }
    if (cmd === "HSET") {
      const k = String(args[1]);
      const h = this.hashes.get(k) || new Map<string, string>();
      for (let i = 2; i + 1 < args.length; i += 2) {
        h.set(String(args[i]), String(args[i + 1]));
      }
      this.hashes.set(k, h);
      return 1;
    }
    if (cmd === "EXPIRE") {
      return 1;
    }
    if (cmd === "EVAL") {
      const script = String(args[1]);
      const keyCount = Number(args[2]);
      const keys = args.slice(3, 3 + keyCount).map(String);
      const argv = args.slice(3 + keyCount);
      return this.execEval(script, keys, argv);
    }
    throw new Error(`Unsupported command ${cmd}`);
  }

  private execEval(
    script: string,
    keys: string[],
    argv: Array<string | number>
  ): string {
    if (script === BUDGET_INCR_LUA_SCRIPT) {
      const [uKey] = keys;
      const charge = Number(argv[0]);
      const buf = Number(argv[1]);
      const normalCeiling = Number(argv[2]);
      const allowExceed = Number(argv[4]);
      const rejectCeiling = Number(argv[5] ?? normalCeiling);
      const emergencyStopCeiling = Number(argv[6] ?? normalCeiling);
      const cur = Number(this.strings.get(uKey) || "0");
      if (allowExceed === 0) {
        if (cur + charge + buf > normalCeiling) {
          const rejectCost = cur === 0 ? 4 : 3;
          if (cur + rejectCost + buf <= rejectCeiling) {
            const nextRej = cur + rejectCost;
            this.strings.set(uKey, String(nextRej));
            return JSON.stringify({
              ok: false,
              current: nextRej,
              projected: cur + charge,
              reserveExhausted: false,
            });
          }
          return JSON.stringify({
            ok: false,
            current: cur,
            projected: cur + charge,
            reserveExhausted: true,
          });
        }
      } else if (cur + charge + buf > emergencyStopCeiling) {
        return JSON.stringify({
          ok: false,
          current: cur,
          projected: cur + charge,
          emergencyExhausted: true,
        });
      }
      const next = cur + charge;
      this.strings.set(uKey, String(next));
      return JSON.stringify({ ok: true, current: next, projected: next });
    }

    if (script === ENQUEUE_LUA_SCRIPT) {
      const [pKey, mKey, qKey, hKey, kKey, propKey, stopGenKey] = keys;
      const taskId = String(argv[0]);
      const callerNowMs = Number(argv[10]);
      const propExpAt = Number(argv[12] || "0");
      const keyType = (k: string) => {
        if (this.strings.has(k)) return "string";
        if (this.hashes.has(k)) return "hash";
        if (this.lists.has(k)) return "list";
        return "none";
      };

      const pType = keyType(pKey);
      if (pType === "none") {
        this.actualRedisCommands += 1;
        return JSON.stringify({ ok: false, code: "PAYLOAD_MISSING" });
      }
      if (pType !== "string") {
        return JSON.stringify({ ok: false, code: "WRONG_KEY_TYPE" });
      }
      if (keyType(mKey) !== "none") {
        return JSON.stringify({ ok: false, code: "TASK_ID_COLLISION" });
      }
      const qType = keyType(qKey);
      if (qType !== "none" && qType !== "list") {
        return JSON.stringify({ ok: false, code: "WRONG_KEY_TYPE" });
      }
      for (const sk of [hKey, kKey, propKey, stopGenKey]) {
        const t = keyType(sk);
        if (t !== "none" && t !== "string") {
          return JSON.stringify({ ok: false, code: "WRONG_KEY_TYPE" });
        }
      }
      if (this.strings.get(kKey)) {
        this.actualRedisCommands += 8;
        return JSON.stringify({ ok: false, code: "KILL_SWITCH_ACTIVE" });
      }
      if (propExpAt > 0) {
        const commitNow = Math.max(callerNowMs, this.nowFn());
        if (commitNow > propExpAt) {
          this.actualRedisCommands += 9;
          return JSON.stringify({ ok: false, code: "PROPOSAL_TOKEN_EXPIRED" });
        }
      }
      const existingProp = this.strings.get(propKey);
      if (existingProp) {
        const idx = existingProp.indexOf("|");
        const pState = idx >= 0 ? existingProp.slice(0, idx) : existingProp;
        const prevTaskId = idx >= 0 ? existingProp.slice(idx + 1) : "";
        if (pState === "committed") {
          return JSON.stringify({
            ok: false,
            code: "PROPOSAL_TOKEN_REPLAYED",
            existingTaskId: prevTaskId,
          });
        }
        if (pState === "preparing" && prevTaskId) {
          const prevHash = this.hashes.get(metaKey(prevTaskId));
          const prevStatus = prevHash?.get("status");
          const prevCommitted = prevHash?.get("committed");
          if (prevCommitted === "1") {
            this.strings.set(propKey, `committed|${prevTaskId}`);
            return JSON.stringify({
              ok: false,
              code: "PROPOSAL_TOKEN_REPLAYED",
              existingTaskId: prevTaskId,
            });
          }
          if (
            (prevStatus === "preparing" || prevStatus === "aborted_enqueue") &&
            prevCommitted === "0"
          ) {
            prevHash?.set("status", "aborted_enqueue");
            prevHash?.set("committed", "0");
          } else if (!prevStatus && !prevCommitted) {
            // Genuinely absent metadata: safe to retry
          } else {
            return JSON.stringify({
              ok: false,
              code: "PROPOSAL_STATE_UNCERTAIN",
              existingTaskId: prevTaskId,
            });
          }
        } else {
          return JSON.stringify({
            ok: false,
            code: "PROPOSAL_STATE_UNCERTAIN",
            existingTaskId: prevTaskId,
          });
        }
      }

      const stopGen = this.strings.get(stopGenKey) || "0";

      if (this.failEnqueueStage === "stage1_proposal_prepare") {
        this.failEnqueueStage = null;
        return JSON.stringify({
          ok: false,
          code: "ENQUEUE_PARTIAL_FAILURE",
          stage: "stage1_proposal_prepare",
          rollbackComplete: true,
        });
      }
      this.strings.set(propKey, `preparing|${taskId}`);

      if (this.failEnqueueStage === "stage2_meta_prepare") {
        this.failEnqueueStage = null;
        const rbOk = !this.failRollback;
        if (rbOk) this.strings.delete(propKey);
        return JSON.stringify({
          ok: false,
          code: "ENQUEUE_PARTIAL_FAILURE",
          stage: "stage2_meta_prepare",
          rollbackComplete: rbOk,
        });
      }

      const h = new Map<string, string>([
        ["taskId", taskId],
        ["status", "preparing"],
        ["committed", "0"],
        ["stopGen", stopGen],
        ["riskTier", String(argv[1])],
        ["sensitivity", String(argv[2])],
        ["target", String(argv[3])],
        ["createdAt", String(argv[4])],
        ["expiresAt", String(argv[5])],
        ["attempts", "0"],
        ["maxAttempts", String(argv[6])],
        ["leaseId", ""],
        ["leaseExpiresAt", "0"],
        ["claimedBy", ""],
        ["currentStepIndex", "0"],
        ["totalSteps", String(argv[7])],
        ["approvalHash", String(argv[8])],
        ["approvalScope", String(argv[9])],
        ["approvedAt", String(argv[10])],
        ["abortCode", ""],
        ["updatedAt", String(argv[10])],
      ]);
      this.hashes.set(mKey, h);

      if (this.failEnqueueStage === "stage2_expire") {
        this.failEnqueueStage = null;
        const rbOk = !this.failRollback;
        h.set("status", "aborted_enqueue");
        h.set("committed", "0");
        if (rbOk) {
          this.hashes.delete(mKey);
          this.strings.delete(propKey);
        }
        return JSON.stringify({
          ok: false,
          code: "ENQUEUE_PARTIAL_FAILURE",
          stage: "stage2_expire",
          rollbackComplete: rbOk,
        });
      }

      if (this.failEnqueueStage === "stage3_lpush") {
        this.failEnqueueStage = null;
        const rbOk = !this.failRollback;
        h.set("status", "aborted_enqueue");
        h.set("committed", "0");
        if (rbOk) {
          this.hashes.delete(mKey);
          this.strings.delete(propKey);
        }
        return JSON.stringify({
          ok: false,
          code: "ENQUEUE_PARTIAL_FAILURE",
          stage: "stage3_lpush",
          rollbackComplete: rbOk,
        });
      }

      const q = this.lists.get(qKey) || [];
      q.unshift(taskId);
      this.lists.set(qKey, q);

      if (this.failEnqueueStage === "stage3_head") {
        this.failEnqueueStage = null;
        const rbOk = !this.failRollback;
        if (rbOk) {
          const curQ = this.lists.get(qKey) || [];
          this.lists.set(qKey, curQ.filter((id) => id !== taskId));
          this.hashes.delete(mKey);
          this.strings.delete(propKey);
        }
        return JSON.stringify({
          ok: false,
          code: "ENQUEUE_PARTIAL_FAILURE",
          stage: "stage3_head",
          rollbackComplete: rbOk,
        });
      }
      this.strings.set(hKey, "1");

      if (this.failEnqueueStage === "stage4_meta_commit") {
        this.failEnqueueStage = null;
        const rbOk = !this.failRollback;
        if (rbOk) {
          const curQ = this.lists.get(qKey) || [];
          this.lists.set(qKey, curQ.filter((id) => id !== taskId));
          this.hashes.delete(mKey);
          this.strings.delete(propKey);
        }
        return JSON.stringify({
          ok: false,
          code: "ENQUEUE_PARTIAL_FAILURE",
          stage: "stage4_meta_commit",
          rollbackComplete: rbOk,
        });
      }
      h.set("status", "queued");
      h.set("committed", "1");

      if (this.failEnqueueStage === "stage4_proposal_commit") {
        this.failEnqueueStage = null;
        const rbOk = !this.failRollback;
        if (rbOk) {
          const curQ = this.lists.get(qKey) || [];
          this.lists.set(qKey, curQ.filter((id) => id !== taskId));
          this.hashes.delete(mKey);
          this.strings.delete(propKey);
        }
        return JSON.stringify({
          ok: false,
          code: "ENQUEUE_PARTIAL_FAILURE",
          stage: "stage4_proposal_commit",
          rollbackComplete: rbOk,
          existingTaskId: taskId,
        });
      }

      this.strings.set(propKey, `committed|${taskId}`);
      this.actualRedisCommands += 18;
      return JSON.stringify({ ok: true, code: "QUEUED", taskId });
    }

    if (script === CLAIM_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      const nowMs = Number(argv[0]);
      const leaseId = String(argv[1]);
      const leaseTtlMs = Number(argv[2]);
      const agentId = String(argv[4]);
      const fenceMs = Number(argv[5]);
      const prefix = String(argv[8] || "ultron:cu");
      const maxScanIterations = Math.max(1, Number(argv[9] || "5"));
      let ops = 1;
      ops += 1;
      if (this.strings.get(kKey)) {
        const qLen = (this.lists.get(qKey) || []).length;
        ops += 2;
        this.strings.set(hKey, qLen > 0 ? "1" : "0");
        this.actualRedisCommands += ops - 1;
        return JSON.stringify({ status: "KILL_ACTIVE", ops });
      }
      ops += 2;
      const curGen = Number(this.strings.get(`${prefix}:stop_gen`) || "0");
      const activeId = this.strings.get(aKey);
      if (activeId) {
        const am = this.hashes.get(metaKey(activeId));
        ops += 2;
        const as = am?.get("status");
        const ale = Number(am?.get("leaseExpiresAt") || "0");
        if ((as === "leased" || as === "running") && nowMs < ale + fenceMs) {
          this.actualRedisCommands += ops - 1;
          return JSON.stringify({
            status: "ACTIVE_BUSY",
            activeTaskId: activeId,
            ops,
          });
        }
        if (as === "leased" || as === "running") {
          ops += 9;
          am?.set("status", "outcome_unknown");
          am?.set("abortCode", "LEASE_EXPIRED_OUTCOME_UNKNOWN");
          am?.set("leaseId", "");
          this.strings.delete(aKey);
          this.actualRedisCommands += ops - 1;
          return JSON.stringify({
            status: "OUTCOME_UNKNOWN",
            taskId: activeId,
            ops,
          });
        }
        ops += 1;
        this.strings.delete(aKey);
      }
      const q = this.lists.get(qKey) || [];
      for (let iter = 0; iter < maxScanIterations; iter++) {
        ops += 3;
        const nextId = q.pop();
        this.lists.set(qKey, q);
        this.strings.set(hKey, q.length > 0 ? "1" : "0");
        if (!nextId) {
          this.actualRedisCommands += ops - 1;
          return JSON.stringify({ status: "EMPTY", ops });
        }
        const mh = this.hashes.get(metaKey(nextId));
        const pStr = this.strings.get(payloadKey(nextId));
        ops += mh ? 2 : 1;
        if (!mh || !pStr) {
          ops += 1;
          this.hashes.delete(metaKey(nextId));
          this.strings.delete(payloadKey(nextId));
          continue;
        }
        ops += 4;
        const tStatus = mh.get("status");
        const tCommitted = mh.get("committed");
        const tGen = Number(mh.get("stopGen") || "0");
        const expAt = Number(mh.get("expiresAt") || "0");
        if (tStatus !== "queued" || tCommitted !== "1") {
          if (tStatus === "preparing" || tStatus === "aborted_enqueue") {
            ops += 1;
            this.hashes.delete(metaKey(nextId));
            this.strings.delete(payloadKey(nextId));
          }
          continue;
        }
        if (tGen < curGen) {
          ops += 3;
          mh.set("status", "aborted");
          mh.set("abortCode", "STOP_GENERATION_ABORTED");
          continue;
        }
        if (nowMs > expAt) {
          ops += 3;
          mh.set("status", "expired");
          mh.set("abortCode", "TASK_EXPIRED");
          continue;
        }
        ops += 5;
        const leaseExp = nowMs + leaseTtlMs;
        mh.set("status", "leased");
        mh.set("leaseId", leaseId);
        mh.set("leaseExpiresAt", String(leaseExp));
        mh.set("claimedBy", agentId);
        mh.set("attempts", String(Number(mh.get("attempts") || "0") + 1));
        this.strings.set(aKey, nextId);
        this.actualRedisCommands += ops - 1;
        return JSON.stringify({
          status: "CLAIMED",
          taskId: nextId,
          leaseId,
          leaseExpiresAt: leaseExp,
          ops,
        });
      }
      this.actualRedisCommands += ops - 1;
      return JSON.stringify({
        status: "SCAN_BATCH_LIMIT",
        hasMore: true,
        ops,
      });
    }

    if (script === LEASE_RENEW_LUA_SCRIPT) {
      const [mKey, pKey, aKey, kKey] = keys;
      this.actualRedisCommands += 10;
      const nowMs = Number(argv[0]);
      const leaseId = String(argv[1]);
      const leaseTtlMs = Number(argv[2]);
      const stepIndex = String(argv[4]);
      const taskId = String(argv[6]);
      if (this.strings.get(kKey)) {
        return JSON.stringify({ ok: false, code: "KILL_SWITCH_ACTIVE" });
      }
      const mh = this.hashes.get(mKey);
      if (!mh || !this.strings.get(pKey)) {
        return JSON.stringify({ ok: false, code: "TASK_MISSING" });
      }
      if (mh.get("leaseId") !== leaseId) {
        return JSON.stringify({ ok: false, code: "LEASE_CONFLICT" });
      }
      const nextExp = nowMs + leaseTtlMs;
      mh.set("status", "running");
      mh.set("leaseExpiresAt", String(nextExp));
      mh.set("currentStepIndex", stepIndex);
      this.strings.set(aKey, taskId);
      return JSON.stringify({ ok: true, leaseExpiresAt: nextExp });
    }

    if (script === REPORT_LUA_SCRIPT) {
      const [mKey, , aKey] = keys;
      this.actualRedisCommands += 9;
      const leaseId = String(argv[1]);
      const nextStatus = String(argv[2]);
      const stepIndex = String(argv[3]);
      const abortCode = String(argv[4]);
      const mh = this.hashes.get(mKey);
      if (!mh) {
        return JSON.stringify({ ok: false, code: "TASK_MISSING" });
      }
      if (mh.get("leaseId") !== leaseId) {
        return JSON.stringify({ ok: false, code: "LEASE_CONFLICT" });
      }
      mh.set("status", nextStatus);
      mh.set("currentStepIndex", stepIndex);
      mh.set("abortCode", abortCode);
      if (["completed", "failed", "aborted", "outcome_unknown", "needs_approval"].includes(nextStatus)) {
        mh.set("leaseId", "");
        mh.set("leaseExpiresAt", "0");
        this.strings.delete(aKey);
      }
      return JSON.stringify({ ok: true, status: nextStatus, terminal: true });
    }

    if (script === STOP_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      const prefix = String(argv[4] || "ultron:cu");
      const maxDrainBatch = Number(argv[5] ?? 5);
      const bumpStopGen = String(argv[6] ?? "1");
      let ops = 1;
      ops += 1;
      if (this.failKillConfirm) {
        this.actualRedisCommands += ops - 1;
        return JSON.stringify({
          ok: false,
          killConfirmed: false,
          abortedQueued: 0,
          ops,
        });
      }
      this.strings.set(kKey, `${argv[1]}:${argv[0]}`);
      if (bumpStopGen === "1") {
        ops += 1;
        if (this.failStopGenIncr) {
          ops += 1;
          this.strings.set(kKey, `STOP_GEN_FAILED:${argv[1]}:${argv[0]}`);
          this.actualRedisCommands += ops - 1;
          return JSON.stringify({
            ok: false,
            killConfirmed: false,
            stopGenFailed: true,
            abortedQueued: 0,
            ops,
          });
        }
        const genKey = `${prefix}:stop_gen`;
        this.strings.set(genKey, String(Number(this.strings.get(genKey) || "0") + 1));
      }
      ops += 1;
      const activeId = this.strings.get(aKey);
      if (activeId) {
        ops += 6;
        const mh = this.hashes.get(metaKey(activeId));
        mh?.set("status", "aborted");
        mh?.set("abortCode", String(argv[1]));
        mh?.set("leaseId", "");
        this.strings.delete(aKey);
      }
      if (maxDrainBatch <= 0) {
        this.actualRedisCommands += ops - 1;
        return JSON.stringify({
          ok: true,
          killConfirmed: true,
          abortedQueued: 0,
          killOnlyFallback: true,
          ops,
        });
      }
      const q = this.lists.get(qKey) || [];
      let abortedQueued = 0;
      for (let i = 0; i < maxDrainBatch; i++) {
        ops += 1;
        const id = q.pop();
        if (!id) break;
        ops += 5;
        abortedQueued += 1;
        this.hashes.get(metaKey(id))?.set("status", "aborted");
      }
      ops += 2;
      this.lists.set(qKey, q);
      this.strings.set(hKey, q.length > 0 ? "1" : "0");
      this.actualRedisCommands += ops - 1;
      if (this.crashStopAfterFirstBatch) {
        this.crashStopAfterFirstBatch = false;
        throw new Error("Simulated crash after Stop Batch 1");
      }
      return JSON.stringify({
        ok: true,
        killConfirmed: true,
        abortedQueued,
        hasMoreQueued: q.length > 0,
        ops,
      });
    }

    if (script === RESET_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      const q = this.lists.get(qKey) || [];
      if (q.length > 0) {
        this.strings.set(hKey, "1");
        return JSON.stringify({
          ok: false,
          code: "QUEUE_NOT_EMPTY",
          remainingQueued: q.length,
        });
      }
      const kv = this.strings.get(kKey);
      if (kv && kv.startsWith("STOP_GEN_FAILED:")) {
        return JSON.stringify({
          ok: false,
          code: "INCOMPLETE_STOP_GENERATION",
        });
      }
      if (this.strings.has(aKey)) {
        this.strings.delete(aKey);
      }
      this.strings.delete(kKey);
      this.strings.set(hKey, "0");
      return JSON.stringify({ ok: true });
    }

    throw new Error("Unexpected script");
  }
}

function buildSignedAgentRequest(params: {
  url: string;
  bodyObj: Record<string, unknown>;
  token: string;
  nowMs: number;
  nonce?: string;
  overrideSig?: string;
  overrideBodyRaw?: string;
}): Request {
  const rawBody = JSON.stringify(params.bodyObj);
  const nonce = params.nonce || crypto.randomBytes(16).toString("hex");
  const pathname = new URL(params.url).pathname;
  const sig =
    params.overrideSig ??
    computeAgentRequestSignature({
      token: params.token,
      timestamp: String(params.nowMs),
      nonce,
      method: "POST",
      pathname,
      rawBody,
    });

  return new Request(params.url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.token}`,
      "Content-Type": "application/json",
      "x-ultron-timestamp": String(params.nowMs),
      "x-ultron-nonce": nonce,
      "x-ultron-signature": sig,
    },
    body: params.overrideBodyRaw ?? rawBody,
  });
}

test("agent route handlers enforce body-bound HMAC, nonce replay protection, and token rotation", async () => {
  const store = new SharedUpstashRestStore();
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "upstash-token",
    fetchImpl: store.makeFetch(),
  });
  const now = 1_765_000_000_000;
  const authOverride = {
    agentToken: AGENT_TOKEN,
    agentTokenPrevious: PREV_TOKEN,
    nowMs: now,
  };

  const missingSigReq = new Request("https://ultron.example/api/agent/poll", {
    method: "POST",
    headers: { Authorization: `Bearer ${AGENT_TOKEN}` },
    body: JSON.stringify({ agentId: "pc-1" }),
  });
  const missingSigRes = await handleAgentPoll(missingSigReq, {
    redis,
    authOverride,
  });
  assert.equal(missingSigRes.status, 401);

  const tamperedBodyReq = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/poll",
    bodyObj: { agentId: "pc-1" },
    overrideBodyRaw: JSON.stringify({ agentId: "pc-evil" }),
    token: AGENT_TOKEN,
    nowMs: now,
  });
  const tamperedRes = await handleAgentPoll(tamperedBodyReq, {
    redis,
    authOverride,
  });
  assert.equal(tamperedRes.status, 401);
  assert.equal((await tamperedRes.json()).code, "INVALID_AGENT_SIGNATURE");

  const validNonce = crypto.randomBytes(16).toString("hex");
  const rotatedReq = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/poll",
    bodyObj: { agentId: "pc-1", sweepQueue: false },
    token: PREV_TOKEN,
    nowMs: now,
    nonce: validNonce,
  });
  const firstPoll = await handleAgentPoll(rotatedReq, {
    redis,
    authOverride,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    nowMs: now,
  });
  assert.equal(firstPoll.status, 200);

  const replayReq = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/poll",
    bodyObj: { agentId: "pc-1", sweepQueue: false },
    token: PREV_TOKEN,
    nowMs: now,
    nonce: validNonce,
  });
  const replayPoll = await handleAgentPoll(replayReq, {
    redis,
    authOverride,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    nowMs: now,
  });
  assert.equal(replayPoll.status, 409);
  assert.equal((await replayPoll.json()).code, "REPLAY_DETECTED");

  const badLeaseSig = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/lease",
    bodyObj: { taskId: "cu-1", leaseId: "l-1", currentStepIndex: 0 },
    token: AGENT_TOKEN,
    nowMs: now,
    overrideSig: "deadbeef".repeat(8),
  });
  assert.equal(
    (await handleAgentLease(badLeaseSig, { redis, authOverride })).status,
    401
  );

  const badReportSig = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/report",
    bodyObj: {
      taskId: "cu-1",
      leaseId: "l-1",
      nextStatus: "completed",
      currentStepIndex: 1,
    },
    token: AGENT_TOKEN,
    nowMs: now,
    overrideSig: "deadbeef".repeat(8),
  });
  assert.equal(
    (await handleAgentReport(badReportSig, { redis, authOverride })).status,
    401
  );

  const validStopReq = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/stop",
    bodyObj: { reason: "LOCAL_HOTKEY_STOP" },
    token: AGENT_TOKEN,
    nowMs: now,
  });
  const stopRes = await handleAgentStop(validStopReq, {
    redis,
    authOverride,
    nowMs: now,
  });
  assert.equal(stopRes.status, 200);
  assert.equal((await stopRes.json()).ok, true);
});

test("cross-instance shared Redis budget accounting charges counter ops and fails closed before cap", async () => {
  const store = new SharedUpstashRestStore();
  const budgetCfg = {
    monthlyLimit: 500000,
    existingTrafficBuffer: 499960,
    warningRatio: 0.75,
    failSafeRatio: 0.9,
  };

  const instanceA = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
    budgetOverride: {
      monthlyLimit: 1000,
      existingTrafficBuffer: 950,
      warningRatio: 0.75,
      failSafeRatio: 0.9,
    },
  });
  assert.ok(budgetCfg);

  await assert.rejects(
    () => instanceA.chargeAndAssertBudget(5),
    (err: unknown) =>
      err instanceof BudgetGuardError && err.code === "BUDGET_GUARD_ACTIVE"
  );

  const sharedA = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
    budgetOverride: {
      monthlyLimit: 1000,
      existingTrafficBuffer: 860,
      warningRatio: 0.75,
      failSafeRatio: 0.9,
    },
  });
  const sharedB = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
    budgetOverride: {
      monthlyLimit: 1000,
      existingTrafficBuffer: 860,
      warningRatio: 0.75,
      failSafeRatio: 0.9,
    },
  });

  const s1 = await sharedA.chargeAndAssertBudget(10);
  assert.equal(s1.estimatedComputerCommands, 10 + BUDGET_ACCOUNTING_SELF_COST);

  const s2 = await sharedB.chargeAndAssertBudget(10);
  assert.equal(
    s2.estimatedComputerCommands,
    2 * (10 + BUDGET_ACCOUNTING_SELF_COST)
  );

  await assert.rejects(
    () => sharedA.chargeAndAssertBudget(10),
    (err: unknown) => err instanceof BudgetGuardError
  );

  assert.equal(
    Number(store.execCommand(["GET", budgetUsageKey()])),
    2 * (10 + BUDGET_ACCOUNTING_SELF_COST) + 3
  );

  const brokenRedis: ComputerRedisClient = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: (async () => {
      throw new Error("network down");
    }) as typeof fetch,
  });

  await assert.rejects(
    () => brokenRedis.chargeAndAssertBudget(5),
    (err: unknown) => err instanceof ComputerQueueUnavailableError
  );
});

test("DNS rebinding, IPv4/IPv6 restricted ranges, and subresource origin validation block private targets", async () => {
  assert.equal(isPrivateOrRestrictedIp("169.254.169.254"), true);
  assert.equal(isPrivateOrRestrictedIp("100.64.0.1"), true);
  assert.equal(isPrivateOrRestrictedIp("127.0.0.1"), true);
  assert.equal(isPrivateOrRestrictedIp("::1"), true);
  assert.equal(isPrivateOrRestrictedIp("fe80::1"), true);
  assert.equal(isPrivateOrRestrictedIp("fc00::1"), true);
  assert.equal(isPrivateOrRestrictedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrRestrictedIp("::ffff:169.254.169.254"), true);
  assert.equal(isPrivateOrRestrictedIp("93.184.216.34"), false);

  const reboundCheck = await validateTargetUrlWithDns(
    "https://rebind.attacker.example/steal",
    async () => [{ address: "169.254.169.254", family: 4 }]
  );
  assert.equal(reboundCheck.valid, false);
  assert.equal(reboundCheck.reason, "DNS_REBINDING_PRIVATE_IP_BLOCKED");

  const ipv6Rebound = await validateTargetUrlWithDns(
    "https://v6.attacker.example/",
    async () => [{ address: "::ffff:10.0.0.1", family: 6 }]
  );
  assert.equal(ipv6Rebound.valid, false);
  assert.equal(ipv6Rebound.reason, "DNS_REBINDING_PRIVATE_IP_BLOCKED");

  const subresourcePrivate = await validateRuntimeBrowserDestination({
    approvedOrigins: ["https://example.com"],
    destinationUrl: "https://internal-metadata.example/latest",
    isTopLevelNavigation: false,
    sensitivity: "public",
    lookupFn: async () => [{ address: "10.0.0.5", family: 4 }],
  });
  assert.equal(subresourcePrivate.allowed, false);
  assert.equal(subresourcePrivate.reason, "DNS_REBINDING_PRIVATE_IP_BLOCKED");

  const popupOriginTransfer = await validateRuntimeBrowserDestination({
    approvedOrigins: ["https://example.com"],
    destinationUrl: "https://other-site.example/popup",
    isTopLevelNavigation: true,
    sensitivity: "authenticated",
    readOnlyAuthOrigins: ["https://example.com"],
    lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  assert.equal(popupOriginTransfer.allowed, false);
  assert.equal(popupOriginTransfer.reason, "ORIGIN_MISMATCH_TRANSFER_BLOCKED");
});

test("32-byte approval secret requirement rejects weak keys and accepts cryptographic keys", () => {
  assert.throws(
    () => requireDedicatedApprovalSecret("short-16-bytes-ok"),
    /at least 32 bytes/
  );
  assert.throws(
    () => requireDedicatedApprovalSecret("a".repeat(64)),
    /at least 32 bytes/
  );
  assert.equal(requireDedicatedApprovalSecret(APPROVAL_SECRET), APPROVAL_SECRET);
  const b64 = crypto.randomBytes(32).toString("base64");
  assert.equal(requireDedicatedApprovalSecret(b64), b64);
});

test("outcome_unknown reconciliation and encrypted system status read work cleanly", async () => {
  let now = 1_765_000_000_000;
  const store = new SharedUpstashRestStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  const { taskId } = await enqueueApprovedComputerTask({
    summary: "Open LibreOffice",
    target: "desktop",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [{ index: 0, kind: "desktop.launch_app", appId: "libreoffice" }],
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis,
  });

  const claimed = await pollAndClaimNextTask({
    agentId: "agent-1",
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis,
  });
  assert.ok(claimed.task);

  now += 45_000 + FENCE_COOLDOWN_MS + 1000;
  const check = await pollAndClaimNextTask({
    agentId: "agent-2",
    sweepQueue: true,
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis,
  });
  assert.equal(check.outcomeUnknownTaskId, taskId);

  const rec = await reconcileOutcomeUnknownTask({
    taskId,
    resolution: "failed",
    nowMs: now,
    redis,
  });
  assert.equal(rec.ok, true);
  assert.equal((await readTaskMeta(taskId, redis))?.status, "failed");

  const statusSnap = await getComputerSystemStatus({
    taskId,
    vaultSecret: VAULT_SECRET,
    redis,
  });
  assert.equal(statusSnap.taskMeta?.taskId, taskId);
  assert.equal(statusSnap.budget.estimated, true);
});

test("chat payload validator accepts safe computerProposal and drops unsafe proposals", () => {
  const valid = validateChatReplyPayload({
    reply: "Ready to open example.com, Sir.",
    spokenReply: "Ready to open example.com, Sir.",
    memoriesToSave: [],
    computerProposal: {
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open example.com",
      steps: [
        {
          index: 0,
          kind: "browser.navigate",
          targetUrl: "https://example.com",
          postcondition: { type: "urlMatches", value: "example.com" },
        } as ComputerStep,
      ],
    },
  });
  assert.equal(valid.computerProposal?.target, "browser");
  assert.equal(valid.computerProposal?.steps.length, 1);

  const unsafe = validateChatReplyPayload({
    reply: "I cannot open a terminal.",
    spokenReply: "Cannot open terminal.",
    memoriesToSave: [],
    computerProposal: {
      target: "desktop",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open terminal",
      steps: [{ index: 0, kind: "desktop.launch_app", appId: "gnome-terminal" }],
    },
  });
  assert.equal(unsafe.computerProposal, null);
});

test("Priority 1: /api/computer/propose requires signed proposal token, deliberate confirmation, rejects client scope/tamper/expiry/replay, and verifyApprovalIntegrity handles malformed hashes safely", async () => {
  const now = 1_765_000_000_000;
  const store = new SharedUpstashRestStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  const payload = buildCanonicalApprovalPayload({
    taskId: "cu-bad-hex",
    riskTier: "low",
    sensitivity: "public",
    target: "browser",
    expiresAt: now + 60_000,
    steps: [{ index: 0, kind: "browser.extract_summary", targetUrl: "https://example.com" }],
  });
  const signed = signApprovalPayload({
    payload,
    approvalPrivateKey: TEST_ED25519.privateKey,
  });
  const malformedRes = verifyApprovalIntegrity({
    meta: {
      taskId: "cu-bad-hex",
      riskTier: "low",
      sensitivity: "public",
      target: "browser",
      expiresAt: now + 60_000,
      approvalHash: "zzzz".repeat(16),
    },
    steps: payload.steps,
    approvalSignature: signed.approvalSignature,
    approvalPublicKey: TEST_ED25519.publicKey,
    nowMs: now,
  });
  assert.equal(malformedRes.valid, false);
  assert.equal(malformedRes.reason, "APPROVAL_HASH_MISMATCH");

  const safeStep: ComputerStep = {
    index: 0,
    kind: "browser.navigate",
    targetUrl: "https://example.com/docs",
  };
  const issuedMedium = issueProposalToken({
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    summary: "Open docs",
    steps: [safeStep],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });

  const makeProposeReq = (bodyObj: Record<string, unknown>) =>
    new Request("https://ultron.example/api/computer/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(bodyObj),
    });

  const deps = {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nowMs: now,
  };

  const authOnlyMissingToken = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open docs",
      steps: [safeStep],
      confirmed: true,
    }),
    deps
  );
  assert.equal(authOnlyMissingToken.status, 403);
  assert.equal((await authOnlyMissingToken.json()).code, "MISSING_PROPOSAL_TOKEN");

  const clientChosenScope = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      approvalScope: "autonomous_read",
      summary: "Open docs",
      steps: [safeStep],
      confirmed: true,
      proposalToken: issuedMedium.proposalToken,
    }),
    deps
  );
  assert.equal(clientChosenScope.status, 403);
  assert.equal((await clientChosenScope.json()).code, "CLIENT_APPROVAL_SCOPE_FORBIDDEN");

  const unconfirmed = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open docs",
      steps: [safeStep],
      proposalToken: issuedMedium.proposalToken,
    }),
    deps
  );
  assert.equal(unconfirmed.status, 403);
  assert.equal((await unconfirmed.json()).code, "CONFIRMATION_REQUIRED");

  const tamperedSteps = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open docs",
      steps: [{ index: 0, kind: "browser.navigate", targetUrl: "https://evil.example" }],
      confirmed: true,
      proposalToken: issuedMedium.proposalToken,
    }),
    deps
  );
  assert.equal(tamperedSteps.status, 403);
  assert.equal((await tamperedSteps.json()).code, "PROPOSAL_PAYLOAD_MISMATCH");

  const expiredRes = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open docs",
      steps: [safeStep],
      confirmed: true,
      proposalToken: issuedMedium.proposalToken,
    }),
    { ...deps, nowMs: now + 200_000 }
  );
  assert.equal(expiredRes.status, 403);
  assert.equal((await expiredRes.json()).code, "PROPOSAL_TOKEN_EXPIRED");

  const okRes = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open docs",
      steps: [safeStep],
      confirmed: true,
      proposalToken: issuedMedium.proposalToken,
    }),
    deps
  );
  assert.equal(okRes.status, 200);
  const okJson = (await okRes.json()) as { meta: { approvalScope: string } };
  assert.equal(okJson.meta.approvalScope, "standard");

  const replayRes = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Open docs",
      steps: [safeStep],
      confirmed: true,
      proposalToken: issuedMedium.proposalToken,
    }),
    deps
  );
  assert.equal(replayRes.status, 409);
  assert.equal((await replayRes.json()).code, "PROPOSAL_TOKEN_REPLAYED");

  const highStep: ComputerStep = {
    index: 0,
    kind: "browser.click",
    selector: "button.save",
    text: "Save",
  };
  const issuedHigh = issueProposalToken({
    target: "browser",
    riskTier: "high",
    sensitivity: "public",
    summary: "Save settings",
    steps: [highStep],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });

  const missingHighConfirm = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "high",
      sensitivity: "public",
      summary: "Save settings",
      steps: [highStep],
      confirmed: true,
      proposalToken: issuedHigh.proposalToken,
    }),
    deps
  );
  assert.equal(missingHighConfirm.status, 403);
  assert.equal((await missingHighConfirm.json()).code, "HIGH_RISK_CONFIRMATION_REQUIRED");

  const okHigh = await handleComputerPropose(
    makeProposeReq({
      target: "browser",
      riskTier: "high",
      sensitivity: "public",
      summary: "Save settings",
      steps: [highStep],
      confirmed: true,
      confirmHighRisk: true,
      proposalToken: issuedHigh.proposalToken,
    }),
    deps
  );
  assert.equal(okHigh.status, 200);
  assert.equal(((await okHigh.json()) as { meta: { approvalScope: string } }).meta.approvalScope, "explicit_high");
});

test("Priority 2: conservative risk classification for clicks, CSS selectors, icon buttons, Enter/Tab press, and anti-downgrade", () => {
  for (const label of ["Save", "Purchase", "Order", "Book", "Continue"]) {
    assert.equal(
      classifyStepRisk({
        index: 0,
        kind: "browser.click",
        selector: `button`,
        text: label,
      }),
      "high",
      `Expected ${label} click to be high risk`
    );
  }

  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.click",
      selector: "button > svg.lucide-check",
      text: "",
    }),
    "high"
  );
  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.click",
      selector: "button.icon-only",
      text: "✓",
    }),
    "high"
  );
  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.click",
      selector: "div.card > button:nth-child(2)",
    }),
    "high"
  );
  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.click",
      selector: "#action-42",
    }),
    "high"
  );

  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.press",
      keyCombo: "Enter",
    }),
    "high"
  );
  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.press",
      keyCombo: "Tab",
    }),
    "high"
  );
  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.press",
    }),
    "high"
  );
  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.press",
      keyCombo: "Escape",
    }),
    "medium"
  );
  assert.equal(
    classifyStepRisk({
      index: 0,
      kind: "browser.click",
      selector: "a[href='/docs']",
      text: "View documentation",
    }),
    "medium"
  );

  const downgradedChat = validateChatReplyPayload({
    reply: "Submitting form.",
    spokenReply: "Submitting.",
    memoriesToSave: [],
    computerProposal: {
      target: "browser",
      riskTier: "low",
      sensitivity: "public",
      summary: "Press Enter",
      steps: [{ index: 0, kind: "browser.press", keyCombo: "Enter" }],
    },
  });
  assert.equal(downgradedChat.computerProposal?.riskTier, "high");

  const understated = validateProposalPolicy({
    target: "browser",
    riskTier: "low",
    sensitivity: "public",
    approvalScope: "autonomous_read",
    steps: [{ index: 0, kind: "browser.click", text: "Continue" }],
  });
  assert.equal(understated.valid, false);
  assert.equal(understated.reason, "RISK_TIER_UNDERSTATED");
  assert.equal(
    classifyProposalRisk([{ index: 0, kind: "browser.click", text: "Order" }]),
    "high"
  );
});

test("Priority 3: Redis budget accounting covers queue loops, status, reconcile, ecoStandby cooldown, and emergency-stop exemption", async () => {
  const now = 1_765_000_000_000;
  const store = new SharedUpstashRestStore(() => now);
  const meteredRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  const t1 = await enqueueApprovedComputerTask({
    summary: "Task 1",
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [{ index: 0, kind: "browser.navigate", targetUrl: "https://example.com" }],
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    redis: meteredRedis,
  });
  await enqueueApprovedComputerTask({
    summary: "Task 2",
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [{ index: 0, kind: "browser.navigate", targetUrl: "https://example.com" }],
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    redis: meteredRedis,
  });

  const claimed = await pollAndClaimNextTask({
    agentId: "agent-a",
    sweepQueue: true,
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis: meteredRedis,
  });
  assert.ok(claimed.task);

  await renewTaskLease({
    taskId: t1.taskId,
    leaseId: claimed.task!.meta.leaseId,
    currentStepIndex: 0,
    nowMs: now + 5000,
    redis: meteredRedis,
  });

  await reportTaskProgress({
    taskId: t1.taskId,
    leaseId: claimed.task!.meta.leaseId,
    nextStatus: "completed",
    currentStepIndex: 1,
    outcomes: [{ stepIndex: 0, kind: "browser.navigate", verified: true, reason: "ok" }],
    nowMs: now + 6000,
    vaultSecret: VAULT_SECRET,
    redis: meteredRedis,
  });

  await getComputerSystemStatus({
    taskId: t1.taskId,
    nowMs: now + 6500,
    vaultSecret: VAULT_SECRET,
    redis: meteredRedis,
  });

  await triggerEmergencyStop({
    reason: "DRAIN_LOOP_TEST",
    nowMs: now + 7000,
    redis: meteredRedis,
  });

  const recordedBudget = await meteredRedis.getSharedBudgetStatus();
  assert.ok(
    recordedBudget.estimatedComputerCommands >= store.actualRedisCommands,
    `Recorded ${recordedBudget.estimatedComputerCommands} must be >= actual non-budget ops ${store.actualRedisCommands}`
  );

  const exhaustStore = new SharedUpstashRestStore(() => now);
  const tightRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: exhaustStore.makeFetch(),
    budgetOverride: {
      monthlyLimit: 1000,
      existingTrafficBuffer: 895,
      warningRatio: 0.75,
      failSafeRatio: 0.9,
    },
  });
  const authOverride = {
    agentToken: AGENT_TOKEN,
    agentTokenPrevious: PREV_TOKEN,
    nowMs: now,
  };

  const blockedPoll1 = await handleAgentPoll(
    buildSignedAgentRequest({
      url: "https://ultron.example/api/agent/poll",
      bodyObj: { agentId: "pc-1", sweepQueue: false },
      token: AGENT_TOKEN,
      nowMs: now,
    }),
    { redis: tightRedis, authOverride, nowMs: now }
  );
  assert.equal(blockedPoll1.status, 429);
  const b1Json = (await blockedPoll1.json()) as {
    ecoStandby: boolean;
    code: string;
  };
  assert.equal(b1Json.ecoStandby, true);
  assert.equal(b1Json.code, "BUDGET_GUARD_ACTIVE");

  const httpAfterFirstBlock = exhaustStore.httpRequests;

  for (let i = 0; i < 4; i++) {
    const cooledPoll = await handleAgentPoll(
      buildSignedAgentRequest({
        url: "https://ultron.example/api/agent/poll",
        bodyObj: { agentId: "pc-1", sweepQueue: false },
        token: AGENT_TOKEN,
        nowMs: now + 1000 * (i + 1),
      }),
      {
        redis: tightRedis,
        authOverride: { ...authOverride, nowMs: now + 1000 * (i + 1) },
        nowMs: now + 1000 * (i + 1),
      }
    );
    assert.equal(cooledPoll.status, 429);
  }
  assert.equal(
    exhaustStore.httpRequests,
    httpAfterFirstBlock,
    "Subsequent polls within cooldown must spend 0 Redis requests"
  );

  const blockedLease = await handleAgentLease(
    buildSignedAgentRequest({
      url: "https://ultron.example/api/agent/lease",
      bodyObj: { taskId: "cu-1", leaseId: "l-1", currentStepIndex: 0 },
      token: AGENT_TOKEN,
      nowMs: now,
    }),
    { redis: tightRedis, authOverride, nowMs: now }
  );
  assert.equal(blockedLease.status, 429);

  const stopWhileExhausted = await handleAgentStop(
    buildSignedAgentRequest({
      url: "https://ultron.example/api/agent/stop",
      bodyObj: { reason: "BUDGET_EXHAUSTED_STOP" },
      token: AGENT_TOKEN,
      nowMs: now,
    }),
    { redis: tightRedis, authOverride, nowMs: now }
  );
  assert.equal(stopWhileExhausted.status, 200);
  assert.equal((await stopWhileExhausted.json()).ok, true);

  await assert.rejects(
    () => getComputerSystemStatus({ nowMs: now, redis: tightRedis }),
    (err: unknown) => err instanceof BudgetGuardError
  );

  const drainStore = new SharedUpstashRestStore(() => now);
  const drainRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: drainStore.makeFetch(),
  });
  for (let i = 0; i < 4; i++) {
    await enqueueApprovedComputerTask({
      summary: `Expired ${i}`,
      target: "browser",
      riskTier: "low",
      sensitivity: "public",
      approvalScope: "autonomous_read",
      expiresInMs: 1000,
      steps: [{ index: 0, kind: "browser.extract_summary", targetUrl: "https://example.com" }],
      nowMs: now,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      redis: drainRedis,
    });
  }
  const freshTask = await enqueueApprovedComputerTask({
    summary: "Fresh task",
    target: "browser",
    riskTier: "low",
    sensitivity: "public",
    approvalScope: "autonomous_read",
    expiresInMs: 60_000,
    steps: [{ index: 0, kind: "browser.extract_summary", targetUrl: "https://example.com" }],
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    redis: drainRedis,
  });
  const claimAfterExpired = await pollAndClaimNextTask({
    agentId: "agent-skip",
    nowMs: now + 2000,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis: drainRedis,
  });
  assert.equal(claimAfterExpired.task?.meta.taskId, freshTask.taskId);

  for (let i = 0; i < 5; i++) {
    await enqueueApprovedComputerTask({
      summary: `Queued for drain ${i}`,
      target: "browser",
      riskTier: "low",
      sensitivity: "public",
      approvalScope: "autonomous_read",
      expiresInMs: 60_000,
      steps: [{ index: 0, kind: "browser.extract_summary", targetUrl: "https://example.com" }],
      nowMs: now + 3000,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      redis: drainRedis,
    });
  }
  const drained = await triggerEmergencyStop({
    reason: "DRAIN_FIVE",
    nowMs: now + 4000,
    redis: drainRedis,
  });
  assert.equal(drained.ok, true);
  assert.equal(drained.abortedQueued, 5);
  const drainBudget = await drainRedis.getSharedBudgetStatus();
  assert.ok(
    drainBudget.estimatedComputerCommands >= drainStore.actualRedisCommands,
    `Drain recorded ${drainBudget.estimatedComputerCommands} must be >= actual non-budget ops ${drainStore.actualRedisCommands}`
  );

  const concStore = new SharedUpstashRestStore(() => now);
  const concA = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: concStore.makeFetch(),
    budgetOverride: { monthlyLimit: 1000, existingTrafficBuffer: 870, warningRatio: 0.75, failSafeRatio: 0.9 },
  });
  const concB = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: concStore.makeFetch(),
    budgetOverride: { monthlyLimit: 1000, existingTrafficBuffer: 870, warningRatio: 0.75, failSafeRatio: 0.9 },
  });
  const concResults = await Promise.allSettled([
    concA.chargeAndAssertBudget(10, { nowMs: now }),
    concB.chargeAndAssertBudget(10, { nowMs: now }),
    concA.chargeAndAssertBudget(10, { nowMs: now }),
  ]);
  assert.equal(concResults.filter((r) => r.status === "fulfilled").length, 2);
  assert.equal(concResults.filter((r) => r.status === "rejected").length, 1);
});

test("Blocker 1: frontend computer proposal helper enforces confirmation, high-risk ack, duplicate lock, expiry, and server enqueue verification", async () => {
  const now = 1_765_000_000_000;
  const store = new SharedUpstashRestStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  const issuedHigh = issueProposalToken({
    target: "browser",
    riskTier: "high",
    sensitivity: "public",
    summary: "Save settings",
    steps: [{ index: 0, kind: "browser.click", selector: "button.save", text: "Save" }],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });

  const highProposal = {
    target: "browser" as const,
    riskTier: "high" as const,
    sensitivity: "public" as const,
    summary: "Save settings",
    steps: [{ index: 0, kind: "browser.click" as const, selector: "button.save", text: "Save" }],
    status: "pending_approval" as const,
    proposalToken: issuedHigh.proposalToken,
    proposalExpiresAt: issuedHigh.expiresAt,
  };

  const missingAck = buildComputerProposeRequestBody({
    proposal: highProposal,
    highRiskAck: false,
    nowMs: now,
  });
  assert.equal(missingAck.ok, false);

  const expiredCheck = buildComputerProposeRequestBody({
    proposal: highProposal,
    highRiskAck: true,
    nowMs: now + 200_000,
  });
  assert.equal(expiredCheck.ok, false);
  if (!expiredCheck.ok) {
    assert.equal(expiredCheck.markExpired, true);
  }

  const built = buildComputerProposeRequestBody({
    proposal: highProposal,
    highRiskAck: true,
    nowMs: now,
  });
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal("approvalScope" in built.body, false);
    assert.equal(built.body.confirmHighRisk, true);
    assert.equal(built.body.proposalToken, issuedHigh.proposalToken);
  }

  const inFlight = new Set<string>(["msg-1"]);
  const dupBlocked = await submitComputerProposalApproval({
    messageId: "msg-1",
    proposal: highProposal,
    uiState: { highRiskAck: true },
    inFlightIds: inFlight,
    nowMs: now,
  });
  assert.equal(dupBlocked.ok, false);
  if (!dupBlocked.ok) {
    assert.equal(dupBlocked.duplicateBlocked, true);
  }

  const rateLimited = await submitComputerProposalApproval({
    messageId: "msg-2",
    proposal: highProposal,
    uiState: { highRiskAck: true },
    inFlightIds: new Set<string>(),
    nowMs: now,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ code: "BUDGET_GUARD_ACTIVE", error: "Budget paused" }), {
        status: 429,
      })) as typeof fetch,
  });
  assert.equal(rateLimited.ok, false);

  const missingTaskId = await submitComputerProposalApproval({
    messageId: "msg-3",
    proposal: highProposal,
    uiState: { highRiskAck: true },
    inFlightIds: new Set<string>(),
    nowMs: now,
    fetchImpl: (async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 })) as typeof fetch,
  });
  assert.equal(missingTaskId.ok, false);

  const endToEnd = await submitComputerProposalApproval({
    messageId: "msg-e2e",
    proposal: highProposal,
    uiState: { highRiskAck: true },
    inFlightIds: new Set<string>(),
    nowMs: now,
    fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) =>
      handleComputerPropose(
        new Request("https://ultron.example/api/computer/propose", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: String(init?.body || "{}"),
        }),
        {
          authenticated: true,
          redis,
          approvalSecret: APPROVAL_SECRET,
          vaultSecret: VAULT_SECRET,
          dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
          nowMs: now,
        }
      )) as unknown as typeof fetch,
  });
  assert.equal(endToEnd.ok, true);
  if (endToEnd.ok) {
    assert.ok(endToEnd.taskId.startsWith("cu-"));
    const meta = await readTaskMeta(endToEnd.taskId, redis);
    assert.equal(meta?.status, "queued");
    assert.equal(meta?.approvalScope, "explicit_high");
  }
});

test("Blocker 2: atomic enqueue handles every partial-write & rollback failure, collisions, concurrent duplicates, DNS/budget non-burn, and post-commit timeouts", async () => {
  let now = 1_765_000_000_000;
  const store = new SharedUpstashRestStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  const makeReq = (proposalToken: string, summary = "Open docs") =>
    new Request("https://ultron.example/api/computer/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: "browser",
        riskTier: "medium",
        sensitivity: "public",
        summary,
        steps: [{ index: 0, kind: "browser.navigate", targetUrl: "https://example.com/docs" }],
        confirmed: true,
        proposalToken,
      }),
    });

  const stepObj: ComputerStep = {
    index: 0,
    kind: "browser.navigate",
    targetUrl: "https://example.com/docs",
  };
  const tokenNonBurn = issueProposalToken({
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    summary: "Open docs",
    steps: [stepObj],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });

  const dnsFail = await handleComputerPropose(makeReq(tokenNonBurn.proposalToken), {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }],
    nowMs: now,
  });
  assert.equal(dnsFail.status, 400);

  store.seedString(KILL_KEY, "USER_UI_STOP");
  const killFail = await handleComputerPropose(makeReq(tokenNonBurn.proposalToken), {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nowMs: now,
  });
  assert.equal(killFail.status, 500);
  await resetEmergencyStop({ nowMs: now, redis });

  const stages = [
    "stage1_proposal_prepare",
    "stage2_meta_prepare",
    "stage2_expire",
    "stage3_lpush",
    "stage3_head",
    "stage4_meta_commit",
    "stage4_proposal_commit",
  ] as const;

  for (const stage of stages) {
    store.failEnqueueStage = stage;
    store.failRollback = false;
    const stageErr = await handleComputerPropose(makeReq(tokenNonBurn.proposalToken), {
      authenticated: true,
      redis,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      nowMs: now,
    });
    assert.equal(stageErr.status, 503, `Expected 503 for injected ${stage}`);
  }

  const recoverySuccess = await handleComputerPropose(makeReq(tokenNonBurn.proposalToken), {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nowMs: now,
  });
  assert.equal(recoverySuccess.status, 200);

  const rollbackFailToken = issueProposalToken({
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    summary: "Open docs",
    steps: [stepObj],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });
  store.failEnqueueStage = "stage4_proposal_commit";
  store.failRollback = true;
  const stage4RbFail = await handleComputerPropose(
    makeReq(rollbackFailToken.proposalToken),
    {
      authenticated: true,
      redis,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      nowMs: now,
    }
  );
  assert.equal(stage4RbFail.status, 503);
  const rbBody = (await stage4RbFail.json()) as {
    code: string;
    existingTaskId?: string;
  };
  assert.equal(rbBody.code, "ENQUEUE_PARTIAL_FAILURE");
  assert.ok(rbBody.existingTaskId);

  const retryAfterCommitRbFail = await handleComputerPropose(
    makeReq(rollbackFailToken.proposalToken),
    {
      authenticated: true,
      redis,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      nowMs: now,
    }
  );
  assert.equal(retryAfterCommitRbFail.status, 409);
  assert.equal((await retryAfterCommitRbFail.json()).code, "PROPOSAL_TOKEN_REPLAYED");

  const stage3RbFailToken = issueProposalToken({
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    summary: "Open docs",
    steps: [stepObj],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });
  store.failEnqueueStage = "stage3_head";
  store.failRollback = true;
  const s3Fail = await handleComputerPropose(makeReq(stage3RbFailToken.proposalToken), {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nowMs: now,
  });
  assert.equal(s3Fail.status, 503);
  store.failRollback = false;
  const s3Retry = await handleComputerPropose(makeReq(stage3RbFailToken.proposalToken), {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nowMs: now,
  });
  assert.equal(s3Retry.status, 200);

  const collideKey = metaKey("cu-existing-1");
  store.seedHash(collideKey, { taskId: "cu-existing-1", status: "completed", custom: "preserve" });
  await assert.rejects(
    () =>
      enqueueApprovedComputerTask({
        summary: "Collision test",
        target: "browser",
        riskTier: "low",
        sensitivity: "public",
        approvalScope: "autonomous_read",
        steps: [{ index: 0, kind: "browser.extract_summary", targetUrl: "https://example.com" }],
        taskIdOverride: "cu-existing-1",
        nowMs: now,
        approvalSecret: APPROVAL_SECRET,
        vaultSecret: VAULT_SECRET,
        dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
        redis,
      }),
    (err: unknown) => err instanceof EnqueueRejectedError && err.code === "TASK_ID_COLLISION"
  );
  assert.equal(store.getHash(collideKey)?.get("custom"), "preserve");

  const concToken = issueProposalToken({
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    summary: "Open docs",
    steps: [stepObj],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });
  const [concR1, concR2] = await Promise.all([
    handleComputerPropose(makeReq(concToken.proposalToken), {
      authenticated: true,
      redis,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      nowMs: now,
    }),
    handleComputerPropose(makeReq(concToken.proposalToken), {
      authenticated: true,
      redis,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      nowMs: now,
    }),
  ]);
  assert.deepEqual([concR1.status, concR2.status].sort(), [200, 409]);

  const timeoutToken = issueProposalToken({
    target: "browser",
    riskTier: "medium",
    sensitivity: "public",
    summary: "Open docs",
    steps: [stepObj],
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });
  store.failAfterCommitTimeout = true;
  const timedOutRes = await handleComputerPropose(makeReq(timeoutToken.proposalToken), {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nowMs: now,
  });
  assert.equal(timedOutRes.status, 503);
  const propRecord = store.getStr(proposalUsedKey(timeoutToken.proposalId)) || "";
  const [, committedTaskId] = propRecord.split("|");
  assert.ok(committedTaskId);
  const rec = await reconcileProposalEnqueue({
    proposalId: timeoutToken.proposalId,
    taskId: committedTaskId,
    expiresAt: timeoutToken.expiresAt,
    nowMs: now,
    redis,
  });
  assert.equal(rec.state, "committed");
  const retryAfterTimeout = await handleComputerPropose(makeReq(timeoutToken.proposalToken), {
    authenticated: true,
    redis,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    nowMs: now,
  });
  assert.equal(retryAfterTimeout.status, 409);

  now += 200_000;
});

test("Blocker 3: bounded loops, preparing/aborted/stale-gen rejection, pre-reservation coverage, safe refunds, and emergency stop limits", async () => {
  const now = 1_765_000_000_000;
  const store = new SharedUpstashRestStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  store.seedHash(metaKey("cu-prep"), {
    taskId: "cu-prep",
    status: "preparing",
    committed: "0",
    stopGen: "0",
    expiresAt: String(now + 60_000),
  });
  store.seedString(payloadKey("cu-prep"), "cipher");
  store.seedListPush(QUEUE_KEY, "cu-prep");

  store.seedHash(metaKey("cu-aborted-enq"), {
    taskId: "cu-aborted-enq",
    status: "aborted_enqueue",
    committed: "0",
    stopGen: "0",
    expiresAt: String(now + 60_000),
  });
  store.seedString(payloadKey("cu-aborted-enq"), "cipher");
  store.seedListPush(QUEUE_KEY, "cu-aborted-enq");

  store.seedString(STOP_GEN_KEY, "2");
  store.seedHash(metaKey("cu-stale-gen"), {
    taskId: "cu-stale-gen",
    status: "queued",
    committed: "1",
    stopGen: "1",
    expiresAt: String(now + 60_000),
  });
  store.seedString(payloadKey("cu-stale-gen"), "cipher");
  store.seedListPush(QUEUE_KEY, "cu-stale-gen");

  for (let i = 0; i < MAX_CLAIM_SCAN_ITERATIONS + 1; i++) {
    const id = `cu-expired-scan-${i}`;
    store.seedHash(metaKey(id), {
      taskId: id,
      status: "queued",
      committed: "1",
      stopGen: "2",
      expiresAt: String(now - 1000),
    });
    store.seedString(payloadKey(id), "cipher");
    store.seedListPush(QUEUE_KEY, id);
  }
  store.seedString(HEAD_KEY, "1");

  const scanCapRes = await pollAndClaimNextTask({
    agentId: "agent-bounded",
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis,
  });
  assert.equal(scanCapRes.scanBatchLimitReached, true);
  assert.equal(scanCapRes.task, null);
  assert.equal(store.getHash(metaKey("cu-stale-gen"))?.get("status"), "aborted");
  assert.equal(store.getHash(metaKey("cu-prep")), undefined);

  const budgetSnap = await redis.getSharedBudgetStatus();
  assert.ok(
    budgetSnap.estimatedComputerCommands >= store.actualRedisCommands,
    `Reserved ${budgetSnap.estimatedComputerCommands} must cover actual ${store.actualRedisCommands}`
  );
  assert.equal(budgetSnap.accountTotalIsEstimated, true);
  assert.equal(budgetSnap.existingBufferMode, "static_estimate");
  assert.equal(budgetSnap.emergencyStopCeiling, 472_000);
  assert.equal(budgetSnap.rejectCeiling, 452_000);

  const pipeFailStore = new SharedUpstashRestStore(() => now);
  const pipeFailRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: pipeFailStore.makeFetch(),
  });
  await enqueueApprovedComputerTask({
    summary: "Pipe fail task",
    target: "browser",
    riskTier: "low",
    sensitivity: "public",
    approvalScope: "autonomous_read",
    steps: [{ index: 0, kind: "browser.extract_summary", targetUrl: "https://example.com" }],
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
    redis: pipeFailRedis,
  });
  const usageBeforePipeClaim = Number(
    pipeFailStore.getStr(budgetUsageKey()) || "0"
  );
  pipeFailStore.failPipeline = true;
  await assert.rejects(() =>
    pollAndClaimNextTask({
      agentId: "agent-pipe-err",
      nowMs: now,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      redis: pipeFailRedis,
    })
  );
  const usageAfterPipeFail = Number(pipeFailStore.getStr(budgetUsageKey()) || "0");
  assert.ok(
    usageAfterPipeFail >= usageBeforePipeClaim + CLAIM_WORST_CASE_OPS,
    "Ambiguous pipeline failure must never refund CLAIM_WORST_CASE_OPS reservation"
  );

  const crashStopStore = new SharedUpstashRestStore(() => now);
  const crashStopRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: crashStopStore.makeFetch(),
  });
  for (let i = 0; i < MAX_STOP_DRAIN_BATCH + 3; i++) {
    await enqueueApprovedComputerTask({
      summary: `Drain task ${i}`,
      target: "browser",
      riskTier: "low",
      sensitivity: "public",
      approvalScope: "autonomous_read",
      steps: [{ index: 0, kind: "browser.extract_summary", targetUrl: "https://example.com" }],
      nowMs: now,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      redis: crashStopRedis,
    });
  }
  crashStopStore.crashStopAfterFirstBatch = true;
  await assert.rejects(() =>
    triggerEmergencyStop({ reason: "CRASH_TEST", nowMs: now, redis: crashStopRedis })
  );
  const resetBlocked = await resetEmergencyStop({ nowMs: now, redis: crashStopRedis });
  assert.equal(resetBlocked.ok, false);
  assert.equal(resetBlocked.code, "QUEUE_NOT_EMPTY");

  crashStopStore.execCommand(["DEL", KILL_KEY], false);
  const leftoverClaim = await pollAndClaimNextTask({
    agentId: "agent-after-crash",
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis: crashStopRedis,
  });
  assert.equal(leftoverClaim.task, null);
  assert.equal(crashStopStore.getList(QUEUE_KEY).length, 0);

  const tinyReserveStore = new SharedUpstashRestStore(() => now);
  const tinyReserveRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: tinyReserveStore.makeFetch(),
    budgetOverride: {
      monthlyLimit: 1000,
      existingTrafficBuffer: 925,
      warningRatio: 0.75,
      failSafeRatio: 0.9,
    },
  });
  const killOnlyRes = await triggerEmergencyStop({
    reason: "TIGHT_ECO_STOP",
    nowMs: now,
    redis: tinyReserveRedis,
  });
  assert.equal(killOnlyRes.ok, true);
  assert.equal(killOnlyRes.killConfirmed, true);
  assert.equal(killOnlyRes.killOnlyFallback, true);
  assert.ok(STOP_BATCH_WORST_CASE_OPS === 42 && STOP_KILL_ONLY_OPS === 10);

  const exhaustedReserveRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: new SharedUpstashRestStore(() => now).makeFetch(),
    budgetOverride: {
      monthlyLimit: 1000,
      existingTrafficBuffer: 940,
      warningRatio: 0.75,
      failSafeRatio: 0.9,
    },
  });
  const unconfirmedStop = await triggerEmergencyStop({
    reason: "EXHAUSTED_STOP",
    nowMs: now,
    redis: exhaustedReserveRedis,
  });
  assert.equal(unconfirmedStop.ok, false);
  assert.equal(unconfirmedStop.killConfirmed, false);
  assert.equal(unconfirmedStop.localStopRequired, true);
  assert.equal(unconfirmedStop.code, "EMERGENCY_STOP_RESERVE_EXHAUSTED");

  const unconfirmedStore = new SharedUpstashRestStore(() => now);
  unconfirmedStore.failKillConfirm = true;
  const failConfirmRes = await triggerEmergencyStop({
    reason: "FAIL_KILL",
    nowMs: now,
    redis: new UpstashComputerRedisClient({
      url: "https://upstash.example",
      token: "t",
      fetchImpl: unconfirmedStore.makeFetch(),
    }),
  });
  assert.equal(failConfirmRes.ok, false);
  assert.equal(failConfirmRes.killConfirmed, false);
  assert.equal(failConfirmRes.localStopRequired, true);
});

test("Audit fix: preparing proposal recovery blocks replay across all post-commit statuses and fails closed on malformed metadata", async () => {
  const now = 1_760_000_000_000;
  const baseSteps: ComputerStep[] = [
    { index: 0, kind: "browser.navigate", targetUrl: "https://example.com/checkout" },
  ];
  const postCommitStatuses = [
    "queued",
    "leased",
    "running",
    "completed",
    "failed",
    "outcome_unknown",
  ] as const;

  for (const postStatus of postCommitStatuses) {
    const store = new SharedUpstashRestStore(() => now);
    const redis = new UpstashComputerRedisClient({
      url: "https://upstash.example",
      token: "t",
      fetchImpl: store.makeFetch(),
    });
    const issued = issueProposalToken({
      target: "browser",
      steps: baseSteps,
      sensitivity: "public",
      riskTier: "medium",
      summary: "Post-commit replay test",
      approvalSecret: APPROVAL_SECRET,
      nowMs: now,
    });
    const prevTaskId = `task_committed_${postStatus}`;
    store.seedString(proposalUsedKey(issued.proposalId), `preparing|${prevTaskId}`);
    store.seedHash(metaKey(prevTaskId), {
      taskId: prevTaskId,
      status: postStatus,
      committed: "1",
      stopGen: "0",
    });

    await assert.rejects(
      () =>
        enqueueApprovedComputerTask({
          target: "browser",
          steps: baseSteps,
          sensitivity: "public",
          riskTier: "medium",
          approvalScope: "standard",
          summary: "Post-commit replay test",
          proposalId: issued.proposalId,
          proposalExpiresAt: issued.expiresAt,
          nowMs: now,
          approvalSecret: APPROVAL_SECRET,
          vaultSecret: VAULT_SECRET,
          dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
          redis,
        }),
      (err: unknown) =>
        err instanceof EnqueueRejectedError &&
        err.status === 409 &&
        err.code === "PROPOSAL_TOKEN_REPLAYED" &&
        err.existingTaskId === prevTaskId
    );
    assert.equal(store.getHash(metaKey(prevTaskId))?.get("status"), postStatus);
    assert.equal(store.getHash(metaKey(prevTaskId))?.get("committed"), "1");
    assert.equal(
      store.getStr(proposalUsedKey(issued.proposalId)),
      `committed|${prevTaskId}`
    );
    assert.equal(store.getList(QUEUE_KEY).length, 0);
  }

  // Malformed metadata (missing committed flag on non-preparing hash) must fail closed
  const malformedStore = new SharedUpstashRestStore(() => now);
  const malformedRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: malformedStore.makeFetch(),
  });
  const malformedIssued = issueProposalToken({
    target: "browser",
    steps: baseSteps,
    sensitivity: "public",
    riskTier: "medium",
    summary: "Malformed metadata test",
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });
  malformedStore.seedString(
    proposalUsedKey(malformedIssued.proposalId),
    "preparing|task_malformed_1"
  );
  malformedStore.seedHash(metaKey("task_malformed_1"), {
    taskId: "task_malformed_1",
    status: "queued",
    // committed intentionally missing
  });

  await assert.rejects(
    () =>
      enqueueApprovedComputerTask({
        target: "browser",
        steps: baseSteps,
        sensitivity: "public",
        riskTier: "medium",
        approvalScope: "standard",
        summary: "Malformed metadata test",
        proposalId: malformedIssued.proposalId,
        proposalExpiresAt: malformedIssued.expiresAt,
        nowMs: now,
        approvalSecret: APPROVAL_SECRET,
        vaultSecret: VAULT_SECRET,
        dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
        redis: malformedRedis,
      }),
    (err: unknown) =>
      err instanceof EnqueueRejectedError &&
      err.status === 409 &&
      err.code === "PROPOSAL_STATE_UNCERTAIN" &&
      err.existingTaskId === "task_malformed_1"
  );
  assert.equal(malformedStore.getList(QUEUE_KEY).length, 0);

  // Uncommitted preparing/aborted_enqueue with committed="0" still recovers cleanly
  for (const uncommStatus of ["preparing", "aborted_enqueue"] as const) {
    const recStore = new SharedUpstashRestStore(() => now);
    const recRedis = new UpstashComputerRedisClient({
      url: "https://upstash.example",
      token: "t",
      fetchImpl: recStore.makeFetch(),
    });
    const recIssued = issueProposalToken({
      target: "browser",
      steps: baseSteps,
      sensitivity: "public",
      riskTier: "medium",
      summary: "Uncommitted recovery test",
      approvalSecret: APPROVAL_SECRET,
      nowMs: now,
    });
    const prevId = `task_uncomm_${uncommStatus}`;
    recStore.seedString(proposalUsedKey(recIssued.proposalId), `preparing|${prevId}`);
    recStore.seedHash(metaKey(prevId), {
      taskId: prevId,
      status: uncommStatus,
      committed: "0",
    });

    const enq = await enqueueApprovedComputerTask({
      target: "browser",
      steps: baseSteps,
      sensitivity: "public",
      riskTier: "medium",
      approvalScope: "standard",
      summary: "Uncommitted recovery test",
      proposalId: recIssued.proposalId,
      proposalExpiresAt: recIssued.expiresAt,
      nowMs: now,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }],
      redis: recRedis,
    });
    assert.ok(enq.taskId);
    assert.equal(recStore.getHash(metaKey(prevId))?.get("status"), "aborted_enqueue");
    assert.equal(recStore.getHash(metaKey(prevId))?.get("committed"), "0");
    assert.equal(recStore.getList(QUEUE_KEY).length, 1);
  }
});

test("Audit fix: stopGenKey INCR failure preserves kill latch, fails stop, and blocks reset until resolved", async () => {
  const now = 1_760_000_000_000;
  const store = new SharedUpstashRestStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });
  store.failStopGenIncr = true;

  const stopRes = await triggerEmergencyStop({
    reason: "GEN_FAIL_TEST",
    nowMs: now,
    redis,
  });
  assert.equal(stopRes.ok, false);
  assert.equal(stopRes.killConfirmed, false);
  assert.equal(stopRes.localStopRequired, true);
  assert.equal(stopRes.code, "STOP_GENERATION_FAILED");
  assert.ok(store.getStr(KILL_KEY)?.startsWith("STOP_GEN_FAILED:"));

  // RESET_LUA_SCRIPT must refuse to clear an incomplete stop generation
  const resetBlocked = await resetEmergencyStop({ nowMs: now + 1000, redis });
  assert.equal(resetBlocked.ok, false);
  assert.equal(resetBlocked.code, "INCOMPLETE_STOP_GENERATION");
  assert.ok(store.getStr(KILL_KEY)?.startsWith("STOP_GEN_FAILED:"));

  // Once stopGenKey INCR recovers, a subsequent emergency stop succeeds and reset works
  store.failStopGenIncr = false;
  const stopRecovered = await triggerEmergencyStop({
    reason: "GEN_RECOVERED",
    nowMs: now + 2000,
    redis,
  });
  assert.equal(stopRecovered.ok, true);
  assert.equal(stopRecovered.killConfirmed, true);

  const resetOk = await resetEmergencyStop({ nowMs: now + 3000, redis });
  assert.equal(resetOk.ok, true);
  assert.equal(store.getStr(KILL_KEY), undefined);
});

test("Audit fix: handleAgentStop returns consistent localStopRequired failure payloads on 503 and 429", async () => {
  const now = 1_760_000_000_000;

  // 1. ComputerQueueUnavailableError -> 503 with explicit localStopRequired: true
  const unavailableRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: (async () => {
      throw new Error("Redis offline");
    }) as typeof fetch,
  });
  const req503 = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/stop",
    bodyObj: { reason: "OFFLINE_TEST" },
    token: AGENT_TOKEN,
    nowMs: now,
  });
  const res503 = await handleAgentStop(req503, {
    redis: unavailableRedis,
    authOverride: { agentToken: AGENT_TOKEN, nowMs: now },
    nowMs: now,
  });
  assert.equal(res503.status, 503);
  const json503 = (await res503.json()) as Record<string, unknown>;
  assert.equal(json503.ok, false);
  assert.equal(json503.killConfirmed, false);
  assert.equal(json503.localStopRequired, true);
  assert.equal(json503.code, "COMPUTER_QUEUE_UNAVAILABLE");

  // 2. EMERGENCY_STOP_RESERVE_EXHAUSTED -> 429 with localStopRequired: true
  const exhaustedRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: new SharedUpstashRestStore(() => now).makeFetch(),
    budgetOverride: {
      monthlyLimit: 1000,
      existingTrafficBuffer: 940,
      warningRatio: 0.75,
      failSafeRatio: 0.9,
    },
  });
  const req429 = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/stop",
    bodyObj: { reason: "RESERVE_TEST" },
    token: AGENT_TOKEN,
    nowMs: now,
  });
  const res429 = await handleAgentStop(req429, {
    redis: exhaustedRedis,
    authOverride: { agentToken: AGENT_TOKEN, nowMs: now },
    nowMs: now,
  });
  assert.equal(res429.status, 429);
  const json429 = (await res429.json()) as Record<string, unknown>;
  assert.equal(json429.ok, false);
  assert.equal(json429.killConfirmed, false);
  assert.equal(json429.localStopRequired, true);
  assert.equal(json429.code, "EMERGENCY_STOP_RESERVE_EXHAUSTED");

  // 3. Unconfirmed stop (stopGen INCR failure) -> 503 with localStopRequired: true
  const genFailStore = new SharedUpstashRestStore(() => now);
  genFailStore.failStopGenIncr = true;
  const genFailRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: genFailStore.makeFetch(),
  });
  const reqGenFail = buildSignedAgentRequest({
    url: "https://ultron.example/api/agent/stop",
    bodyObj: { reason: "GEN_FAIL_HTTP" },
    token: AGENT_TOKEN,
    nowMs: now,
  });
  const resGenFail = await handleAgentStop(reqGenFail, {
    redis: genFailRedis,
    authOverride: { agentToken: AGENT_TOKEN, nowMs: now },
    nowMs: now,
  });
  assert.equal(resGenFail.status, 503);
  const jsonGenFail = (await resGenFail.json()) as Record<string, unknown>;
  assert.equal(jsonGenFail.ok, false);
  assert.equal(jsonGenFail.killConfirmed, false);
  assert.equal(jsonGenFail.localStopRequired, true);
  assert.equal(jsonGenFail.code, "STOP_GENERATION_FAILED");
});

import crypto from "node:crypto";
import { getVaultSecret } from "@/lib/env";
import { getComputerKeys } from "@/lib/server/computer/keys";
import {
  buildApprovalDiagnostics,
  buildCanonicalApprovalPayload,
  signApprovalPayload,
  verifyApprovalIntegrity,
} from "@/lib/server/computer/approval";
import {
  type DnsLookupFn,
  validateProposalPolicy,
  validateTargetUrlWithDns,
} from "@/lib/server/computer/policy";
import {
  type ComputerRedisClient,
  ComputerQueueUnavailableError,
  getAuthoritativeComputerRedis,
} from "@/lib/server/computer/redis";
import type {
  AgentHeartbeatState,
  BudgetStatus,
  ComputerApprovalScope,
  ComputerRiskTier,
  ComputerSensitivity,
  ComputerStep,
  ComputerStepOutcome,
  ComputerTarget,
  ComputerTaskEncryptedPayload,
  ComputerTaskMeta,
  ComputerTaskRecord,
  ComputerTaskStatus,
} from "@/lib/server/computer/types";

export const QUEUE_KEY = "ultron:cu:queue";
export const HEAD_KEY = "ultron:cu:head";
export const ACTIVE_KEY = "ultron:cu:active";
export const KILL_KEY = "ultron:cu:kill";
export const HEARTBEAT_KEY = "ultron:cu:heartbeat";
export const STOP_GEN_KEY = "ultron:cu:stop_gen";

export const ACTIVE_TASK_TTL_SEC = 1800;
export const TERMINAL_TASK_TTL_SEC = 600;
export const SCREENSHOT_TTL_SEC = 180;
export const KILL_TTL_SEC = 86400;
export const LEASE_TTL_MS = 45_000;
export const LEASE_TTL_SEC = 45;
export const FENCE_COOLDOWN_MS = 15_000;
export const DEFAULT_UNCLAIMED_EXPIRY_MS = 180_000;

export const MAX_CLAIM_SCAN_ITERATIONS = 5;
export const MAX_STOP_DRAIN_BATCH = 5;
export const MAX_STOP_BATCHES_PER_CALL = 20;
export const CLAIM_WORST_CASE_OPS = 79;
export const STOP_BATCH_WORST_CASE_OPS = 42;
export const STOP_KILL_ONLY_OPS = 10;
export const ENQUEUE_WORST_CASE_OPS = 31;

export function metaKey(taskId: string): string {
  return `ultron:cu:meta:${taskId}`;
}

export function payloadKey(taskId: string): string {
  return `ultron:cu:payload:${taskId}`;
}

export function resultKey(taskId: string): string {
  return `ultron:cu:result:${taskId}`;
}

export function screenshotKey(taskId: string): string {
  return `ultron:cu:shot:${taskId}`;
}

export function proposalUsedKey(proposalId: string): string {
  return `ultron:cu:proposal_used:${proposalId}`;
}

function derivePayloadKey(secretOverride?: string): Buffer {
  const secret = secretOverride || getVaultSecret();
  return crypto
    .createHash("sha256")
    .update(`ultron-cu-payload-v1:${secret}`, "utf8")
    .digest();
}

export function encryptSensitivePayload<T>(
  data: T,
  secretOverride?: string
): string {
  const key = derivePayloadKey(secretOverride);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encoded = Buffer.concat([
    cipher.update(JSON.stringify(data), "utf8"),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encoded]).toString("base64url");
}

export function decryptSensitivePayload<T>(
  cipherText: string,
  secretOverride?: string
): T | null {
  try {
    const raw = Buffer.from(cipherText, "base64url");
    if (raw.length < 28) {
      return null;
    }
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const body = raw.subarray(28);
    const key = derivePayloadKey(secretOverride);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plain = Buffer.concat([decipher.update(body), decipher.final()]);
    return JSON.parse(plain.toString("utf8")) as T;
  } catch {
    return null;
  }
}

export const ENQUEUE_LUA_SCRIPT = `
local payloadKey = KEYS[1]
local metaKey = KEYS[2]
local queueKey = KEYS[3]
local headKey = KEYS[4]
local killKey = KEYS[5]
local proposalKey = KEYS[6]
local stopGenKey = KEYS[7]

local taskId = ARGV[1]
local callerNowMs = tonumber(ARGV[11])
local activeTtlSec = tonumber(ARGV[12])
local proposalExpiresAt = tonumber(ARGV[13] or "0")
local proposalTtlSec = tonumber(ARGV[14] or "180")
local keyPrefix = ARGV[15]
if not keyPrefix or keyPrefix == "" then
  return cjson.encode({ ok = false, code = "MISSING_KEY_PREFIX" })
end

local function keyType(k)
  local r = redis.call("TYPE", k)
  if type(r) == "table" and r.ok then
    return r.ok
  end
  return tostring(r)
end

local function isErr(r)
  return type(r) == "table" and r.err ~= nil
end

local pType = keyType(payloadKey)
if pType == "none" then
  return cjson.encode({ ok = false, code = "PAYLOAD_MISSING" })
end
if pType ~= "string" then
  return cjson.encode({ ok = false, code = "WRONG_KEY_TYPE" })
end

if keyType(metaKey) ~= "none" then
  return cjson.encode({ ok = false, code = "TASK_ID_COLLISION" })
end

local qType = keyType(queueKey)
if qType ~= "none" and qType ~= "list" then
  return cjson.encode({ ok = false, code = "WRONG_KEY_TYPE" })
end

local hType = keyType(headKey)
local kType = keyType(killKey)
local prType = keyType(proposalKey)
local gType = keyType(stopGenKey)
if (hType ~= "none" and hType ~= "string") or (kType ~= "none" and kType ~= "string") or (prType ~= "none" and prType ~= "string") or (gType ~= "none" and gType ~= "string") then
  return cjson.encode({ ok = false, code = "WRONG_KEY_TYPE" })
end

if redis.call("GET", killKey) then
  return cjson.encode({ ok = false, code = "KILL_SWITCH_ACTIVE" })
end

if proposalExpiresAt > 0 then
  local t = redis.call("TIME")
  local redisNowMs = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
  local commitNowMs = callerNowMs > redisNowMs and callerNowMs or redisNowMs
  if commitNowMs > proposalExpiresAt then
    return cjson.encode({ ok = false, code = "PROPOSAL_TOKEN_EXPIRED" })
  end
end

local existingProp = redis.call("GET", proposalKey)
if existingProp and existingProp ~= "" then
  local sep = string.find(existingProp, "|", 1, true)
  local pState = sep and string.sub(existingProp, 1, sep - 1) or existingProp
  local prevTaskId = sep and string.sub(existingProp, sep + 1) or ""
  if pState == "committed" then
    return cjson.encode({ ok = false, code = "PROPOSAL_TOKEN_REPLAYED", existingTaskId = prevTaskId })
  end
  if pState == "preparing" and prevTaskId ~= "" then
    local prevMeta = keyPrefix .. ":meta:" .. prevTaskId
    local prevStatus = redis.call("HGET", prevMeta, "status")
    local prevCommitted = redis.call("HGET", prevMeta, "committed")
    if prevCommitted == "1" then
      redis.pcall("SET", proposalKey, "committed|" .. prevTaskId, "EX", proposalTtlSec)
      return cjson.encode({ ok = false, code = "PROPOSAL_TOKEN_REPLAYED", existingTaskId = prevTaskId })
    end
    if (prevStatus == "preparing" or prevStatus == "aborted_enqueue") and prevCommitted == "0" then
      redis.pcall("HSET", prevMeta, "status", "aborted_enqueue", "committed", "0")
      redis.pcall("EXPIRE", prevMeta, 60)
    elseif not prevStatus and not prevCommitted then
      -- Genuinely absent metadata: safe to retry
    else
      return cjson.encode({ ok = false, code = "PROPOSAL_STATE_UNCERTAIN", existingTaskId = prevTaskId })
    end
  else
    return cjson.encode({ ok = false, code = "PROPOSAL_STATE_UNCERTAIN", existingTaskId = prevTaskId })
  end
end

local stopGen = tostring(redis.call("GET", stopGenKey) or "0")

local s1 = redis.pcall("SET", proposalKey, "preparing|" .. taskId, "EX", proposalTtlSec)
if isErr(s1) then
  return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage1_proposal_prepare", rollbackComplete = true })
end

local s2 = redis.pcall(
  "HSET", metaKey,
  "taskId", taskId,
  "status", "preparing",
  "committed", "0",
  "stopGen", stopGen,
  "riskTier", ARGV[2],
  "sensitivity", ARGV[3],
  "target", ARGV[4],
  "createdAt", ARGV[5],
  "expiresAt", ARGV[6],
  "attempts", "0",
  "maxAttempts", ARGV[7],
  "leaseId", "",
  "leaseExpiresAt", "0",
  "claimedBy", "",
  "currentStepIndex", "0",
  "totalSteps", ARGV[8],
  "approvalHash", ARGV[9],
  "approvalScope", ARGV[10],
  "approvedAt", ARGV[11],
  "abortCode", "",
  "updatedAt", ARGV[11]
)
if isErr(s2) then
  local rbProp = redis.pcall("DEL", proposalKey)
  return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage2_meta_prepare", rollbackComplete = (not isErr(rbProp)) })
end

local s2b = redis.pcall("EXPIRE", metaKey, activeTtlSec)
local s2c = redis.pcall("EXPIRE", payloadKey, activeTtlSec)
if isErr(s2b) or isErr(s2c) then
  redis.pcall("HSET", metaKey, "status", "aborted_enqueue", "committed", "0")
  redis.pcall("EXPIRE", metaKey, 60)
  local rbM = redis.pcall("DEL", metaKey)
  local rbP = redis.pcall("DEL", proposalKey)
  return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage2_expire", rollbackComplete = (not isErr(rbM) and not isErr(rbP)) })
end

local s3a = redis.pcall("LPUSH", queueKey, taskId)
if isErr(s3a) then
  redis.pcall("HSET", metaKey, "status", "aborted_enqueue", "committed", "0")
  redis.pcall("EXPIRE", metaKey, 60)
  local rbM = redis.pcall("DEL", metaKey)
  local rbP = redis.pcall("DEL", proposalKey)
  return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage3_lpush", rollbackComplete = (not isErr(rbM) and not isErr(rbP)) })
end

local s3b = redis.pcall("SET", headKey, "1")
if isErr(s3b) then
  local rbQ = redis.pcall("LREM", queueKey, 1, taskId)
  redis.pcall("HSET", metaKey, "status", "aborted_enqueue", "committed", "0")
  redis.pcall("EXPIRE", metaKey, 60)
  local rbM = redis.pcall("DEL", metaKey)
  local rbP = redis.pcall("DEL", proposalKey)
  return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage3_head", rollbackComplete = (not isErr(rbQ) and not isErr(rbM) and not isErr(rbP)) })
end

local s4a = redis.pcall("HSET", metaKey, "status", "queued", "committed", "1")
if isErr(s4a) then
  local rbQ = redis.pcall("LREM", queueKey, 1, taskId)
  redis.pcall("HSET", metaKey, "status", "aborted_enqueue", "committed", "0")
  redis.pcall("EXPIRE", metaKey, 60)
  local rbM = redis.pcall("DEL", metaKey)
  local rbP = redis.pcall("DEL", proposalKey)
  return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage4_meta_commit", rollbackComplete = (not isErr(rbQ) and not isErr(rbM) and not isErr(rbP)) })
end

local s4b = redis.pcall("SET", proposalKey, "committed|" .. taskId, "EX", proposalTtlSec)
if isErr(s4b) then
  local c1 = redis.pcall("HSET", metaKey, "status", "aborted_enqueue", "committed", "0")
  redis.pcall("EXPIRE", metaKey, 60)
  local c2 = redis.pcall("LREM", queueKey, 1, taskId)
  local c3 = redis.pcall("DEL", metaKey)
  local unqueued = (not isErr(c1) and not isErr(c2) and not isErr(c3))
  if unqueued then
    local c4 = redis.pcall("DEL", proposalKey)
    return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage4_proposal_commit", rollbackComplete = (not isErr(c4)), existingTaskId = taskId })
  end
  return cjson.encode({ ok = false, code = "ENQUEUE_PARTIAL_FAILURE", stage = "stage4_proposal_commit", rollbackComplete = false, existingTaskId = taskId })
end

return cjson.encode({ ok = true, code = "QUEUED", taskId = taskId })
`;

export const CLAIM_LUA_SCRIPT = `
local queueKey = KEYS[1]
local headKey = KEYS[2]
local activeKey = KEYS[3]
local killKey = KEYS[4]

local nowMs = tonumber(ARGV[1])
local leaseId = ARGV[2]
local leaseTtlMs = tonumber(ARGV[3])
local leaseTtlSec = tonumber(ARGV[4])
local agentId = ARGV[5]
local fenceCooldownMs = tonumber(ARGV[6])
local terminalTtlSec = tonumber(ARGV[7])
local activeTtlSec = tonumber(ARGV[8])
local keyPrefix = ARGV[9]
if not keyPrefix or keyPrefix == "" then
  return cjson.encode({ status = "MISSING_KEY_PREFIX", ops = 1 })
end
local maxScanIterations = tonumber(ARGV[10] or "5")
if maxScanIterations < 1 then maxScanIterations = 1 end

local stopGenKey = keyPrefix .. ":stop_gen"
local ops = 1

ops = ops + 1
if redis.call("GET", killKey) then
  ops = ops + 1
  local qlen = redis.call("LLEN", queueKey)
  ops = ops + 1
  redis.call("SET", headKey, qlen > 0 and "1" or "0")
  return cjson.encode({ status = "KILL_ACTIVE", ops = ops })
end

ops = ops + 2
local curGen = tonumber(redis.call("GET", stopGenKey) or "0")
local activeId = redis.call("GET", activeKey)
if activeId and activeId ~= "" then
  local activeMeta = keyPrefix .. ":meta:" .. activeId
  local activePayload = keyPrefix .. ":payload:" .. activeId
  ops = ops + 2
  local aStatus = redis.call("HGET", activeMeta, "status")
  local aLeaseExp = tonumber(redis.call("HGET", activeMeta, "leaseExpiresAt") or "0")
  if aStatus == "leased" or aStatus == "running" then
    if nowMs < (aLeaseExp + fenceCooldownMs) then
      return cjson.encode({ status = "ACTIVE_BUSY", activeTaskId = activeId, ops = ops })
    end
    ops = ops + 5
    local aRisk = redis.call("HGET", activeMeta, "riskTier")
    local aSens = redis.call("HGET", activeMeta, "sensitivity")
    local aAttempts = tonumber(redis.call("HGET", activeMeta, "attempts") or "0")
    local aMax = tonumber(redis.call("HGET", activeMeta, "maxAttempts") or "1")
    redis.call("DEL", activeKey)
    if aRisk == "low" and aSens == "public" and aAttempts < aMax then
      ops = ops + 3
      redis.call("HSET", activeMeta, "status", "queued", "leaseId", "", "leaseExpiresAt", "0", "updatedAt", tostring(nowMs))
      redis.call("RPUSH", queueKey, activeId)
      redis.call("SET", headKey, "1")
    else
      ops = ops + 3
      redis.call("HSET", activeMeta, "status", "outcome_unknown", "abortCode", "LEASE_EXPIRED_OUTCOME_UNKNOWN", "leaseId", "", "updatedAt", tostring(nowMs))
      redis.call("EXPIRE", activeMeta, terminalTtlSec)
      if redis.call("EXISTS", activePayload) == 1 then
        ops = ops + 1
        redis.call("EXPIRE", activePayload, terminalTtlSec)
      end
      return cjson.encode({ status = "OUTCOME_UNKNOWN", taskId = activeId, ops = ops })
    end
  else
    ops = ops + 1
    redis.call("DEL", activeKey)
  end
end

for _ = 1, maxScanIterations do
  ops = ops + 3
  local nextId = redis.call("RPOP", queueKey)
  local qlen = redis.call("LLEN", queueKey)
  redis.call("SET", headKey, qlen > 0 and "1" or "0")
  if not nextId then
    return cjson.encode({ status = "EMPTY", ops = ops })
  end

  local mKey = keyPrefix .. ":meta:" .. nextId
  local pKey = keyPrefix .. ":payload:" .. nextId
  ops = ops + 1
  local mExists = redis.call("EXISTS", mKey)
  local pExists = 0
  if mExists == 1 then
    ops = ops + 1
    pExists = redis.call("EXISTS", pKey)
  end
  if mExists == 0 or pExists == 0 then
    ops = ops + 1
    redis.call("DEL", mKey, pKey)
  else
    ops = ops + 4
    local tStatus = redis.call("HGET", mKey, "status")
    local tCommitted = redis.call("HGET", mKey, "committed")
    local tGen = tonumber(redis.call("HGET", mKey, "stopGen") or "0")
    local expAt = tonumber(redis.call("HGET", mKey, "expiresAt") or "0")

    if tStatus ~= "queued" or tCommitted ~= "1" then
      if tStatus == "preparing" or tStatus == "aborted_enqueue" then
        ops = ops + 1
        redis.call("DEL", mKey, pKey)
      end
    elseif tGen < curGen then
      ops = ops + 3
      redis.call("HSET", mKey, "status", "aborted", "abortCode", "STOP_GENERATION_ABORTED", "updatedAt", tostring(nowMs))
      redis.call("EXPIRE", mKey, terminalTtlSec)
      redis.call("EXPIRE", pKey, terminalTtlSec)
    elseif nowMs > expAt then
      ops = ops + 3
      redis.call("HSET", mKey, "status", "expired", "abortCode", "TASK_EXPIRED", "updatedAt", tostring(nowMs))
      redis.call("EXPIRE", mKey, terminalTtlSec)
      redis.call("EXPIRE", pKey, terminalTtlSec)
    else
      ops = ops + 5
      local attempts = tonumber(redis.call("HGET", mKey, "attempts") or "0") + 1
      local leaseExp = nowMs + leaseTtlMs
      redis.call("HSET", mKey,
        "status", "leased",
        "leaseId", leaseId,
        "leaseExpiresAt", tostring(leaseExp),
        "claimedBy", agentId,
        "attempts", tostring(attempts),
        "updatedAt", tostring(nowMs)
      )
      redis.call("EXPIRE", mKey, activeTtlSec)
      redis.call("EXPIRE", pKey, activeTtlSec)
      redis.call("SET", activeKey, nextId, "EX", activeTtlSec)
      return cjson.encode({ status = "CLAIMED", taskId = nextId, leaseId = leaseId, leaseExpiresAt = leaseExp, ops = ops })
    end
  end
end

return cjson.encode({ status = "SCAN_BATCH_LIMIT", hasMore = true, ops = ops })
`;

export const LEASE_RENEW_LUA_SCRIPT = `
local metaKey = KEYS[1]
local payloadKey = KEYS[2]
local activeKey = KEYS[3]
local killKey = KEYS[4]

local nowMs = tonumber(ARGV[1])
local leaseId = ARGV[2]
local leaseTtlMs = tonumber(ARGV[3])
local leaseTtlSec = tonumber(ARGV[4])
local stepIndex = ARGV[5]
local activeTtlSec = tonumber(ARGV[6])

if redis.call("GET", killKey) then
  return cjson.encode({ ok = false, code = "KILL_SWITCH_ACTIVE" })
end
if redis.call("EXISTS", metaKey) == 0 or redis.call("EXISTS", payloadKey) == 0 then
  return cjson.encode({ ok = false, code = "TASK_MISSING" })
end

local curStatus = redis.call("HGET", metaKey, "status")
local curLease = redis.call("HGET", metaKey, "leaseId")
local curExp = tonumber(redis.call("HGET", metaKey, "leaseExpiresAt") or "0")

if (curStatus ~= "leased" and curStatus ~= "running") or curLease ~= leaseId then
  return cjson.encode({ ok = false, code = "LEASE_CONFLICT" })
end
if nowMs > curExp then
  return cjson.encode({ ok = false, code = "LEASE_EXPIRED" })
end

local nextExp = nowMs + leaseTtlMs
redis.call("HSET", metaKey,
  "status", "running",
  "leaseExpiresAt", tostring(nextExp),
  "currentStepIndex", stepIndex,
  "updatedAt", tostring(nowMs)
)
redis.call("EXPIRE", metaKey, activeTtlSec)
redis.call("EXPIRE", payloadKey, activeTtlSec)
redis.call("SET", activeKey, ARGV[7], "EX", activeTtlSec)
return cjson.encode({ ok = true, leaseExpiresAt = nextExp })
`;

export const REPORT_LUA_SCRIPT = `
local metaKey = KEYS[1]
local payloadKey = KEYS[2]
local activeKey = KEYS[3]
local killKey = KEYS[4]

local taskId = ARGV[1]
local leaseId = ARGV[2]
local nextStatus = ARGV[3]
local stepIndex = ARGV[4]
local abortCode = ARGV[5]
local nowMs = tonumber(ARGV[6])
local leaseTtlMs = tonumber(ARGV[7])
local leaseTtlSec = tonumber(ARGV[8])
local activeTtlSec = tonumber(ARGV[9])
local terminalTtlSec = tonumber(ARGV[10])

if redis.call("EXISTS", metaKey) == 0 then
  return cjson.encode({ ok = false, code = "TASK_MISSING" })
end

local curStatus = redis.call("HGET", metaKey, "status")
local curLease = redis.call("HGET", metaKey, "leaseId")
if curStatus == "aborted" then
  return cjson.encode({ ok = false, code = "TASK_ALREADY_ABORTED" })
end
if (curStatus ~= "leased" and curStatus ~= "running") or curLease ~= leaseId then
  return cjson.encode({ ok = false, code = "LEASE_CONFLICT" })
end

if redis.call("GET", killKey) and nextStatus == "running" then
  nextStatus = "aborted"
  abortCode = "KILL_SWITCH_ACTIVE"
end

local isTerminal = (nextStatus == "completed" or nextStatus == "failed" or nextStatus == "aborted" or nextStatus == "expired" or nextStatus == "outcome_unknown" or nextStatus == "needs_approval")
if isTerminal then
  redis.call("HSET", metaKey,
    "status", nextStatus,
    "currentStepIndex", stepIndex,
    "abortCode", abortCode,
    "leaseId", "",
    "leaseExpiresAt", "0",
    "updatedAt", tostring(nowMs)
  )
  redis.call("DEL", activeKey)
  redis.call("EXPIRE", metaKey, terminalTtlSec)
  if redis.call("EXISTS", payloadKey) == 1 then
    redis.call("EXPIRE", payloadKey, terminalTtlSec)
  end
  return cjson.encode({ ok = true, status = nextStatus, terminal = true })
end

local nextExp = nowMs + leaseTtlMs
redis.call("HSET", metaKey,
  "status", "running",
  "currentStepIndex", stepIndex,
  "leaseExpiresAt", tostring(nextExp),
  "updatedAt", tostring(nowMs)
)
redis.call("EXPIRE", metaKey, activeTtlSec)
if redis.call("EXISTS", payloadKey) == 1 then
  redis.call("EXPIRE", payloadKey, activeTtlSec)
end
redis.call("SET", activeKey, taskId, "EX", activeTtlSec)
return cjson.encode({ ok = true, status = "running", leaseExpiresAt = nextExp, terminal = false })
`;

export const STOP_LUA_SCRIPT = `
local queueKey = KEYS[1]
local headKey = KEYS[2]
local activeKey = KEYS[3]
local killKey = KEYS[4]

local nowMs = tostring(ARGV[1])
local reason = ARGV[2]
local killTtlSec = tonumber(ARGV[3])
local terminalTtlSec = tonumber(ARGV[4])
local keyPrefix = ARGV[5]
if not keyPrefix or keyPrefix == "" then
  return cjson.encode({ ok = false, killConfirmed = false, abortedQueued = 0, code = "MISSING_KEY_PREFIX", ops = 1 })
end
local maxDrainBatch = tonumber(ARGV[6] or "5")
local bumpStopGen = tostring(ARGV[7] or "1")
local stopGenKey = keyPrefix .. ":stop_gen"

local function isErr(r)
  return type(r) == "table" and r.err ~= nil
end

local ops = 1
ops = ops + 1
local kSet = redis.pcall("SET", killKey, reason .. ":" .. nowMs, "EX", killTtlSec)
local killConfirmed = (kSet == "OK" or (type(kSet) == "table" and kSet.ok == "OK"))
if not killConfirmed then
  return cjson.encode({ ok = false, killConfirmed = false, abortedQueued = 0, ops = ops })
end

if bumpStopGen == "1" then
  ops = ops + 1
  local genRes = redis.pcall("INCR", stopGenKey)
  if isErr(genRes) or tonumber(genRes) == nil then
    ops = ops + 1
    redis.pcall("SET", killKey, "STOP_GEN_FAILED:" .. reason .. ":" .. nowMs, "EX", killTtlSec)
    return cjson.encode({
      ok = false,
      killConfirmed = false,
      stopGenFailed = true,
      abortedQueued = 0,
      ops = ops,
    })
  end
end

ops = ops + 1
local activeId = redis.call("GET", activeKey)
if activeId and activeId ~= "" then
  local aMeta = keyPrefix .. ":meta:" .. activeId
  local aPayload = keyPrefix .. ":payload:" .. activeId
  ops = ops + 1
  if redis.call("EXISTS", aMeta) == 1 then
    ops = ops + 2
    redis.call("HSET", aMeta, "status", "aborted", "abortCode", reason, "leaseId", "", "leaseExpiresAt", "0", "updatedAt", nowMs)
    redis.call("EXPIRE", aMeta, terminalTtlSec)
  end
  ops = ops + 1
  if redis.call("EXISTS", aPayload) == 1 then
    ops = ops + 1
    redis.call("EXPIRE", aPayload, terminalTtlSec)
  end
  ops = ops + 1
  redis.call("DEL", activeKey)
end

if maxDrainBatch <= 0 then
  return cjson.encode({ ok = true, killConfirmed = true, abortedQueued = 0, killOnlyFallback = true, ops = ops })
end

local abortedCount = 0
for _ = 1, maxDrainBatch do
  ops = ops + 1
  local qId = redis.call("RPOP", queueKey)
  if not qId then break end
  abortedCount = abortedCount + 1
  local qMeta = keyPrefix .. ":meta:" .. qId
  local qPayload = keyPrefix .. ":payload:" .. qId
  ops = ops + 1
  if redis.call("EXISTS", qMeta) == 1 then
    ops = ops + 2
    redis.call("HSET", qMeta, "status", "aborted", "abortCode", reason, "updatedAt", nowMs)
    redis.call("EXPIRE", qMeta, terminalTtlSec)
  end
  ops = ops + 1
  if redis.call("EXISTS", qPayload) == 1 then
    ops = ops + 1
    redis.call("EXPIRE", qPayload, terminalTtlSec)
  end
end

ops = ops + 2
local remaining = redis.call("LLEN", queueKey)
redis.call("SET", headKey, remaining > 0 and "1" or "0")
return cjson.encode({ ok = true, killConfirmed = true, abortedQueued = abortedCount, hasMoreQueued = (remaining > 0), ops = ops })
`;

export const RESET_LUA_SCRIPT = `
local queueKey = KEYS[1]
local headKey = KEYS[2]
local activeKey = KEYS[3]
local killKey = KEYS[4]

local nowMs = tonumber(ARGV[1])
local fenceCooldownMs = tonumber(ARGV[2])
local keyPrefix = ARGV[3]
if not keyPrefix or keyPrefix == "" then
  return cjson.encode({ ok = false, code = "MISSING_KEY_PREFIX" })
end

local qlen = redis.call("LLEN", queueKey)
if qlen > 0 then
  redis.call("SET", headKey, "1")
  return cjson.encode({ ok = false, code = "QUEUE_NOT_EMPTY", remainingQueued = qlen })
end

local kv = redis.call("GET", killKey)
if kv and string.sub(kv, 1, 16) == "STOP_GEN_FAILED:" then
  return cjson.encode({ ok = false, code = "INCOMPLETE_STOP_GENERATION" })
end

local activeId = redis.call("GET", activeKey)
if activeId and activeId ~= "" then
  local aMeta = keyPrefix .. ":meta:" .. activeId
  local aStatus = redis.call("HGET", aMeta, "status")
  local aLeaseExp = tonumber(redis.call("HGET", aMeta, "leaseExpiresAt") or "0")
  if (aStatus == "leased" or aStatus == "running") and nowMs < (aLeaseExp + fenceCooldownMs) then
    local waitSec = math.ceil(((aLeaseExp + fenceCooldownMs) - nowMs) / 1000)
    return cjson.encode({ ok = false, code = "ACTIVE_WORKER_COOLING_DOWN", retryAfterSeconds = waitSec })
  end
  redis.call("DEL", activeKey)
end

redis.call("DEL", killKey)
redis.call("SET", headKey, "0")
return cjson.encode({ ok = true })
`;

export async function consumeAgentNonce(
  nonceKey: string,
  ttlSeconds: number,
  redis?: ComputerRedisClient,
  options?: { allowBypassForSafety?: boolean; nowMs?: number }
): Promise<boolean> {
  const client = redis || getAuthoritativeComputerRedis();
  await client.chargeAndAssertBudget(1, {
    allowBypassForSafety: Boolean(options?.allowBypassForSafety),
    nowMs: options?.nowMs,
  });
  const res = await client.command<string | null>([
    "SET",
    nonceKey,
    "1",
    "NX",
    "EX",
    ttlSeconds,
  ]);
  return res === "OK";
}

export class EnqueueRejectedError extends Error {
  readonly status: number;
  readonly code: string;
  readonly existingTaskId?: string;
  readonly attemptedTaskId?: string;

  constructor(params: {
    message: string;
    status: number;
    code: string;
    existingTaskId?: string;
    attemptedTaskId?: string;
  }) {
    super(params.message);
    this.name = "EnqueueRejectedError";
    this.status = params.status;
    this.code = params.code;
    this.existingTaskId = params.existingTaskId;
    this.attemptedTaskId = params.attemptedTaskId;
  }
}

export async function enqueueApprovedComputerTask(params: {
  summary: string;
  target: ComputerTarget;
  riskTier: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  approvalScope: ComputerApprovalScope;
  steps: ComputerStep[];
  expiresInMs?: number;
  nowMs?: number;
  proposalId?: string;
  proposalExpiresAt?: number;
  taskIdOverride?: string;
  approvalSecret?: string | null;
  approvalPrivateKey?: string | null;
  approvalKeyId?: string | null;
  vaultSecret?: string;
  dnsLookup?: DnsLookupFn;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{ taskId: string; meta: ComputerTaskMeta; budget: BudgetStatus }> {
  const redis = params.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params.keyPrefix);

  const policy = validateProposalPolicy({
    target: params.target,
    riskTier: params.riskTier,
    sensitivity: params.sensitivity,
    approvalScope: params.approvalScope,
    steps: params.steps,
  });
  if (!policy.valid) {
    throw new Error(`Policy rejected task: ${policy.reason}`);
  }

  for (const step of params.steps) {
    if (step.targetUrl) {
      const dnsCheck = await validateTargetUrlWithDns(
        step.targetUrl,
        params.dnsLookup
      );
      if (!dnsCheck.valid) {
        throw new Error(`Policy rejected URL destination: ${dnsCheck.reason}`);
      }
    }
  }

  const budget = await redis.chargeAndAssertBudget(ENQUEUE_WORST_CASE_OPS, {
    nowMs: params.nowMs,
  });

  const now = params.nowMs ?? Date.now();
  const taskId =
    params.taskIdOverride || `cu-${now}-${crypto.randomUUID().slice(0, 8)}`;
  const expiresAt = now + (params.expiresInMs ?? DEFAULT_UNCLAIMED_EXPIRY_MS);
  const propKey = params.proposalId
    ? keys.proposalUsedKey(params.proposalId)
    : keys.proposalDirectKey(taskId);
  const propExpAt = params.proposalExpiresAt ?? 0;
  const propTtlSec =
    propExpAt > 0
      ? Math.max(15, Math.ceil((propExpAt - now) / 1000))
      : ACTIVE_TASK_TTL_SEC;

  const canonical = buildCanonicalApprovalPayload({
    taskId,
    riskTier: params.riskTier,
    sensitivity: params.sensitivity,
    target: params.target,
    expiresAt,
    steps: params.steps,
  });

  const { approvalHash, approvalSignature } = signApprovalPayload({
    payload: canonical,
    approvalPrivateKey: params.approvalPrivateKey,
    approvalKeyId: params.approvalKeyId,
  });

  const maxAttempts =
    params.riskTier === "low" && params.sensitivity === "public" ? 2 : 1;

  const encryptedPayload: ComputerTaskEncryptedPayload = {
    summary: params.summary,
    steps: canonical.steps,
    approvalSignature,
  };
  const cipherText = encryptSensitivePayload(
    encryptedPayload,
    params.vaultSecret
  );

  await redis.command([
    "SET",
    keys.payloadKey(taskId),
    cipherText,
    "EX",
    ACTIVE_TASK_TTL_SEC,
  ]);

  let rawRes: string;
  try {
    rawRes = await redis.evalScript<string>(
      ENQUEUE_LUA_SCRIPT,
      [
        keys.payloadKey(taskId),
        keys.metaKey(taskId),
        keys.queueKey,
        keys.headKey,
        keys.killKey,
        propKey,
        keys.stopGenKey,
      ],
      [
        taskId,
        params.riskTier,
        params.sensitivity,
        params.target,
        now,
        expiresAt,
        maxAttempts,
        canonical.steps.length,
        approvalHash,
        params.approvalScope,
        now,
        ACTIVE_TASK_TTL_SEC,
        propExpAt,
        propTtlSec,
        keys.prefix,
      ]
    );
  } catch (err) {
    await redis.command(["DEL", keys.payloadKey(taskId)]).catch(() => undefined);
    if (err instanceof ComputerQueueUnavailableError) {
      throw err;
    }
    throw new EnqueueRejectedError({
      message:
        err instanceof Error
          ? err.message
          : "Uncertain Redis outcome during enqueue.",
      status: 503,
      code: "ENQUEUE_OUTCOME_UNCERTAIN",
      attemptedTaskId: taskId,
    });
  }

  const parsed = JSON.parse(rawRes) as {
    ok: boolean;
    code: string;
    existingTaskId?: string;
    stage?: string;
    rollbackComplete?: boolean;
  };
  if (!parsed.ok) {
    await redis.command(["DEL", keys.payloadKey(taskId)]).catch(() => undefined);
    if (parsed.code === "PROPOSAL_TOKEN_REPLAYED") {
      throw new EnqueueRejectedError({
        message: "Proposal token has already been committed.",
        status: 409,
        code: "PROPOSAL_TOKEN_REPLAYED",
        existingTaskId: parsed.existingTaskId,
      });
    }
    if (parsed.code === "PROPOSAL_TOKEN_EXPIRED") {
      throw new EnqueueRejectedError({
        message: "Proposal token expired before atomic Redis commit.",
        status: 403,
        code: "PROPOSAL_TOKEN_EXPIRED",
      });
    }
    if (parsed.code === "TASK_ID_COLLISION") {
      throw new EnqueueRejectedError({
        message: "Task metadata already exists; refusing overwrite.",
        status: 409,
        code: "TASK_ID_COLLISION",
        attemptedTaskId: taskId,
      });
    }
    if (parsed.code === "PROPOSAL_STATE_UNCERTAIN") {
      throw new EnqueueRejectedError({
        message:
          "Proposal state could not be safely verified; refusing duplicate enqueue.",
        status: 409,
        code: "PROPOSAL_STATE_UNCERTAIN",
        existingTaskId: parsed.existingTaskId,
      });
    }
    if (parsed.code === "ENQUEUE_PARTIAL_FAILURE") {
      throw new EnqueueRejectedError({
        message: `Enqueue partial write failed at ${parsed.stage || "unknown"}${parsed.rollbackComplete ? " (rolled back cleanly)" : " (rollback incomplete; reconciliation required)"}.`,
        status: 503,
        code: "ENQUEUE_PARTIAL_FAILURE",
        attemptedTaskId: taskId,
        existingTaskId: parsed.existingTaskId,
      });
    }
    throw new Error(`Failed to enqueue computer task: ${parsed.code}`);
  }

  if (process.env.VERCEL_ENV === "preview") {
    console.info("[queue-diag] enqueued", {
      vercelEnv: process.env.VERCEL_ENV || null,
      vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
      keyPrefix: keys.prefix,
      taskId,
      target: params.target,
      riskTier: params.riskTier,
      expiresAt,
    });
  }

  return {
    taskId,
    meta: {
      taskId,
      status: "queued",
      committed: true,
      stopGen: 0,
      riskTier: params.riskTier,
      sensitivity: params.sensitivity,
      target: params.target,
      createdAt: now,
      expiresAt,
      attempts: 0,
      maxAttempts,
      leaseId: "",
      leaseExpiresAt: 0,
      claimedBy: "",
      currentStepIndex: 0,
      totalSteps: canonical.steps.length,
      approvalHash,
      approvalScope: params.approvalScope,
      approvedAt: now,
      abortCode: "",
      updatedAt: now,
    },
    budget,
  };
}

export async function reconcileProposalEnqueue(params: {
  proposalId: string;
  taskId: string;
  expiresAt?: number;
  nowMs?: number;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{
  state: "committed" | "not_committed";
  taskId: string;
  meta: ComputerTaskMeta | null;
}> {
  const redis = params.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params.keyPrefix);
  const now = params.nowMs ?? Date.now();
  await redis.chargeAndAssertBudget(3, { nowMs: now });

  const propKey = keys.proposalUsedKey(params.proposalId);
  const [propVal, meta] = await Promise.all([
    redis.command<string | null>(["GET", propKey]),
    readTaskMeta(params.taskId, redis, params.keyPrefix),
  ]);

  const isTaskCommitted =
    Boolean(meta) &&
    meta?.committed !== false &&
    ["queued", "leased", "running", "completed", "needs_approval"].includes(
      meta?.status || ""
    );

  if (isTaskCommitted) {
    const ttlSec = params.expiresAt
      ? Math.max(15, Math.ceil((params.expiresAt - now) / 1000))
      : ACTIVE_TASK_TTL_SEC;
    if (propVal !== `committed|${params.taskId}`) {
      await redis.command([
        "SET",
        propKey,
        `committed|${params.taskId}`,
        "EX",
        ttlSec,
      ]);
    }
    return { state: "committed", taskId: params.taskId, meta };
  }

  return { state: "not_committed", taskId: params.taskId, meta };
}

function parseMetaHash(
  raw: Record<string, string> | string[] | null
): ComputerTaskMeta | null {
  if (!raw) {
    return null;
  }
  const map: Record<string, string> = {};
  if (Array.isArray(raw)) {
    for (let i = 0; i + 1 < raw.length; i += 2) {
      map[raw[i]] = raw[i + 1];
    }
  } else {
    Object.assign(map, raw);
  }
  if (!map.taskId) {
    return null;
  }
  return {
    taskId: map.taskId,
    status: map.status as ComputerTaskStatus,
    riskTier: map.riskTier as ComputerRiskTier,
    sensitivity: map.sensitivity as ComputerSensitivity,
    target: map.target as ComputerTarget,
    createdAt: Number(map.createdAt || 0),
    expiresAt: Number(map.expiresAt || 0),
    attempts: Number(map.attempts || 0),
    maxAttempts: Number(map.maxAttempts || 1),
    leaseId: map.leaseId || "",
    leaseExpiresAt: Number(map.leaseExpiresAt || 0),
    claimedBy: map.claimedBy || "",
    currentStepIndex: Number(map.currentStepIndex || 0),
    totalSteps: Number(map.totalSteps || 0),
    approvalHash: map.approvalHash || "",
    approvalScope: map.approvalScope as ComputerApprovalScope,
    approvedAt: Number(map.approvedAt || 0),
    abortCode: map.abortCode || "",
    updatedAt: Number(map.updatedAt || 0),
    committed: map.committed === undefined ? true : map.committed === "1",
    stopGen: Number(map.stopGen || 0),
  };
}

export async function readTaskMeta(
  taskId: string,
  redis?: ComputerRedisClient,
  keyPrefix?: string
): Promise<ComputerTaskMeta | null> {
  const client = redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(keyPrefix);
  const raw = await client.command<Record<string, string> | string[] | null>([
    "HGETALL",
    keys.metaKey(taskId),
  ]);
  return parseMetaHash(raw);
}

export async function pollAndClaimNextTask(params: {
  agentId: string;
  sweepQueue?: boolean;
  heartbeat?: AgentHeartbeatState;
  nowMs?: number;
  approvalSecret?: string | null;
  approvalPublicKey?: string | null;
  approvalPrivateKey?: string | null;
  approvalKeyId?: string | null;
  vaultSecret?: string;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{
  killSwitch: boolean;
  ecoStandby?: boolean;
  scanBatchLimitReached?: boolean;
  task: ComputerTaskRecord | null;
  outcomeUnknownTaskId?: string;
  budget: BudgetStatus;
}> {
  const redis = params.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params.keyPrefix);
  const now = params.nowMs ?? Date.now();

  let budget: BudgetStatus;
  try {
    const plannedOps = (params.heartbeat ? 2 : 1) + (params.sweepQueue ? 2 : 0);
    budget = await redis.chargeAndAssertBudget(plannedOps, { nowMs: now });
  } catch (err) {
    if ((err as { code?: string })?.code === "BUDGET_GUARD_ACTIVE") {
      const budgetErr = err as { budget: BudgetStatus };
      return {
        killSwitch: false,
        ecoStandby: true,
        task: null,
        budget: budgetErr.budget,
      };
    }
    throw err;
  }

  if (params.heartbeat) {
    await redis.command([
      "SET",
      keys.heartbeatKey,
      JSON.stringify({ ...params.heartbeat, lastSeenAt: now }),
      "EX",
      120,
    ]);
  }

  const [killVal, headVal, activeVal] = await redis.command<
    [string | null, string | null, string | null]
  >(["MGET", keys.killKey, keys.headKey, keys.activeKey]);

  if (killVal) {
    return {
      killSwitch: true,
      task: null,
      budget,
    };
  }

  let shouldAttemptClaim = headVal === "1";
  if (!shouldAttemptClaim && params.sweepQueue) {
    if (activeVal) {
      shouldAttemptClaim = true;
    } else {
      const qlen = await redis.command<number>(["LLEN", keys.queueKey]);
      if (qlen > 0) {
        await redis.command(["SET", keys.headKey, "1"]);
        shouldAttemptClaim = true;
      }
    }
  }

  if (!shouldAttemptClaim) {
    if (process.env.VERCEL_ENV === "preview") {
      console.info("[queue-diag] poll_empty", {
        vercelEnv: process.env.VERCEL_ENV || null,
        vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
        keyPrefix: keys.prefix,
        agentId: params.agentId,
        headVal,
        hasActiveVal: Boolean(activeVal),
        sweepQueue: Boolean(params.sweepQueue),
      });
    }
    return {
      killSwitch: false,
      task: null,
      budget,
    };
  }

  const preClaimPlanned = CLAIM_WORST_CASE_OPS;
  try {
    budget = await redis.chargeAndAssertBudget(preClaimPlanned, { nowMs: now });
  } catch (err) {
    if ((err as { code?: string })?.code === "BUDGET_GUARD_ACTIVE") {
      const budgetErr = err as { budget: BudgetStatus };
      return {
        killSwitch: false,
        ecoStandby: true,
        task: null,
        budget: budgetErr.budget,
      };
    }
    throw err;
  }

  const leaseId = `lease-${crypto.randomUUID()}`;
  const rawClaim = await redis.evalScript<string>(
    CLAIM_LUA_SCRIPT,
    [keys.queueKey, keys.headKey, keys.activeKey, keys.killKey],
    [
      now,
      leaseId,
      LEASE_TTL_MS,
      LEASE_TTL_SEC,
      params.agentId,
      FENCE_COOLDOWN_MS,
      TERMINAL_TASK_TTL_SEC,
      ACTIVE_TASK_TTL_SEC,
      keys.prefix,
      MAX_CLAIM_SCAN_ITERATIONS,
    ]
  );

  const claim = JSON.parse(rawClaim) as {
    status: string;
    taskId?: string;
    leaseId?: string;
    ops?: number;
  };

  if (process.env.VERCEL_ENV === "preview") {
    console.info("[queue-diag] claim_result", {
      vercelEnv: process.env.VERCEL_ENV || null,
      vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
      keyPrefix: keys.prefix,
      agentId: params.agentId,
      claimStatus: claim.status,
      taskId: claim.taskId || null,
      headVal,
      hasActiveVal: Boolean(activeVal),
    });
  }

  if (claim.status !== "CLAIMED") {
    if (
      typeof claim.ops === "number" &&
      claim.ops < preClaimPlanned &&
      redis.refundUnusedReservation
    ) {
      const refunded = await redis.refundUnusedReservation(
        preClaimPlanned - claim.ops,
        { nowMs: now }
      );
      if (refunded) {
        budget = refunded;
      }
    }
  }

  if (claim.status === "KILL_ACTIVE") {
    return {
      killSwitch: true,
      task: null,
      budget,
    };
  }

  if (claim.status === "OUTCOME_UNKNOWN") {
    return {
      killSwitch: false,
      task: null,
      outcomeUnknownTaskId: claim.taskId,
      budget,
    };
  }

  if (claim.status === "SCAN_BATCH_LIMIT") {
    return {
      killSwitch: false,
      scanBatchLimitReached: true,
      task: null,
      budget,
    };
  }

  if (claim.status !== "CLAIMED" || !claim.taskId) {
    return {
      killSwitch: false,
      task: null,
      budget,
    };
  }

  const [rawMeta, cipherPayload] = await redis.pipeline<
    [Record<string, string> | string[] | null, string | null]
  >([
    ["HGETALL", keys.metaKey(claim.taskId)],
    ["GET", keys.payloadKey(claim.taskId)],
  ]);

  if (
    typeof claim.ops === "number" &&
    claim.ops + 2 < preClaimPlanned &&
    redis.refundUnusedReservation
  ) {
    const refunded = await redis.refundUnusedReservation(
      preClaimPlanned - (claim.ops + 2),
      { nowMs: now }
    );
    if (refunded) {
      budget = refunded;
    }
  }

  const meta = parseMetaHash(rawMeta);
  const decrypted = cipherPayload
    ? decryptSensitivePayload<ComputerTaskEncryptedPayload>(
        cipherPayload,
        params.vaultSecret
      )
    : null;

  if (!meta || !decrypted) {
    if (process.env.VERCEL_ENV === "preview") {
      console.warn("[queue-diag] claim_unreadable", {
        vercelEnv: process.env.VERCEL_ENV || null,
        vercelGitCommitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
        keyPrefix: keys.prefix,
        taskId: claim.taskId,
        hasMeta: Boolean(meta),
        hasCipherPayload: Boolean(cipherPayload),
      });
    }
    await failCorruptClaimedTask({
      taskId: claim.taskId,
      leaseId: claim.leaseId || leaseId,
      abortCode: "PAYLOAD_OR_META_UNREADABLE",
      nowMs: now,
      redis,
      keyPrefix: params.keyPrefix,
    });
    return {
      killSwitch: false,
      task: null,
      budget,
    };
  }

  const integrity = verifyApprovalIntegrity({
    meta,
    steps: decrypted.steps,
    approvalSignature: decrypted.approvalSignature,
    legacyApprovalMac: decrypted.approvalMac,
    approvalPublicKey: params.approvalPublicKey,
    approvalPrivateKey: params.approvalPrivateKey,
    expectedKeyId: params.approvalKeyId,
    nowMs: now,
  });

  if (process.env.VERCEL_ENV === "preview" || !integrity.valid) {
    const diag = buildApprovalDiagnostics({
      meta,
      steps: decrypted.steps,
      approvalSignature: decrypted.approvalSignature,
      legacyApprovalMac: decrypted.approvalMac,
      approvalPublicKey: params.approvalPublicKey,
      approvalPrivateKey: params.approvalPrivateKey,
      expectedKeyId: params.approvalKeyId,
      keySource:
        params.approvalPublicKey !== undefined
          ? "override_public"
          : params.approvalPrivateKey !== undefined
            ? "override_private"
            : "env_var",
      nowMs: now,
    });
    if (integrity.valid) {
      console.info("[approval-diag] server_verify_ok", diag);
    } else {
      console.warn("[approval-diag] server_verify_failed", diag);
    }
  }

  if (!integrity.valid) {
    await failCorruptClaimedTask({
      taskId: claim.taskId,
      leaseId: claim.leaseId || leaseId,
      abortCode: integrity.reason || "APPROVAL_INTEGRITY_FAILED",
      nowMs: now,
      redis,
      keyPrefix: params.keyPrefix,
    });
    return {
      killSwitch: false,
      task: null,
      budget,
    };
  }

  return {
    killSwitch: false,
    task: { meta, payload: decrypted },
    budget,
  };
}

async function failCorruptClaimedTask(params: {
  taskId: string;
  leaseId: string;
  abortCode: string;
  nowMs: number;
  redis: ComputerRedisClient;
  keyPrefix?: string;
}) {
  const keys = getComputerKeys(params.keyPrefix);
  await params.redis.chargeAndAssertBudget(11, { nowMs: params.nowMs });
  await params.redis.evalScript(
    REPORT_LUA_SCRIPT,
    [
      keys.metaKey(params.taskId),
      keys.payloadKey(params.taskId),
      keys.activeKey,
      keys.killKey,
    ],
    [
      params.taskId,
      params.leaseId,
      "failed",
      0,
      params.abortCode,
      params.nowMs,
      LEASE_TTL_MS,
      LEASE_TTL_SEC,
      ACTIVE_TASK_TTL_SEC,
      TERMINAL_TASK_TTL_SEC,
    ]
  );
}

export async function renewTaskLease(params: {
  taskId: string;
  leaseId: string;
  currentStepIndex: number;
  nowMs?: number;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{ ok: boolean; code?: string; leaseExpiresAt?: number }> {
  const redis = params.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params.keyPrefix);
  const now = params.nowMs ?? Date.now();
  await redis.chargeAndAssertBudget(11, { nowMs: now });
  const raw = await redis.evalScript<string>(
    LEASE_RENEW_LUA_SCRIPT,
    [
      keys.metaKey(params.taskId),
      keys.payloadKey(params.taskId),
      keys.activeKey,
      keys.killKey,
    ],
    [
      now,
      params.leaseId,
      LEASE_TTL_MS,
      LEASE_TTL_SEC,
      params.currentStepIndex,
      ACTIVE_TASK_TTL_SEC,
      params.taskId,
    ]
  );
  return JSON.parse(raw) as {
    ok: boolean;
    code?: string;
    leaseExpiresAt?: number;
  };
}

export async function reportTaskProgress(params: {
  taskId: string;
  leaseId: string;
  nextStatus: ComputerTaskStatus;
  currentStepIndex: number;
  abortCode?: string;
  outcomes?: ComputerStepOutcome[];
  encryptedScreenshot?: string;
  nowMs?: number;
  vaultSecret?: string;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{ ok: boolean; status?: string; code?: string; terminal?: boolean }> {
  const redis = params.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params.keyPrefix);
  const now = params.nowMs ?? Date.now();
  const plannedOps =
    11 + (params.outcomes ? 1 : 0) + (params.encryptedScreenshot ? 1 : 0);
  await redis.chargeAndAssertBudget(plannedOps, { nowMs: now });

  const raw = await redis.evalScript<string>(
    REPORT_LUA_SCRIPT,
    [
      keys.metaKey(params.taskId),
      keys.payloadKey(params.taskId),
      keys.activeKey,
      keys.killKey,
    ],
    [
      params.taskId,
      params.leaseId,
      params.nextStatus,
      params.currentStepIndex,
      params.abortCode || "",
      now,
      LEASE_TTL_MS,
      LEASE_TTL_SEC,
      ACTIVE_TASK_TTL_SEC,
      TERMINAL_TASK_TTL_SEC,
    ]
  );

  const parsed = JSON.parse(raw) as {
    ok: boolean;
    status?: string;
    code?: string;
    terminal?: boolean;
  };

  if (parsed.ok && params.outcomes) {
    const cipherResult = encryptSensitivePayload(
      params.outcomes,
      params.vaultSecret
    );
    await redis.command([
      "SET",
      keys.resultKey(params.taskId),
      cipherResult,
      "EX",
      TERMINAL_TASK_TTL_SEC,
    ]);
  }

  if (parsed.ok && params.encryptedScreenshot) {
    await redis.command([
      "SET",
      keys.screenshotKey(params.taskId),
      params.encryptedScreenshot,
      "EX",
      SCREENSHOT_TTL_SEC,
    ]);
  }

  return parsed;
}

export async function triggerEmergencyStop(params?: {
  reason?: string;
  nowMs?: number;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{
  ok: boolean;
  killConfirmed: boolean;
  abortedQueued: number;
  hasMoreQueued?: boolean;
  killOnlyFallback?: boolean;
  localStopRequired?: boolean;
  code?: string;
}> {
  const redis = params?.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params?.keyPrefix);
  const now = params?.nowMs ?? Date.now();
  const reason = params?.reason || "USER_UI_STOP";

  let totalAborted = 0;
  let killConfirmed = false;
  let hasMoreQueued = false;
  let killOnlyFallback = false;

  for (let batch = 0; batch < MAX_STOP_BATCHES_PER_CALL; batch++) {
    let reservedOps = STOP_BATCH_WORST_CASE_OPS;
    let batchDrainLimit = MAX_STOP_DRAIN_BATCH;

    try {
      await redis.chargeAndAssertBudget(reservedOps, {
        allowBypassForSafety: true,
        nowMs: now,
      });
    } catch (err) {
      if ((err as { code?: string })?.code !== "BUDGET_GUARD_ACTIVE") {
        throw err;
      }
      if (killConfirmed) {
        hasMoreQueued = true;
        break;
      }
      reservedOps = STOP_KILL_ONLY_OPS;
      batchDrainLimit = 0;
      try {
        await redis.chargeAndAssertBudget(reservedOps, {
          allowBypassForSafety: true,
          nowMs: now,
        });
      } catch (killOnlyErr) {
        if ((killOnlyErr as { code?: string })?.code === "BUDGET_GUARD_ACTIVE") {
          return {
            ok: false,
            killConfirmed: false,
            abortedQueued: 0,
            localStopRequired: true,
            code: "EMERGENCY_STOP_RESERVE_EXHAUSTED",
          };
        }
        throw killOnlyErr;
      }
    }

    const raw = await redis.evalScript<string>(
      STOP_LUA_SCRIPT,
      [keys.queueKey, keys.headKey, keys.activeKey, keys.killKey],
      [
        now,
        reason,
        KILL_TTL_SEC,
        TERMINAL_TASK_TTL_SEC,
        keys.prefix,
        batchDrainLimit,
        batch === 0 ? "1" : "0",
      ]
    );

    const parsed = JSON.parse(raw) as {
      ok: boolean;
      killConfirmed?: boolean;
      stopGenFailed?: boolean;
      abortedQueued: number;
      hasMoreQueued?: boolean;
      killOnlyFallback?: boolean;
      ops?: number;
    };

    if (!parsed.ok || parsed.killConfirmed !== true) {
      if (
        typeof parsed.ops === "number" &&
        parsed.ops < reservedOps &&
        redis.refundUnusedReservation
      ) {
        await redis.refundUnusedReservation(reservedOps - parsed.ops, {
          allowBypassForSafety: true,
          nowMs: now,
        });
      }
      return {
        ok: false,
        killConfirmed: false,
        abortedQueued: totalAborted,
        localStopRequired: true,
        code: parsed.stopGenFailed
          ? "STOP_GENERATION_FAILED"
          : "EMERGENCY_STOP_UNCONFIRMED",
      };
    }

    if (
      typeof parsed.ops === "number" &&
      parsed.ops < reservedOps &&
      redis.refundUnusedReservation
    ) {
      await redis.refundUnusedReservation(reservedOps - parsed.ops, {
        allowBypassForSafety: true,
        nowMs: now,
      });
    }

    killConfirmed = true;
    totalAborted += Number(parsed.abortedQueued || 0);
    if (parsed.killOnlyFallback) {
      killOnlyFallback = true;
      hasMoreQueued = true;
      break;
    }

    hasMoreQueued = Boolean(parsed.hasMoreQueued);
    if (!hasMoreQueued) {
      break;
    }
  }

  return {
    ok: killConfirmed,
    killConfirmed,
    abortedQueued: totalAborted,
    ...(hasMoreQueued ? { hasMoreQueued: true } : {}),
    ...(killOnlyFallback ? { killOnlyFallback: true } : {}),
  };
}

export async function resetEmergencyStop(params?: {
  nowMs?: number;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{ ok: boolean; code?: string; retryAfterSeconds?: number }> {
  const redis = params?.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params?.keyPrefix);
  const now = params?.nowMs ?? Date.now();
  await redis.chargeAndAssertBudget(8, { nowMs: now });
  const raw = await redis.evalScript<string>(
    RESET_LUA_SCRIPT,
    [keys.queueKey, keys.headKey, keys.activeKey, keys.killKey],
    [now, FENCE_COOLDOWN_MS, keys.prefix]
  );
  return JSON.parse(raw) as {
    ok: boolean;
    code?: string;
    retryAfterSeconds?: number;
  };
}

export async function reconcileOutcomeUnknownTask(params: {
  taskId: string;
  resolution: "completed" | "failed" | "aborted";
  abortCode?: string;
  nowMs?: number;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{ ok: boolean; code?: string }> {
  const redis = params.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params.keyPrefix);
  const now = params.nowMs ?? Date.now();
  await redis.chargeAndAssertBudget(3, { nowMs: now });
  const meta = await readTaskMeta(params.taskId, redis, params.keyPrefix);
  if (!meta) {
    return { ok: false, code: "TASK_MISSING" };
  }
  if (meta.status !== "outcome_unknown") {
    return { ok: false, code: "TASK_NOT_OUTCOME_UNKNOWN" };
  }
  await redis.command([
    "HSET",
    keys.metaKey(params.taskId),
    "status",
    params.resolution,
    "abortCode",
    params.abortCode || `RECONCILED_${params.resolution.toUpperCase()}`,
    "updatedAt",
    String(now),
  ]);
  await redis.command([
    "EXPIRE",
    keys.metaKey(params.taskId),
    TERMINAL_TASK_TTL_SEC,
  ]);
  return { ok: true };
}

export async function getComputerSystemStatus(params?: {
  taskId?: string;
  nowMs?: number;
  vaultSecret?: string;
  redis?: ComputerRedisClient;
  keyPrefix?: string;
}): Promise<{
  killSwitch: string | null;
  heartbeat: AgentHeartbeatState | null;
  activeTaskId: string | null;
  budget: BudgetStatus;
  taskMeta: ComputerTaskMeta | null;
  outcomes: ComputerStepOutcome[] | null;
  screenshotDataUrl: string | null;
}> {
  const redis = params?.redis || getAuthoritativeComputerRedis();
  const keys = getComputerKeys(params?.keyPrefix);
  const budget = await redis.chargeAndAssertBudget(3, { nowMs: params?.nowMs });
  const [killSwitch, hbRaw, activeTaskId] = await redis.command<
    [string | null, string | null, string | null]
  >(["MGET", keys.killKey, keys.heartbeatKey, keys.activeKey]);

  let heartbeat: AgentHeartbeatState | null = null;
  if (hbRaw) {
    try {
      heartbeat = JSON.parse(hbRaw) as AgentHeartbeatState;
    } catch {
      heartbeat = null;
    }
  }

  let taskMeta: ComputerTaskMeta | null = null;
  let outcomes: ComputerStepOutcome[] | null = null;
  let screenshotDataUrl: string | null = null;

  const lookupId = params?.taskId || activeTaskId;
  if (lookupId) {
    taskMeta = await readTaskMeta(lookupId, redis, params?.keyPrefix);
    const [resCipher, shotCipher] = await redis.command<
      [string | null, string | null]
    >(["MGET", keys.resultKey(lookupId), keys.screenshotKey(lookupId)]);
    if (resCipher) {
      outcomes = decryptSensitivePayload<ComputerStepOutcome[]>(
        resCipher,
        params?.vaultSecret
      );
    }
    if (shotCipher) {
      screenshotDataUrl = decryptSensitivePayload<string>(
        shotCipher,
        params?.vaultSecret
      );
    }
  }

  return {
    killSwitch,
    heartbeat,
    activeTaskId,
    budget,
    taskMeta,
    outcomes,
    screenshotDataUrl,
  };
}

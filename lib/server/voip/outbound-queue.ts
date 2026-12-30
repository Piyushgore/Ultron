import crypto from "node:crypto";
import {
  getAuthoritativeComputerRedis,
  type ComputerRedisClient,
} from "@/lib/server/computer/redis";

export const DEFAULT_VOIP_GREETING =
  "Hello Sir. ULTRON here. Your call is connected. How may I assist you?";

export const VOIP_OUTBOUND_QUEUE_KEY = "ultron:voip:outbound:queue";
export const VOIP_OUTBOUND_ACTIVE_KEY = "ultron:voip:outbound:active";
export const VOIP_OUTBOUND_CALL_KEY_PREFIX = "ultron:voip:outbound:call:";
export const VOIP_OUTBOUND_IDEM_KEY_PREFIX = "ultron:voip:outbound:idem:";
export const VOIP_HOST_HEARTBEAT_KEY = "ultron:voip:host:heartbeat";

export const OUTBOUND_CALL_TTL_SECONDS = 60;
export const OUTBOUND_IDEM_TTL_SECONDS = 60;
export const HOST_HEARTBEAT_TTL_SECONDS = 45;
export const TERMINAL_CALL_RETENTION_SECONDS = 180;

export type OutboundCallStatus =
  | "queued"
  | "ringing"
  | "connecting"
  | "connected"
  | "missed"
  | "rejected"
  | "ended"
  | "failed"
  | "expired";

export interface OutboundVoipCallRecord {
  callId: string;
  idempotencyKey: string;
  subject: string;
  reason: string;
  greetingText: string;
  status: OutboundCallStatus;
  createdAt: string;
  expiresAt: string;
  expiresAtMs: number;
  updatedAt: string;
  claimedBy: string | null;
  claimedAt: string | null;
  answeredAt: string | null;
  endedAt: string | null;
  error: string | null;
}

export interface VoipHostHeartbeat {
  hostId: string;
  activeCallId: string | null;
  connectedClients: number;
  memoryRssMb: number | null;
  uptimeSec: number | null;
  updatedAt: string;
  updatedAtMs: number;
}

const TERMINAL_STATUSES = new Set<OutboundCallStatus>([
  "missed",
  "rejected",
  "ended",
  "failed",
  "expired",
]);

function isTerminal(status: string): boolean {
  return TERMINAL_STATUSES.has(status as OutboundCallStatus);
}

export const ENQUEUE_OUTBOUND_CALL_LUA = `
local queueKey = KEYS[1]
local activeKey = KEYS[2]
local idemKey = KEYS[3]
local callKeyPrefix = ARGV[1]
local callId = ARGV[2]
local callJson = ARGV[3]
local nowMs = tonumber(ARGV[4])
local callTtlSec = tonumber(ARGV[5])
local idemTtlSec = tonumber(ARGV[6])

local existingIdemId = redis.call("GET", idemKey)
if existingIdemId then
  local existingRaw = redis.call("GET", callKeyPrefix .. existingIdemId)
  if existingRaw then
    return cjson.encode({ ok = true, deduplicated = true, callJson = existingRaw })
  end
end

local activeId = redis.call("GET", activeKey)
if activeId then
  local activeRaw = redis.call("GET", callKeyPrefix .. activeId)
  if activeRaw then
    local activeObj = cjson.decode(activeRaw)
    local st = activeObj["status"]
    local expMs = tonumber(activeObj["expiresAtMs"] or "0")
    local terminal = (st == "missed" or st == "rejected" or st == "ended" or st == "failed" or st == "expired")
    if (not terminal) and (nowMs < expMs or st == "connected" or st == "connecting" or st == "ringing") then
      return cjson.encode({ ok = false, code = "CALL_ALREADY_ACTIVE", existingJson = activeRaw })
    end
  end
end

redis.call("SETEX", callKeyPrefix .. callId, callTtlSec, callJson)
redis.call("SETEX", activeKey, callTtlSec, callId)
redis.call("RPUSH", queueKey, callId)
redis.call("EXPIRE", queueKey, callTtlSec + 30)
redis.call("SETEX", idemKey, idemTtlSec, callId)
return cjson.encode({ ok = true, deduplicated = false, callJson = callJson })
`;

export const CLAIM_OUTBOUND_CALL_LUA = `
local queueKey = KEYS[1]
local activeKey = KEYS[2]
local heartbeatKey = KEYS[3]
local callKeyPrefix = ARGV[1]
local hostId = ARGV[2]
local heartbeatJson = ARGV[3]
local heartbeatTtlSec = tonumber(ARGV[4])
local nowMs = tonumber(ARGV[5])
local nowIso = ARGV[6]
local claimedTtlSec = tonumber(ARGV[7])

redis.call("SETEX", heartbeatKey, heartbeatTtlSec, heartbeatJson)

for i = 1, 5 do
  local callId = redis.call("LPOP", queueKey)
  if not callId then
    return cjson.encode({ ok = true, callJson = cjson.null })
  end
  local callKey = callKeyPrefix .. callId
  local raw = redis.call("GET", callKey)
  if raw then
    local obj = cjson.decode(raw)
    local expMs = tonumber(obj["expiresAtMs"] or "0")
    if nowMs >= expMs then
      obj["status"] = "expired"
      obj["updatedAt"] = nowIso
      obj["endedAt"] = nowIso
      obj["error"] = "Call expired before laptop host claimed it."
      redis.call("SETEX", callKey, 180, cjson.encode(obj))
      if redis.call("GET", activeKey) == callId then
        redis.call("DEL", activeKey)
      end
    elseif obj["status"] == "queued" then
      obj["status"] = "ringing"
      obj["claimedBy"] = hostId
      obj["claimedAt"] = nowIso
      obj["updatedAt"] = nowIso
      local updated = cjson.encode(obj)
      redis.call("SETEX", callKey, claimedTtlSec, updated)
      redis.call("SETEX", activeKey, claimedTtlSec, callId)
      return cjson.encode({ ok = true, callJson = updated })
    end
  end
end

return cjson.encode({ ok = true, callJson = cjson.null })
`;

export const ACK_OUTBOUND_CALL_LUA = `
local callKey = KEYS[1]
local activeKey = KEYS[2]
local callId = ARGV[1]
local hostId = ARGV[2]
local nextStatus = ARGV[3]
local nowIso = ARGV[4]
local reason = ARGV[5]
local errMsg = ARGV[6]
local activeTtlSec = tonumber(ARGV[7])
local terminalTtlSec = tonumber(ARGV[8])

local raw = redis.call("GET", callKey)
if not raw then
  return cjson.encode({ ok = false, code = "CALL_NOT_FOUND" })
end

local obj = cjson.decode(raw)
local claimedBy = obj["claimedBy"]
if claimedBy and claimedBy ~= cjson.null and claimedBy ~= "" and claimedBy ~= hostId then
  return cjson.encode({ ok = false, code = "CALL_OWNERSHIP_MISMATCH" })
end

obj["status"] = nextStatus
obj["updatedAt"] = nowIso
if reason ~= "" then
  obj["reason"] = reason
end
if errMsg ~= "" then
  obj["error"] = errMsg
end
if nextStatus == "connected" and (not obj["answeredAt"] or obj["answeredAt"] == cjson.null) then
  obj["answeredAt"] = nowIso
end

local terminal = (nextStatus == "missed" or nextStatus == "rejected" or nextStatus == "ended" or nextStatus == "failed" or nextStatus == "expired")
if terminal then
  obj["endedAt"] = nowIso
  redis.call("SETEX", callKey, terminalTtlSec, cjson.encode(obj))
  if redis.call("GET", activeKey) == callId then
    redis.call("DEL", activeKey)
  end
else
  redis.call("SETEX", callKey, activeTtlSec, cjson.encode(obj))
  redis.call("SETEX", activeKey, activeTtlSec, callId)
end

return cjson.encode({ ok = true, callJson = cjson.encode(obj) })
`;

function parseEvalJson<T>(raw: unknown): T {
  if (typeof raw === "string") {
    return JSON.parse(raw) as T;
  }
  return raw as T;
}

export function isSelfVoipCallRequest(message: string): boolean {
  const clean = message.trim();
  if (!clean) return false;
  return /\b(call me|ring me|call my phone|ring my phone|call my android)\b/i.test(
    clean
  );
}

export async function getVoipHostHealth(options?: {
  redis?: ComputerRedisClient;
  nowMs?: number;
}): Promise<{
  online: boolean;
  heartbeat: VoipHostHeartbeat | null;
  activeCall: OutboundVoipCallRecord | null;
}> {
  const redis = options?.redis ?? getAuthoritativeComputerRedis();
  await redis.chargeAndAssertBudget(2, { nowMs: options?.nowMs });
  const results = await redis.pipeline<[string | null, string | null]>([
    ["GET", VOIP_HOST_HEARTBEAT_KEY],
    ["GET", VOIP_OUTBOUND_ACTIVE_KEY],
  ]);
  const [hbRaw, activeId] = Array.isArray(results) ? results : [null, null];
  const heartbeat = hbRaw ? (JSON.parse(hbRaw) as VoipHostHeartbeat) : null;
  const nowMs = options?.nowMs ?? Date.now();
  const online = Boolean(
    heartbeat && nowMs - heartbeat.updatedAtMs <= HOST_HEARTBEAT_TTL_SECONDS * 1000
  );

  let activeCall: OutboundVoipCallRecord | null = null;
  if (activeId) {
    await redis.chargeAndAssertBudget(1, { nowMs });
    const callRaw = await redis.command<string | null>([
      "GET",
      `${VOIP_OUTBOUND_CALL_KEY_PREFIX}${activeId}`,
    ]);
    if (callRaw) {
      const parsed = JSON.parse(callRaw) as OutboundVoipCallRecord;
      if (!isTerminal(parsed.status)) {
        activeCall = parsed;
      }
    }
  }

  return { online, heartbeat, activeCall };
}

export async function enqueueOutboundCall(params: {
  reason?: string;
  subject?: string;
  idempotencyKey?: string;
  greetingText?: string;
  ttlSeconds?: number;
  nowMs?: number;
  redis?: ComputerRedisClient;
}): Promise<
  | {
      ok: true;
      deduplicated: boolean;
      call: OutboundVoipCallRecord;
    }
  | {
      ok: false;
      code: "CALL_ALREADY_ACTIVE";
      existingCall: OutboundVoipCallRecord;
    }
> {
  const redis = params.redis ?? getAuthoritativeComputerRedis();
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ttlSec = Math.min(300, Math.max(20, Math.round(params.ttlSeconds ?? OUTBOUND_CALL_TTL_SECONDS)));
  const expiresAtMs = nowMs + ttlSec * 1000;
  const callId = `call-${crypto.randomUUID().slice(0, 8)}`;
  const idempotencyKey =
    (params.idempotencyKey || "").trim() || `idem-${crypto.randomUUID().slice(0, 12)}`;
  const reason =
    (params.reason || "").trim().slice(0, 140) || "ULTRON incoming audio call";
  const greetingText =
    (params.greetingText || "").trim().slice(0, 260) || DEFAULT_VOIP_GREETING;

  const callRecord: OutboundVoipCallRecord = {
    callId,
    idempotencyKey,
    subject: (params.subject || "boss").trim() || "boss",
    reason,
    greetingText,
    status: "queued",
    createdAt: nowIso,
    expiresAt: new Date(expiresAtMs).toISOString(),
    expiresAtMs,
    updatedAt: nowIso,
    claimedBy: null,
    claimedAt: null,
    answeredAt: null,
    endedAt: null,
    error: null,
  };

  await redis.chargeAndAssertBudget(9, { nowMs });
  const raw = await redis.evalScript<unknown>(
    ENQUEUE_OUTBOUND_CALL_LUA,
    [
      VOIP_OUTBOUND_QUEUE_KEY,
      VOIP_OUTBOUND_ACTIVE_KEY,
      `${VOIP_OUTBOUND_IDEM_KEY_PREFIX}${idempotencyKey}`,
    ],
    [
      VOIP_OUTBOUND_CALL_KEY_PREFIX,
      callId,
      JSON.stringify(callRecord),
      nowMs,
      ttlSec,
      OUTBOUND_IDEM_TTL_SECONDS,
    ]
  );

  const parsed = parseEvalJson<{
    ok: boolean;
    deduplicated?: boolean;
    callJson?: string;
    code?: string;
    existingJson?: string;
  }>(raw);

  if (!parsed.ok) {
    return {
      ok: false,
      code: "CALL_ALREADY_ACTIVE",
      existingCall: JSON.parse(parsed.existingJson || "{}") as OutboundVoipCallRecord,
    };
  }

  return {
    ok: true,
    deduplicated: Boolean(parsed.deduplicated),
    call: JSON.parse(parsed.callJson || "{}") as OutboundVoipCallRecord,
  };
}

export async function recordHostHeartbeatAndClaim(params: {
  hostId: string;
  activeCallId?: string | null;
  connectedClients?: number;
  memoryRssMb?: number | null;
  uptimeSec?: number | null;
  nowMs?: number;
  redis?: ComputerRedisClient;
}): Promise<{
  ok: true;
  call: OutboundVoipCallRecord | null;
}> {
  const redis = params.redis ?? getAuthoritativeComputerRedis();
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const hostId = (params.hostId || "linux-voip-host").trim().slice(0, 64);

  const heartbeat: VoipHostHeartbeat = {
    hostId,
    activeCallId: params.activeCallId || null,
    connectedClients: Number(params.connectedClients || 0),
    memoryRssMb:
      typeof params.memoryRssMb === "number" ? params.memoryRssMb : null,
    uptimeSec: typeof params.uptimeSec === "number" ? params.uptimeSec : null,
    updatedAt: nowIso,
    updatedAtMs: nowMs,
  };

  await redis.chargeAndAssertBudget(8, { nowMs });
  const raw = await redis.evalScript<unknown>(
    CLAIM_OUTBOUND_CALL_LUA,
    [VOIP_OUTBOUND_QUEUE_KEY, VOIP_OUTBOUND_ACTIVE_KEY, VOIP_HOST_HEARTBEAT_KEY],
    [
      VOIP_OUTBOUND_CALL_KEY_PREFIX,
      hostId,
      JSON.stringify(heartbeat),
      HOST_HEARTBEAT_TTL_SECONDS,
      nowMs,
      nowIso,
      120,
    ]
  );

  const parsed = parseEvalJson<{ ok: boolean; callJson: string | null }>(raw);
  return {
    ok: true,
    call: parsed.callJson
      ? (JSON.parse(parsed.callJson) as OutboundVoipCallRecord)
      : null,
  };
}

export async function ackOutboundCallState(params: {
  callId: string;
  hostId: string;
  status: OutboundCallStatus;
  reason?: string;
  error?: string;
  nowMs?: number;
  redis?: ComputerRedisClient;
}): Promise<
  | { ok: true; call: OutboundVoipCallRecord }
  | { ok: false; code: "CALL_NOT_FOUND" | "CALL_OWNERSHIP_MISMATCH" }
> {
  const redis = params.redis ?? getAuthoritativeComputerRedis();
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  await redis.chargeAndAssertBudget(5, { nowMs });
  const raw = await redis.evalScript<unknown>(
    ACK_OUTBOUND_CALL_LUA,
    [`${VOIP_OUTBOUND_CALL_KEY_PREFIX}${params.callId}`, VOIP_OUTBOUND_ACTIVE_KEY],
    [
      params.callId,
      params.hostId,
      params.status,
      nowIso,
      (params.reason || "").trim().slice(0, 140),
      (params.error || "").trim().slice(0, 200),
      300,
      TERMINAL_CALL_RETENTION_SECONDS,
    ]
  );

  const parsed = parseEvalJson<{
    ok: boolean;
    code?: "CALL_NOT_FOUND" | "CALL_OWNERSHIP_MISMATCH";
    callJson?: string;
  }>(raw);

  if (!parsed.ok) {
    return {
      ok: false,
      code: parsed.code || "CALL_NOT_FOUND",
    };
  }

  return {
    ok: true,
    call: JSON.parse(parsed.callJson || "{}") as OutboundVoipCallRecord,
  };
}

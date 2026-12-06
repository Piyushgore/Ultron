import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import { getRemoteVaultConfig } from "@/lib/env";
import {
  CLAIM_LUA_SCRIPT,
  ENQUEUE_LUA_SCRIPT,
  LEASE_RENEW_LUA_SCRIPT,
  REPORT_LUA_SCRIPT,
  RESET_LUA_SCRIPT,
  STOP_LUA_SCRIPT,
} from "@/lib/server/computer/queue";
import {
  BUDGET_INCR_LUA_SCRIPT,
  UpstashComputerRedisClient,
} from "@/lib/server/computer/redis";

const remote = getRemoteVaultConfig();

test(
  "live Upstash Redis verifies isolated Lua scripts (budget, enqueue, claim, lease, report, stop, reset, nonce, outcome_unknown) without FLUSH",
  {
    skip:
      !remote.configured || !remote.url || !remote.token
        ? "UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN not configured (NOT VERIFIED)"
        : false,
  },
  async () => {
    const client = new UpstashComputerRedisClient({
      url: remote.url!,
      token: remote.token!,
    });

    const prefix = `ultron:cu:test:${crypto.randomUUID().slice(0, 8)}`;
    const qKey = `${prefix}:queue`;
    const hKey = `${prefix}:head`;
    const aKey = `${prefix}:active`;
    const kKey = `${prefix}:kill`;
    const stopGenTestKey = `${prefix}:stop_gen`;
    const usageTestKey = `${prefix}:usage`;
    const nonceTestKey = `${prefix}:nonce:${crypto.randomUUID().slice(0, 8)}`;
    const proposalId = `prop-live-${Date.now()}`;
    const propTestKey = `${prefix}:proposal:${proposalId}`;
    const taskId = `cu-live-${Date.now()}`;
    const mKey = `${prefix}:meta:${taskId}`;
    const pKey = `${prefix}:payload:${taskId}`;
    const createdKeys = [
      qKey,
      hKey,
      aKey,
      kKey,
      stopGenTestKey,
      usageTestKey,
      nonceTestKey,
      propTestKey,
      mKey,
      pKey,
    ];

    try {
      const budgetAllowedRaw = await client.evalScript<string>(
        BUDGET_INCR_LUA_SCRIPT,
        [usageTestKey],
        [10, 0, 100, 120, 0, 104, 144]
      );
      const budgetAllowed = JSON.parse(budgetAllowedRaw) as {
        ok: boolean;
        current: number;
      };
      assert.equal(budgetAllowed.ok, true);
      assert.equal(budgetAllowed.current, 10);

      const budgetBlockedRaw = await client.evalScript<string>(
        BUDGET_INCR_LUA_SCRIPT,
        [usageTestKey],
        [95, 0, 100, 120, 0, 104, 144]
      );
      const budgetBlocked = JSON.parse(budgetBlockedRaw) as {
        ok: boolean;
        current: number;
        reserveExhausted?: boolean;
      };
      assert.equal(budgetBlocked.ok, false);
      assert.equal(budgetBlocked.current, 13);
      assert.equal(budgetBlocked.reserveExhausted, false);

      const reserveExhaustedRaw = await client.evalScript<string>(
        BUDGET_INCR_LUA_SCRIPT,
        [usageTestKey],
        [95, 0, 100, 120, 0, 15, 144]
      );
      const reserveExhausted = JSON.parse(reserveExhaustedRaw) as {
        ok: boolean;
        current: number;
        reserveExhausted?: boolean;
      };
      assert.equal(reserveExhausted.ok, false);
      assert.equal(reserveExhausted.current, 13);
      assert.equal(reserveExhausted.reserveExhausted, true);

      const firstNonce = await client.command<string | null>([
        "SET",
        nonceTestKey,
        "1",
        "NX",
        "EX",
        60,
      ]);
      const replayNonce = await client.command<string | null>([
        "SET",
        nonceTestKey,
        "1",
        "NX",
        "EX",
        60,
      ]);
      assert.equal(firstNonce, "OK");
      assert.equal(replayNonce, null);

      await client.command(["SET", pKey, "encrypted-test-payload", "EX", 120]);
      const now = Date.now();
      const enqRaw = await client.evalScript<string>(
        ENQUEUE_LUA_SCRIPT,
        [pKey, mKey, qKey, hKey, kKey, propTestKey, stopGenTestKey],
        [
          taskId,
          "medium",
          "public",
          "browser",
          now,
          now + 120_000,
          1,
          1,
          "a".repeat(64),
          "standard",
          now,
          120,
          now + 120_000,
          120,
          prefix,
        ]
      );
      const enq = JSON.parse(enqRaw) as { ok: boolean; code: string };
      assert.equal(enq.ok, true);

      const ttlMeta = await client.command<number>(["TTL", mKey]);
      assert.ok(ttlMeta > 0 && ttlMeta <= 120);

      const [c1Raw, c2Raw] = await Promise.all([
        client.evalScript<string>(
          CLAIM_LUA_SCRIPT,
          [qKey, hKey, aKey, kKey],
          [now, "lease-1", 45_000, 45, "agent-a", 15_000, 60, 120, prefix, 5]
        ),
        client.evalScript<string>(
          CLAIM_LUA_SCRIPT,
          [qKey, hKey, aKey, kKey],
          [now, "lease-2", 45_000, 45, "agent-b", 15_000, 60, 120, prefix, 5]
        ),
      ]);
      const c1 = JSON.parse(c1Raw) as { status: string; leaseId?: string; ops?: number };
      const c2 = JSON.parse(c2Raw) as { status: string; leaseId?: string; ops?: number };
      const winners = [c1, c2].filter((c) => c.status === "CLAIMED");
      assert.equal(winners.length, 1);
      assert.ok((winners[0].ops || 0) >= 15);

      const winningLease = winners[0].leaseId!;
      const renewRaw = await client.evalScript<string>(
        LEASE_RENEW_LUA_SCRIPT,
        [mKey, pKey, aKey, kKey],
        [now + 5000, winningLease, 45_000, 45, 0, 120, taskId]
      );
      assert.equal((JSON.parse(renewRaw) as { ok: boolean }).ok, true);

      const expiredClaimRaw = await client.evalScript<string>(
        CLAIM_LUA_SCRIPT,
        [qKey, hKey, aKey, kKey],
        [now + 100_000, "lease-3", 45_000, 45, "agent-c", 15_000, 60, 120, prefix, 5]
      );
      const expiredClaim = JSON.parse(expiredClaimRaw) as {
        status: string;
        taskId?: string;
      };
      assert.equal(expiredClaim.status, "OUTCOME_UNKNOWN");
      assert.equal(expiredClaim.taskId, taskId);

      const stopRaw = await client.evalScript<string>(
        STOP_LUA_SCRIPT,
        [qKey, hKey, aKey, kKey],
        [now + 100_001, "LIVE_TEST_CLEANUP", 60, 60, prefix, 5, "1"]
      );
      const stopParsed = JSON.parse(stopRaw) as { ok: boolean; killConfirmed?: boolean };
      assert.equal(stopParsed.ok, true);
      assert.equal(stopParsed.killConfirmed, true);

      const resetRaw = await client.evalScript<string>(
        RESET_LUA_SCRIPT,
        [qKey, hKey, aKey, kKey],
        [now + 100_002, 15_000, prefix]
      );
      assert.equal((JSON.parse(resetRaw) as { ok: boolean }).ok, true);

      const reportCheckRaw = await client.evalScript<string>(
        REPORT_LUA_SCRIPT,
        [mKey, pKey, aKey, kKey],
        [taskId, winningLease, "completed", 1, "", now + 100_003, 45_000, 45, 120, 60]
      );
      assert.equal((JSON.parse(reportCheckRaw) as { ok: boolean }).ok, false);
    } finally {
      await client.command(["DEL", ...createdKeys]).catch(() => undefined);
    }
  }
);

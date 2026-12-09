import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgentHttpClient } from "@/agent/auth-client";
import {
  BrowserEngine,
  evaluateBrowserNavigationRequest,
  inspectPageForScreenshotPrivacy,
  sanitizeExtractedExcerpt,
  validateInputElementForTyping,
  verifySocketIpAddress,
} from "@/agent/browser-engine";
import { loadAgentConfig, validateBackendUrl } from "@/agent/config";
import { DesktopEngine } from "@/agent/desktop-engine";
import { TaskExecutor } from "@/agent/executor";
import { AgentLogger, redactLogData, redactSensitiveText } from "@/agent/logger";
import { validateClaimedTaskLocally } from "@/agent/policy-guard";
import {
  formatPythonPipHint,
  resolvePythonInterpreter,
} from "@/agent/python-env";
import {
  UltronLocalAgent,
  acquirePidLock,
  releasePidLock,
} from "@/agent/runner";
import { LocalStopLatch } from "@/agent/stop-state";
import { deriveAgentStatusView } from "@/lib/client/agent-status-view";
import {
  fetchComputerTaskStatus,
  mapTaskMetaStatusToProposalStatus,
} from "@/lib/client/computer-proposal-client";
import {
  getComputerKeyPrefix,
  validateComputerKeyPrefix,
  validatePreviewRequiredSecrets,
} from "@/lib/env";
import { validateChatReplyPayload } from "@/lib/server/ai/validation";
import { handleAgentLease } from "@/app/api/agent/lease/route";
import { handleAgentPoll } from "@/app/api/agent/poll/route";
import { handleAgentReport } from "@/app/api/agent/report/route";
import { handleAgentStop } from "@/app/api/agent/stop/route";
import { handleComputerPropose } from "@/app/api/computer/propose/route";
import {
  buildInvalidAgentTokenDiagnostics,
  computeAgentRequestSignature,
  verifyAgentProxyHeaders,
  verifySignedAgentRequest,
} from "@/lib/server/computer/agent-auth";
import {
  buildApprovalDiagnostics,
  issueProposalToken,
  signApprovalPayload,
  validateApprovalKeyPair,
} from "@/lib/server/computer/approval";
import { getComputerKeys } from "@/lib/server/computer/keys";
import {
  CLAIM_LUA_SCRIPT,
  ENQUEUE_LUA_SCRIPT,
  EnqueueRejectedError,
  KILL_KEY,
  LEASE_RENEW_LUA_SCRIPT,
  REPORT_LUA_SCRIPT,
  RESET_LUA_SCRIPT,
  STOP_LUA_SCRIPT,
  enqueueApprovedComputerTask,
  getComputerSystemStatus,
  pollAndClaimNextTask,
  renewTaskLease,
  reportTaskProgress,
  resetEmergencyStop,
  triggerEmergencyStop,
} from "@/lib/server/computer/queue";
import {
  BUDGET_INCR_LUA_SCRIPT,
  UpstashComputerRedisClient,
  budgetUsageKey,
} from "@/lib/server/computer/redis";
import type { ComputerStep, ComputerTaskRecord } from "@/lib/server/computer/types";

const TEST_ED25519 = crypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
const WRONG_ED25519 = crypto.generateKeyPairSync("ed25519", {
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});
process.env.ULTRON_APPROVAL_PRIVATE_KEY = TEST_ED25519.privateKey;
process.env.ULTRON_APPROVAL_PUBLIC_KEY = TEST_ED25519.publicKey;

const AGENT_TOKEN = "phase3-agent-token-primary-32bytes-123456";
const PREV_TOKEN = "phase3-agent-token-previous-32bytes-654321";
const APPROVAL_SECRET =
  "b1c2d3e4f5061728394a5b6c7d8e9f0011223344556677889900aabbccddeeff";
const VAULT_SECRET = "phase3-vault-secret-32bytes-abcdef123456";

class Phase3MockRedisStore {
  private strings = new Map<string, string>();
  private hashes = new Map<string, Map<string, string>>();
  private lists = new Map<string, string[]>();
  private nowFn: () => number;

  constructor(nowFn = () => Date.now()) {
    this.nowFn = nowFn;
  }

  getStr(k: string): string | undefined {
    return this.strings.get(k);
  }

  makeFetch(): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = JSON.parse(String(init?.body || "[]"));
      if (url.endsWith("/pipeline")) {
        const rows = (body as Array<Array<string | number>>).map((cmd) => ({
          result: this.execCommand(cmd),
        }));
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      return new Response(
        JSON.stringify({ result: this.execCommand(body as Array<string | number>) }),
        { status: 200 }
      );
    }) as typeof fetch;
  }

  private execCommand(args: Array<string | number>): unknown {
    const cmd = String(args[0]).toUpperCase();
    if (cmd === "GET") return this.strings.get(String(args[1])) ?? null;
    if (cmd === "MGET") return args.slice(1).map((k) => this.strings.get(String(k)) ?? null);
    if (cmd === "SET") {
      const k = String(args[1]);
      const v = String(args[2]);
      const nx = args.slice(3).some((f) => String(f).toUpperCase() === "NX");
      if (nx && (this.strings.has(k) || this.hashes.has(k))) return null;
      this.strings.set(k, v);
      return "OK";
    }
    if (cmd === "INCRBY") {
      const k = String(args[1]);
      const next = Number(this.strings.get(k) || "0") + Number(args[2]);
      this.strings.set(k, String(next));
      return next;
    }
    if (cmd === "DEL") {
      let n = 0;
      for (const k of args.slice(1).map(String)) {
        if (this.strings.delete(k) || this.hashes.delete(k) || this.lists.delete(k)) n += 1;
      }
      return n;
    }
    if (cmd === "LLEN") return (this.lists.get(String(args[1])) || []).length;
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
    if (cmd === "EXPIRE") return 1;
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
      const next = Number(this.strings.get(uKey) || "0") + charge;
      this.strings.set(uKey, String(next));
      return JSON.stringify({ ok: true, current: next, projected: next });
    }
    if (script === ENQUEUE_LUA_SCRIPT) {
      const [pKey, mKey, qKey, hKey, kKey, propKey, stopGenKey] = keys;
      if (!this.strings.get(pKey)) return JSON.stringify({ ok: false, code: "PAYLOAD_MISSING" });
      if (this.strings.get(kKey)) return JSON.stringify({ ok: false, code: "KILL_SWITCH_ACTIVE" });
      const taskId = String(argv[0]);
      if (this.strings.get(propKey)?.startsWith("committed|")) {
        return JSON.stringify({ ok: false, code: "PROPOSAL_TOKEN_REPLAYED" });
      }
      const stopGen = this.strings.get(stopGenKey) || "0";
      this.hashes.set(
        mKey,
        new Map<string, string>([
          ["taskId", taskId],
          ["status", "queued"],
          ["committed", "1"],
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
        ])
      );
      const q = this.lists.get(qKey) || [];
      q.unshift(taskId);
      this.lists.set(qKey, q);
      this.strings.set(hKey, "1");
      this.strings.set(propKey, `committed|${taskId}`);
      return JSON.stringify({ ok: true, code: "QUEUED", taskId });
    }
    if (script === CLAIM_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      if (this.strings.get(kKey)) return JSON.stringify({ status: "KILL_ACTIVE", ops: 4 });
      const nowMs = Number(argv[0]);
      const leaseId = String(argv[1]);
      const leaseTtlMs = Number(argv[2]);
      const agentId = String(argv[4]);
      const prefix = String(argv[8] || "ultron:cu");
      const q = this.lists.get(qKey) || [];
      const nextId = q.pop();
      this.lists.set(qKey, q);
      this.strings.set(hKey, q.length > 0 ? "1" : "0");
      if (!nextId) return JSON.stringify({ status: "EMPTY", ops: 5 });
      const mh = this.hashes.get(`${prefix}:meta:${nextId}`);
      if (!mh || !this.strings.get(`${prefix}:payload:${nextId}`)) {
        return JSON.stringify({ status: "EMPTY", ops: 8 });
      }
      const leaseExp = nowMs + leaseTtlMs;
      mh.set("status", "leased");
      mh.set("leaseId", leaseId);
      mh.set("leaseExpiresAt", String(leaseExp));
      mh.set("claimedBy", agentId);
      mh.set("attempts", String(Number(mh.get("attempts") || "0") + 1));
      this.strings.set(aKey, nextId);
      return JSON.stringify({
        status: "CLAIMED",
        taskId: nextId,
        leaseId,
        leaseExpiresAt: leaseExp,
        ops: 18,
      });
    }
    if (script === LEASE_RENEW_LUA_SCRIPT) {
      const [mKey, , , kKey] = keys;
      if (this.strings.get(kKey)) return JSON.stringify({ ok: false, code: "KILL_SWITCH_ACTIVE" });
      const mh = this.hashes.get(mKey);
      if (!mh) return JSON.stringify({ ok: false, code: "TASK_MISSING" });
      if (mh.get("leaseId") !== String(argv[1])) return JSON.stringify({ ok: false, code: "LEASE_CONFLICT" });
      const nextExp = Number(argv[0]) + Number(argv[2]);
      mh.set("leaseExpiresAt", String(nextExp));
      mh.set("status", "running");
      return JSON.stringify({ ok: true, leaseExpiresAt: nextExp });
    }
    if (script === REPORT_LUA_SCRIPT) {
      const [mKey, , aKey] = keys;
      const mh = this.hashes.get(mKey);
      if (!mh) return JSON.stringify({ ok: false, code: "TASK_MISSING" });
      if (mh.get("leaseId") !== String(argv[1])) return JSON.stringify({ ok: false, code: "LEASE_CONFLICT" });
      const nextStatus = String(argv[2]);
      mh.set("status", nextStatus);
      mh.set("abortCode", String(argv[4]));
      if (["completed", "failed", "aborted", "outcome_unknown"].includes(nextStatus)) {
        mh.set("leaseId", "");
        mh.set("leaseExpiresAt", "0");
        this.strings.delete(aKey);
      }
      return JSON.stringify({ ok: true, status: nextStatus, terminal: true });
    }
    if (script === STOP_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      this.strings.set(kKey, `${argv[1]}:${argv[0]}`);
      this.strings.delete(aKey);
      this.lists.set(qKey, []);
      this.strings.set(hKey, "0");
      return JSON.stringify({ ok: true, killConfirmed: true, abortedQueued: 0, ops: 8 });
    }
    if (script === RESET_LUA_SCRIPT) {
      const [qKey, hKey, aKey, kKey] = keys;
      const q = this.lists.get(qKey) || [];
      if (q.length > 0) {
        return JSON.stringify({ ok: false, code: "QUEUE_NOT_EMPTY", remainingQueued: q.length });
      }
      this.strings.delete(aKey);
      this.strings.delete(kKey);
      this.strings.set(hKey, "0");
      return JSON.stringify({ ok: true });
    }
    throw new Error("Unexpected script");
  }
}

test("Phase 3 Unit: config validation, secret log redaction, and offline stop latch", () => {
  assert.throws(() => validateBackendUrl("http://example.com", false));
  assert.throws(() => validateBackendUrl("http://localhost:3000", false));
  assert.equal(validateBackendUrl("http://localhost:3000/api", true), "http://localhost:3000");
  assert.equal(validateBackendUrl("https://ultron.vercel.app/path", false), "https://ultron.vercel.app");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-cfg-"));
  try {
    const cfgPath = path.join(tmpDir, "config.json");
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        agentId: "mint-test",
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
      })
    );
    const cfg = loadAgentConfig({ configPath: cfgPath, overrides: { stateDir: tmpDir } });
    assert.equal(cfg.agentId, "mint-test");
    assert.equal(cfg.idlePollMs, 25_000);
    assert.equal(cfg.activePollMs, 2_500);

    const redacted = redactSensitiveText(
      `Authorization: Bearer ${AGENT_TOKEN} password=mysecret123`
    );
    assert.ok(!redacted.includes(AGENT_TOKEN));
    assert.ok(!redacted.includes("mysecret123"));

    const redactedObj = redactLogData({
      token: AGENT_TOKEN,
      screenshotDataUrl: "data:image/jpeg;base64,abc123",
      safe: "hello",
    }) as Record<string, unknown>;
    assert.equal(redactedObj.token, "[REDACTED]");
    assert.equal(redactedObj.safe, "hello");

    const stopPath = path.join(tmpDir, "stop-state.json");
    const latch = new LocalStopLatch(stopPath);
    assert.equal(latch.isStopped(), false);
    const signal = latch.beginTaskAbortScope();
    assert.equal(signal.aborted, false);

    latch.triggerStop({ reason: "LOCAL_HOTKEY_CTRL_ALT_SHIFT_X", source: "hotkey" });
    assert.equal(signal.aborted, true);
    assert.equal(latch.isStopped(), true);

    // Persisted across restart
    const reloaded = new LocalStopLatch(stopPath);
    assert.equal(reloaded.isStopped(), true);
    assert.equal(reloaded.getSnapshot().reason, "LOCAL_HOTKEY_CTRL_ALT_SHIFT_X");

    // Corrupted stop file fails closed
    fs.writeFileSync(stopPath, "{not-valid-json");
    assert.equal(reloaded.isStopped(), true);

    reloaded.reset();
    assert.equal(reloaded.isStopped(), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 3 Unit & Security: validateClaimedTaskLocally rejects expired, tampered, and policy-violating tasks", async () => {
  const now = 1_765_000_000_000;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-guard-"));
  try {
    const cfg = loadAgentConfig({
      overrides: {
        stateDir: tmpDir,
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
        approvalSecret: APPROVAL_SECRET,
      },
    });

    const badTask: ComputerTaskRecord = {
      meta: {
        taskId: "cu-bad-1",
        status: "leased",
        riskTier: "low",
        sensitivity: "public",
        target: "browser",
        createdAt: now - 10_000,
        expiresAt: now - 1_000,
        attempts: 1,
        maxAttempts: 1,
        leaseId: "lease-1",
        leaseExpiresAt: now + 30_000,
        claimedBy: "mint-1",
        currentStepIndex: 0,
        totalSteps: 1,
        approvalHash: "0".repeat(64),
        approvalScope: "autonomous_read",
        approvedAt: now - 10_000,
        abortCode: "",
        updatedAt: now - 10_000,
      },
      payload: {
        summary: "Expired task",
        steps: [{ index: 0, kind: "browser.navigate", targetUrl: "https://example.com" }],
        approvalSignature: {
          v: 2,
          alg: "Ed25519",
          keyId: "ed25519-v1",
          sig: Buffer.alloc(64, 0).toString("base64url"),
        },
      },
    };

    const expiredRes = await validateClaimedTaskLocally({
      task: badTask,
      config: cfg,
      nowMs: now,
    });
    assert.equal(expiredRes.valid, false);
    assert.equal(expiredRes.reason, "TASK_EXPIRED");

    // Tampered approval signature
    badTask.meta.expiresAt = now + 60_000;
    const macRes = await validateClaimedTaskLocally({
      task: badTask,
      config: cfg,
      nowMs: now,
    });
    assert.equal(macRes.valid, false);

    // DNS rebinding / localhost target rejected even when signature is valid
    const signedLocalhost = signApprovalPayload({
      payload: {
        v: 1,
        taskId: badTask.meta.taskId,
        riskTier: "medium",
        sensitivity: "public",
        target: "browser",
        expiresAt: now + 60_000,
        steps: [{ index: 0, kind: "browser.navigate", targetUrl: "https://rebind.example" }],
      },
      approvalPrivateKey: TEST_ED25519.privateKey,
    });
    const localHostTask: ComputerTaskRecord = {
      ...badTask,
      meta: {
        ...badTask.meta,
        riskTier: "medium",
        approvalScope: "standard",
        approvalHash: signedLocalhost.approvalHash,
      },
      payload: {
        ...badTask.payload,
        steps: [{ index: 0, kind: "browser.navigate", targetUrl: "https://rebind.example" }],
        approvalSignature: signedLocalhost.approvalSignature,
      },
    };
    const dnsRebindRes = await validateClaimedTaskLocally({
      task: localHostTask,
      config: cfg,
      nowMs: now,
      lookupFn: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    assert.equal(dnsRebindRes.valid, false);
    assert.equal(dnsRebindRes.reason, "DNS_REBINDING_PRIVATE_IP_BLOCKED");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 3 Integration: agent auth rotation, full poll -> claim -> lease -> execute -> report, network recovery, and stop", async () => {
  const now = Date.now();
  const store = new Phase3MockRedisStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  const routeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const req = new Request(url, {
      method: init?.method || "POST",
      headers: init?.headers,
      body: init?.body,
    });
    const authOverride = {
      agentToken: AGENT_TOKEN,
      agentTokenPrevious: PREV_TOKEN,
      nowMs: now,
    };
    if (url.endsWith("/api/agent/poll")) {
      return handleAgentPoll(req, {
        redis,
        authOverride,
        approvalSecret: APPROVAL_SECRET,
        vaultSecret: VAULT_SECRET,
        nowMs: now,
      });
    }
    if (url.endsWith("/api/agent/lease")) {
      return handleAgentLease(req, { redis, authOverride, nowMs: now });
    }
    if (url.endsWith("/api/agent/report")) {
      return handleAgentReport(req, {
        redis,
        authOverride,
        vaultSecret: VAULT_SECRET,
        nowMs: now,
      });
    }
    if (url.endsWith("/api/agent/stop")) {
      return handleAgentStop(req, { redis, authOverride, nowMs: now });
    }
    return new Response(JSON.stringify({ error: "Not found" }), { status: 404 });
  }) as typeof fetch;

  // 1. Token rotation: client starting with old token falls back to previousToken
  const rotatingClient = new AgentHttpClient({
    backendUrl: "https://ultron.example",
    token: "stale-rotated-token-123456",
    previousToken: PREV_TOKEN,
    fetchImpl: routeFetch,
    nowFn: () => now,
  });
  const pollRotated = await rotatingClient.poll({
    agentId: "mint-1",
    heartbeat: {
      agentId: "mint-1",
      lastSeenAt: now,
      state: "ready",
      localStopActive: false,
      browserOpen: false,
    },
  });
  assert.equal(pollRotated.status, 200);
  assert.equal(pollRotated.data.task, null);

  // 2. Propose & approve a safe desktop.wait task, then execute end-to-end via UltronLocalAgent
  const steps: ComputerStep[] = [{ index: 0, kind: "desktop.wait", waitMs: 50 }];
  const issued = issueProposalToken({
    target: "desktop",
    riskTier: "low",
    sensitivity: "public",
    summary: "Harmless desktop wait",
    steps,
    approvalSecret: APPROVAL_SECRET,
    nowMs: now,
  });
  const propRes = await handleComputerPropose(
    new Request("https://ultron.example/api/computer/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target: "desktop",
        riskTier: "low",
        sensitivity: "public",
        summary: "Harmless desktop wait",
        steps,
        confirmed: true,
        proposalToken: issued.proposalToken,
      }),
    }),
    {
      authenticated: true,
      redis,
      approvalSecret: APPROVAL_SECRET,
      vaultSecret: VAULT_SECRET,
      nowMs: now,
    }
  );
  assert.equal(propRes.status, 200);
  const propData = (await propRes.json()) as { taskId: string };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-runner-"));
  try {
    const cfg = loadAgentConfig({
      overrides: {
        stateDir: tmpDir,
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
        approvalSecret: APPROVAL_SECRET,
      },
    });
    const logger = new AgentLogger({ silent: true });
    const agent = new UltronLocalAgent(cfg, { fetchImpl: routeFetch, logger });

    const runRes = await agent.runOnce();
    assert.equal(runRes.nextWaitMs, cfg.activePollMs);
    assert.ok(!store.getStr(KILL_KEY));

    // Verify task completed via status
    const idleRes = await agent.runOnce();
    assert.equal(idleRes.nextWaitMs, cfg.idlePollMs);
    assert.ok(propData.taskId);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. Network disconnection & recovery backoff (before emergency stop)
  let failNetwork = true;
  const flakyFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (failNetwork) throw new Error("ECONNRESET");
    return routeFetch(input, init);
  }) as typeof fetch;

  const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-net-"));
  try {
    const cfg2 = loadAgentConfig({
      overrides: {
        stateDir: tmpDir2,
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
      },
    });
    const agent2 = new UltronLocalAgent(cfg2, {
      fetchImpl: flakyFetch,
      logger: new AgentLogger({ silent: true }),
    });
    const errRes = await agent2.runOnce();
    assert.ok(errRes.nextWaitMs >= 10_000);

    // Network recovers
    failNetwork = false;
    const recRes = await agent2.runOnce();
    assert.equal(recRes.nextWaitMs, cfg2.idlePollMs);

    // 4. Emergency stop halts polling and notifies cloud
    await agent2.triggerEmergencyStop("TEST_EMERGENCY_STOP", "cli");
    assert.ok(store.getStr(KILL_KEY)?.startsWith("TEST_EMERGENCY_STOP"));
    const haltedRes = await agent2.runOnce();
    assert.equal(haltedRes.nextWaitMs, 5_000);
  } finally {
    fs.rmSync(tmpDir2, { recursive: true, force: true });
  }
});

test("Phase 3 Desktop Bridge: enforces app allowlist, blocked hotkeys, restricted windows, and reports real active window", async () => {
  const logger = new AgentLogger({ silent: true });
  const desktop = new DesktopEngine({ logger });
  const controller = new AbortController();

  // Blocked app launch rejected
  const badApp = await desktop.executeStep({
    step: { index: 0, kind: "desktop.launch_app", appId: "gnome-terminal" },
    signal: controller.signal,
  });
  assert.equal(badApp.outcome.verified, false);
  assert.equal(badApp.outcome.reason, "APP_NOT_ALLOWLISTED");

  // Blocked hotkey rejected
  const badHotkey = await desktop.executeStep({
    step: { index: 1, kind: "desktop.hotkey", keyCombo: "ctrl+alt+t" },
    signal: controller.signal,
  });
  assert.equal(badHotkey.outcome.verified, false);
  assert.equal(badHotkey.outcome.reason, "BLOCKED_HOTKEY");

  // Restricted window focus rejected
  const badFocus = await desktop.executeStep({
    step: { index: 2, kind: "desktop.focus_window", windowTitle: "Bitwarden Vault" },
    signal: controller.signal,
  });
  assert.equal(badFocus.outcome.verified, false);
  assert.equal(badFocus.outcome.reason, "RESTRICTED_OR_EMPTY_WINDOW");

  // Harmless wait & window listing execute cleanly via real Python bridge
  const waitRes = await desktop.executeStep({
    step: { index: 3, kind: "desktop.wait", waitMs: 25 },
    signal: controller.signal,
  });
  assert.equal(waitRes.outcome.verified, true);

  const listRes = await desktop.executeStep({
    step: { index: 4, kind: "desktop.list_windows" },
    signal: controller.signal,
  });
  assert.equal(listRes.outcome.verified, true);
});

test("Phase 3 Browser Engine & Security: sanitizes extracted excerpts and blocks restricted URLs", async () => {
  const sanitized = sanitizeExtractedExcerpt(
    "Contact admin@example.com with Bearer secret_token_1234567890"
  );
  assert.ok(!sanitized.includes("admin@example.com"));
  assert.ok(!sanitized.includes("secret_token_1234567890"));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-browser-"));
  const logger = new AgentLogger({ silent: true });
  const engine = new BrowserEngine({
    profileDir: tmpDir,
    headless: true,
    logger,
    lookupFn: async (host) => {
      if (host === "rebind.example") return [{ address: "127.0.0.1", family: 4 }];
      return [{ address: "93.184.216.34", family: 4 }];
    },
  });

  try {
    const controller = new AbortController();
    const blockedNav = await engine.executeStep({
      step: { index: 0, kind: "browser.navigate", targetUrl: "http://127.0.0.1:3000" },
      approvedOrigins: ["https://example.com"],
      sensitivity: "public",
      readOnlyAuthOrigins: [],
      signal: controller.signal,
    });
    assert.equal(blockedNav.outcome.verified, false);
    assert.equal(blockedNav.outcome.reason, "ONLY_HTTPS_ALLOWED");
  } finally {
    await engine.close().catch(() => undefined);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Phase 3 Executor: cancels mid-task on emergency stop and reports outcome_unknown for interrupted side effects", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-exec-"));
  try {
    const cfg = loadAgentConfig({
      overrides: {
        stateDir: tmpDir,
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
      },
    });
    const latch = new LocalStopLatch(cfg.stopStatePath);
    const reports: Array<{ nextStatus: string; abortCode?: string }> = [];
    const mockClient = {
      async renewLease() {
        return { status: 200, data: { ok: true } };
      },
      async reportProgress(params: { nextStatus: string; abortCode?: string }) {
        reports.push(params);
        return { status: 200, data: { ok: true } };
      },
    } as unknown as AgentHttpClient;

    const fakeDesktop = {
      async executeStep() {
        // Trigger emergency stop during side-effecting step
        latch.triggerStop({ reason: "LOCAL_HOTKEY_CTRL_ALT_SHIFT_X", source: "hotkey" });
        return {
          outcome: {
            stepIndex: 0,
            kind: "desktop.click" as const,
            verified: false,
            reason: "ABORTED_BY_EMERGENCY_STOP",
          },
        };
      },
    } as unknown as DesktopEngine;

    const executor = new TaskExecutor({
      config: cfg,
      client: mockClient,
      browser: new BrowserEngine({ profileDir: tmpDir, logger: new AgentLogger({ silent: true }) }),
      desktop: fakeDesktop,
      stopLatch: latch,
      logger: new AgentLogger({ silent: true }),
    });

    const midStopNow = Date.now();
    const midStopExp = midStopNow + 60_000;
    const midStopSigned = signApprovalPayload({
      payload: {
        v: 1,
        taskId: "cu-stop-mid-1",
        riskTier: "high",
        sensitivity: "public",
        target: "desktop",
        expiresAt: midStopExp,
        steps: [{ index: 0, kind: "desktop.click", x: 100, y: 100 }],
      },
      approvalPrivateKey: TEST_ED25519.privateKey,
    });

    const summary = await executor.executeTask({
      meta: {
        taskId: "cu-stop-mid-1",
        status: "leased",
        riskTier: "high",
        sensitivity: "public",
        target: "desktop",
        createdAt: midStopNow,
        expiresAt: midStopExp,
        attempts: 1,
        maxAttempts: 1,
        leaseId: "lease-mid-1",
        leaseExpiresAt: midStopNow + 45_000,
        claimedBy: "mint-1",
        currentStepIndex: 0,
        totalSteps: 1,
        approvalHash: midStopSigned.approvalHash,
        approvalScope: "explicit_high",
        approvedAt: midStopNow,
        abortCode: "",
        updatedAt: midStopNow,
      },
      payload: {
        summary: "Mid-step stop test",
        steps: [{ index: 0, kind: "desktop.click", x: 100, y: 100 }],
        approvalSignature: midStopSigned.approvalSignature,
      },
    });

    assert.equal(summary.finalStatus, "outcome_unknown");
    assert.equal(reports.at(-1)?.nextStatus, "outcome_unknown");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Remediation #1, #2, #3, #9, #10: Browser popup/new-tab, screenshot privacy, password inputs, and socket IP checks fail closed", async () => {
  const publicLookup = async (host: string) => {
    if (host === "rebind.example") return [{ address: "127.0.0.1", family: 4 }];
    return [{ address: "93.184.216.34", family: 4 }];
  };
  const policyScope = {
    approvedOrigins: ["https://example.com"],
    sensitivity: "public" as const,
    readOnlyAuthOrigins: [],
  };

  // #1: Popup / target=_blank main-frame navigation to unapproved public HTTPS origin is blocked
  const popupUnapproved = await evaluateBrowserNavigationRequest({
    url: "https://evil.example.org/phish",
    isNavigation: true,
    isMainFrame: true,
    policyScope,
    lookupFn: publicLookup,
  });
  assert.equal(popupUnapproved.allowed, false);
  assert.equal(popupUnapproved.reason, "ORIGIN_MISMATCH_TRANSFER_BLOCKED");

  // #1: Popup / redirect to localhost or private IP is blocked
  const popupLocalhost = await evaluateBrowserNavigationRequest({
    url: "http://localhost:3000/admin",
    isNavigation: true,
    isMainFrame: true,
    policyScope,
    lookupFn: publicLookup,
  });
  assert.equal(popupLocalhost.allowed, false);
  assert.equal(popupLocalhost.reason, "ONLY_HTTPS_ALLOWED");

  const popupRebind = await evaluateBrowserNavigationRequest({
    url: "https://rebind.example/",
    isNavigation: true,
    isMainFrame: true,
    policyScope,
    lookupFn: publicLookup,
  });
  assert.equal(popupRebind.allowed, false);
  assert.equal(popupRebind.reason, "DNS_REBINDING_PRIVATE_IP_BLOCKED");

  // Approved origin navigation is allowed
  const approvedNav = await evaluateBrowserNavigationRequest({
    url: "https://example.com/docs",
    isNavigation: true,
    isMainFrame: true,
    policyScope,
    lookupFn: publicLookup,
  });
  assert.equal(approvedNav.allowed, true);

  // #2: Browser screenshot privacy refuses sensitive URLs, visible password/OTP fields, and DOM errors
  for (const pathSeg of ["login", "auth", "oauth", "password", "otp", "billing", "checkout", "payment"]) {
    const res = inspectPageForScreenshotPrivacy({
      pageUrl: `https://example.com/${pathSeg}`,
      hasVisiblePasswordOrOtpInput: false,
      domAccessible: true,
    });
    assert.equal(res.allowed, false);
    assert.equal(res.reason, "AUTH_OR_PAYMENT_PATH_REFUSED");
  }
  const pwdVisible = inspectPageForScreenshotPrivacy({
    pageUrl: "https://example.com/account",
    hasVisiblePasswordOrOtpInput: true,
    domAccessible: true,
  });
  assert.equal(pwdVisible.allowed, false);
  assert.equal(pwdVisible.reason, "SENSITIVE_INPUT_VISIBLE_REFUSED");

  const domFailed = inspectPageForScreenshotPrivacy({
    pageUrl: "https://example.com/docs",
    hasVisiblePasswordOrOtpInput: false,
    domAccessible: false,
  });
  assert.equal(domFailed.allowed, false);
  assert.equal(domFailed.reason, "DOM_UNVERIFIABLE_REFUSED");

  // #3: Password field protection rejects type=password, password autocomplete, and inspection failure
  assert.equal(
    validateInputElementForTyping({ typeAttr: "password", autocompleteAttr: null }).allowed,
    false
  );
  assert.equal(
    validateInputElementForTyping({ typeAttr: "text", autocompleteAttr: "current-password" }).allowed,
    false
  );
  assert.equal(
    validateInputElementForTyping({ typeAttr: "text", autocompleteAttr: "one-time-code" }).allowed,
    false
  );
  assert.equal(
    validateInputElementForTyping({ typeAttr: null, autocompleteAttr: null, inspectionFailed: true }).allowed,
    false
  );
  assert.equal(
    validateInputElementForTyping({ typeAttr: "search", autocompleteAttr: "off" }).allowed,
    true
  );

  // #10: Socket IP check blocks private/restricted IPs
  assert.equal(verifySocketIpAddress("127.0.0.1").allowed, false);
  assert.equal(verifySocketIpAddress("10.0.0.5").allowed, false);
  assert.equal(verifySocketIpAddress("169.254.169.254").allowed, false);
  assert.equal(verifySocketIpAddress("::1").allowed, false);
  assert.equal(verifySocketIpAddress("93.184.216.34").allowed, true);
});

test("Remediation #4: desktop.screenshot fails closed when active window title is empty/unavailable", () => {
  const bridgePath = path.resolve(process.cwd(), "agent/desktop_bridge.py");
  const proc = spawnSync("python3", [bridgePath], {
    input: JSON.stringify({
      step: { index: 0, kind: "desktop.screenshot" },
      allowScreenshots: true,
    }),
    env: { ...process.env, DISPLAY: "" },
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.equal(proc.status, 0);
  const parsed = JSON.parse(proc.stdout.trim()) as {
    ok: boolean;
    verified: boolean;
    screenshotRefused?: boolean;
    reason?: string;
  };
  assert.equal(parsed.ok, false);
  assert.equal(parsed.verified, false);
  assert.equal(parsed.screenshotRefused, true);
  assert.equal(parsed.reason, "WINDOW_TITLE_UNAVAILABLE_REFUSED");
});

test("Remediation #5: AI proposal validator preserves all 8 new Phase 3 actions and rejects arbitrary actions", () => {
  const browserRes = validateChatReplyPayload({
    reply: "Running browser workflow.",
    spokenReply: "Running browser workflow.",
    computerProposal: {
      target: "browser",
      riskTier: "medium",
      sensitivity: "public",
      summary: "Launch, navigate, extract, back, forward, close",
      steps: [
        { index: 0, kind: "browser.launch" },
        { index: 1, kind: "browser.navigate", targetUrl: "https://example.com" },
        { index: 2, kind: "browser.extract" },
        { index: 3, kind: "browser.back" },
        { index: 4, kind: "browser.forward" },
        { index: 5, kind: "browser.close" },
      ],
    },
  });
  assert.ok(browserRes.computerProposal);
  assert.equal(browserRes.computerProposal?.steps.length, 6);

  const desktopRes = validateChatReplyPayload({
    reply: "Running desktop workflow.",
    spokenReply: "Running desktop workflow.",
    computerProposal: {
      target: "desktop",
      riskTier: "high",
      sensitivity: "public",
      summary: "Launch app, wait, type",
      steps: [
        { index: 0, kind: "desktop.launch_allowed_app", appId: "libreoffice" },
        { index: 1, kind: "desktop.wait", waitMs: 500 },
        { index: 2, kind: "desktop.type", text: "Hello" },
      ],
    },
  });
  assert.ok(desktopRes.computerProposal);
  assert.equal(desktopRes.computerProposal?.steps.length, 3);
  assert.equal(desktopRes.computerProposal?.riskTier, "high");

  const arbitraryRejected = validateChatReplyPayload({
    reply: "Blocked.",
    spokenReply: "Blocked.",
    computerProposal: {
      target: "desktop",
      riskTier: "low",
      sensitivity: "public",
      summary: "Arbitrary shell",
      steps: [{ index: 0, kind: "desktop.shell", text: "rm -rf /" }],
    },
  });
  assert.equal(arbitraryRejected.computerProposal, null);
});

test("Remediation #6 & #7: hotkey failure fails closed and single-instance PID lock prevents duplicates", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-lock-"));
  try {
    const pidPath = path.join(tmpDir, "agent.pid");

    // #7: Acquire lock and reject duplicate live PID
    acquirePidLock(pidPath, process.pid);
    assert.throws(() => acquirePidLock(pidPath, process.pid + 1), /already running/);

    // Another PID cannot release our lock
    releasePidLock(pidPath, process.pid + 1);
    assert.equal(fs.existsSync(pidPath), true);

    // Own PID releases cleanly
    releasePidLock(pidPath, process.pid);
    assert.equal(fs.existsSync(pidPath), false);

    // Stale dead PID lock is recovered safely
    fs.writeFileSync(pidPath, "9999999");
    acquirePidLock(pidPath, process.pid);
    assert.equal(fs.readFileSync(pidPath, "utf8").trim(), String(process.pid));
    releasePidLock(pidPath, process.pid);

    // #6: Hotkey failure (e.g. X11 BadAccess / missing script) fails closed when requireHotkey=true
    const cfg = loadAgentConfig({
      overrides: {
        stateDir: tmpDir,
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
      },
    });
    let polledAfterHotkeyFail = false;
    const agent = new UltronLocalAgent(cfg, {
      requireHotkey: true,
      hotkeyScriptPath: path.join(tmpDir, "missing-hotkey.py"),
      logger: new AgentLogger({ silent: true }),
      fetchImpl: (async () => {
        polledAfterHotkeyFail = true;
        return new Response(JSON.stringify({ task: null }), { status: 200 });
      }) as typeof fetch,
    });

    // Trigger start() briefly and immediately shut down after first loop tick
    const startPromise = agent.start();
    await new Promise((r) => setTimeout(r, 150));
    await agent.shutdown();
    await startPromise;

    assert.equal(polledAfterHotkeyFail, false);
    const statusJson = JSON.parse(
      fs.readFileSync(cfg.statusFilePath, "utf8")
    ) as { hotkeyStatus: string; localStopActive: boolean; lastError: string };
    assert.equal(statusJson.hotkeyStatus, "unavailable");
    assert.equal(statusJson.localStopActive, true);
    assert.ok(statusJson.lastError.includes("HOTKEY_SCRIPT_MISSING"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Remediation #8: lease loss immediately aborts in-flight task and reports outcome_unknown", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-p3-lease-"));
  try {
    const cfg = loadAgentConfig({
      overrides: {
        stateDir: tmpDir,
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
        leaseRenewIntervalMs: 30,
      },
    });
    const latch = new LocalStopLatch(cfg.stopStatePath);
    const reports: Array<{ nextStatus: string; abortCode?: string }> = [];
    const mockClient = {
      async renewLease() {
        return { status: 409, data: { ok: false, code: "LEASE_CONFLICT" } };
      },
      async reportProgress(params: { nextStatus: string; abortCode?: string }) {
        reports.push(params);
        return { status: 200, data: { ok: true } };
      },
    } as unknown as AgentHttpClient;

    let step2Started = false;
    const slowDesktop = {
      async executeStep(params: { step: ComputerStep; signal: AbortSignal }) {
        if (params.step.index === 1) step2Started = true;
        await new Promise<void>((resolve) => {
          if (params.signal.aborted) return resolve();
          params.signal.addEventListener("abort", () => resolve(), { once: true });
          setTimeout(resolve, 2000);
        });
        return {
          outcome: {
            stepIndex: params.step.index,
            kind: params.step.kind,
            verified: false,
            reason: "ABORTED_BY_LEASE_LOSS",
          },
        };
      },
    } as unknown as DesktopEngine;

    const executor = new TaskExecutor({
      config: cfg,
      client: mockClient,
      browser: new BrowserEngine({ profileDir: tmpDir, logger: new AgentLogger({ silent: true }) }),
      desktop: slowDesktop,
      stopLatch: latch,
      logger: new AgentLogger({ silent: true }),
    });

    const leaseLossNow = Date.now();
    const leaseLossExp = leaseLossNow + 60_000;
    const leaseLossSigned = signApprovalPayload({
      payload: {
        v: 1,
        taskId: "cu-lease-loss-1",
        riskTier: "high",
        sensitivity: "public",
        target: "desktop",
        expiresAt: leaseLossExp,
        steps: [
          { index: 0, kind: "desktop.click", x: 50, y: 50 },
          { index: 1, kind: "desktop.wait", waitMs: 50 },
        ],
      },
      approvalPrivateKey: TEST_ED25519.privateKey,
    });

    const summary = await executor.executeTask({
      meta: {
        taskId: "cu-lease-loss-1",
        status: "leased",
        riskTier: "high",
        sensitivity: "public",
        target: "desktop",
        createdAt: leaseLossNow,
        expiresAt: leaseLossExp,
        attempts: 1,
        maxAttempts: 1,
        leaseId: "lease-loss-1",
        leaseExpiresAt: leaseLossNow + 45_000,
        claimedBy: "mint-1",
        currentStepIndex: 0,
        totalSteps: 2,
        approvalHash: leaseLossSigned.approvalHash,
        approvalScope: "explicit_high",
        approvedAt: leaseLossNow,
        abortCode: "",
        updatedAt: leaseLossNow,
      },
      payload: {
        summary: "Lease loss mid-step",
        steps: [
          { index: 0, kind: "desktop.click", x: 50, y: 50 },
          { index: 1, kind: "desktop.wait", waitMs: 50 },
        ],
        approvalSignature: leaseLossSigned.approvalSignature,
      },
    });

    assert.equal(step2Started, false);
    assert.equal(summary.finalStatus, "outcome_unknown");
    assert.equal(summary.abortCode, "LEASE_LOST_DURING_EXECUTION");
    assert.equal(reports.at(-1)?.nextStatus, "outcome_unknown");
    // Local emergency stop latch must NOT stay permanently latched on lease conflict
    assert.equal(latch.isStopped(), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Python interpreter resolver: honors ULTRON_PYTHON_BIN, detects venv python, and falls back to python3", () => {
  // 1. ULTRON_PYTHON_BIN takes top priority
  const envResolved = resolvePythonInterpreter({
    env: { ULTRON_PYTHON_BIN: "/custom/python3.12" },
    stateDir: "/home/test/.ultron-agent",
    existsFn: () => true,
  });
  assert.equal(envResolved.pythonBin, "/custom/python3.12");
  assert.equal(envResolved.source, "env");
  assert.equal(
    formatPythonPipHint("pyautogui", envResolved),
    "/custom/python3.12 -m pip install pyautogui"
  );

  // 2. Detects <stateDir>/venv/bin/python when ULTRON_PYTHON_BIN is unset
  const venvResolved = resolvePythonInterpreter({
    env: {},
    stateDir: "/home/test/.ultron-agent",
    existsFn: (p) => p === "/home/test/.ultron-agent/venv/bin/python",
  });
  assert.equal(venvResolved.pythonBin, "/home/test/.ultron-agent/venv/bin/python");
  assert.equal(venvResolved.source, "venv");
  assert.equal(
    formatPythonPipHint("pyautogui", venvResolved),
    "/home/test/.ultron-agent/venv/bin/python -m pip install pyautogui"
  );

  // 3. Falls back to system python3 when neither env nor venv exists
  const sysResolved = resolvePythonInterpreter({
    env: {},
    stateDir: "/home/test/.ultron-agent",
    existsFn: () => false,
  });
  assert.equal(sysResolved.pythonBin, "python3");
  assert.equal(sysResolved.source, "system");
  assert.equal(
    formatPythonPipHint("pyautogui", sysResolved),
    "python3 -m pip install pyautogui"
  );
});

test("Emergency stop remediation #1: delayed hotkey startup blocks polling until ready; timeout and early exit fail closed", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-es-hotkey-"));
  try {
    // 1. Delayed hotkey_ready: no polls occur before hotkey_ready is emitted
    const delayedScript = path.join(tmpDir, "delayed_hotkey.py");
    fs.writeFileSync(
      delayedScript,
      [
        "import json, time, sys",
        "time.sleep(0.18)",
        "print(json.dumps({'event': 'hotkey_ready', 'combo': 'Ctrl+Alt+Shift+X'}), flush=True)",
        "time.sleep(2.0)",
      ].join("\n")
    );
    const cfg1 = loadAgentConfig({
      overrides: {
        stateDir: tmpDir,
        backendUrl: "https://ultron.example",
        agentToken: AGENT_TOKEN,
        idlePollMs: 15_000,
      },
    });
    const pollTimestamps: number[] = [];
    const startTs = Date.now();
    const agent1 = new UltronLocalAgent(cfg1, {
      requireHotkey: true,
      hotkeyScriptPath: delayedScript,
      hotkeyStartupTimeoutMs: 2_000,
      logger: new AgentLogger({ silent: true }),
      fetchImpl: (async () => {
        pollTimestamps.push(Date.now());
        return new Response(JSON.stringify({ task: null }), { status: 200 });
      }) as typeof fetch,
    });

    const p1 = agent1.start();
    // Before 180ms ready handshake, zero polls may happen
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(pollTimestamps.length, 0);

    // After ready handshake (allowing Python process spawn time), polling starts
    const deadline = Date.now() + 2_500;
    while (pollTimestamps.length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 25));
    }
    await agent1.shutdown();
    await p1;

    assert.ok(pollTimestamps.length >= 1);
    assert.ok(pollTimestamps[0] - startTs >= 150);

    // 2. Startup timeout fails closed and never polls
    const hangScript = path.join(tmpDir, "hang_hotkey.py");
    fs.writeFileSync(hangScript, "import time\ntime.sleep(5.0)\n");
    const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-es-timeout-"));
    try {
      const cfg2 = loadAgentConfig({
        overrides: {
          stateDir: tmpDir2,
          backendUrl: "https://ultron.example",
          agentToken: AGENT_TOKEN,
        },
      });
      let polledOnTimeout = false;
      const agent2 = new UltronLocalAgent(cfg2, {
        requireHotkey: true,
        hotkeyScriptPath: hangScript,
        hotkeyStartupTimeoutMs: 80,
        logger: new AgentLogger({ silent: true }),
        fetchImpl: (async () => {
          polledOnTimeout = true;
          return new Response(JSON.stringify({ task: null }), { status: 200 });
        }) as typeof fetch,
      });
      const p2 = agent2.start();
      await new Promise((r) => setTimeout(r, 220));
      await agent2.shutdown();
      await p2;

      assert.equal(polledOnTimeout, false);
      const st2 = JSON.parse(fs.readFileSync(cfg2.statusFilePath, "utf8")) as {
        hotkeyStatus: string;
        localStopActive: boolean;
        lastError: string;
      };
      assert.equal(st2.hotkeyStatus, "unavailable");
      assert.equal(st2.localStopActive, true);
      assert.ok(st2.lastError.includes("HOTKEY_STARTUP_TIMEOUT"));
    } finally {
      fs.rmSync(tmpDir2, { recursive: true, force: true });
    }

    // 3. Process early non-zero exit fails closed and never polls
    const exitScript = path.join(tmpDir, "exit_hotkey.py");
    fs.writeFileSync(exitScript, "import sys\nsys.exit(1)\n");
    const tmpDir3 = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-es-exit-"));
    try {
      const cfg3 = loadAgentConfig({
        overrides: {
          stateDir: tmpDir3,
          backendUrl: "https://ultron.example",
          agentToken: AGENT_TOKEN,
        },
      });
      let polledOnExit = false;
      const agent3 = new UltronLocalAgent(cfg3, {
        requireHotkey: true,
        hotkeyScriptPath: exitScript,
        hotkeyStartupTimeoutMs: 1_000,
        logger: new AgentLogger({ silent: true }),
        fetchImpl: (async () => {
          polledOnExit = true;
          return new Response(JSON.stringify({ task: null }), { status: 200 });
        }) as typeof fetch,
      });
      const p3 = agent3.start();
      await new Promise((r) => setTimeout(r, 200));
      await agent3.shutdown();
      await p3;

      assert.equal(polledOnExit, false);
      const st3 = JSON.parse(fs.readFileSync(cfg3.statusFilePath, "utf8")) as {
        hotkeyStatus: string;
        localStopActive: boolean;
      };
      assert.equal(st3.hotkeyStatus, "unavailable");
      assert.equal(st3.localStopActive, true);
    } finally {
      fs.rmSync(tmpDir3, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Emergency stop remediation #2: in-flight browser operation aborts immediately and deduplicates context close", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-es-browser-"));
  try {
    let closeCalls = 0;
    let rejectGoto: ((err: Error) => void) | null = null;

    const fakeContext = {
      async close() {
        closeCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        if (rejectGoto) {
          rejectGoto(new Error("Target page, context or browser has been closed"));
        }
      },
    };
    const fakePage = {
      isClosed: () => false,
      url: () => "https://example.com",
      goto: () =>
        new Promise((_resolve, reject) => {
          rejectGoto = reject;
        }),
    };

    const engine = new BrowserEngine({
      profileDir: tmpDir,
      logger: new AgentLogger({ silent: true }),
      lookupFn: async () => [{ address: "93.184.216.34", family: 4 }],
    });

    // Inject controlled fake context/page so we test BrowserEngine abort wiring without needing a live browser
    (engine as unknown as { context: unknown; page: unknown }).context = fakeContext;
    (engine as unknown as { context: unknown; page: unknown }).page = fakePage;

    const controller = new AbortController();
    const stepPromise = engine.executeStep({
      step: { index: 0, kind: "browser.navigate", targetUrl: "https://example.com" },
      approvedOrigins: ["https://example.com"],
      sensitivity: "public",
      readOnlyAuthOrigins: [],
      signal: controller.signal,
    });

    await new Promise((r) => setTimeout(r, 30));
    controller.abort("LOCAL_EMERGENCY_STOP");

    // Trigger duplicate concurrent close() calls — must deduplicate to 1 actual context.close()
    await Promise.all([stepPromise, engine.close(), engine.close()]);
    const stepRes = await stepPromise;

    assert.equal(closeCalls, 1);
    assert.equal(stepRes.outcome.verified, false);
    assert.equal(stepRes.outcome.reason, "ABORTED_BY_EMERGENCY_STOP");

    // Subsequent browser step with aborted signal is rejected immediately
    const postAbort = await engine.executeStep({
      step: { index: 1, kind: "browser.screenshot" },
      approvedOrigins: ["https://example.com"],
      sensitivity: "public",
      readOnlyAuthOrigins: [],
      signal: controller.signal,
    });
    assert.equal(postAbort.outcome.verified, false);
    assert.equal(postAbort.outcome.reason, "CANCELLED_BEFORE_STEP");
    assert.equal(closeCalls, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Emergency stop remediation #3 & #4: UI status view accurately reflects hotkey states, expired heartbeat, and persistent offline stop", () => {
  const now = 1_765_000_000_000;

  // 1. Hotkey STARTING (never displays ACTIVE before hotkey_ready)
  const startingView = deriveAgentStatusView({
    killSwitch: null,
    activeTaskId: null,
    taskMeta: null,
    fetchedAt: now,
    heartbeat: {
      agentId: "mint-1",
      lastSeenAt: now - 2_000,
      state: "ready",
      localStopActive: false,
      hotkeyStatus: "starting",
      browserOpen: false,
    },
  });
  assert.equal(startingView.hotkeyLabel, "STARTING");
  assert.equal(startingView.connected, true);

  // 2. Hotkey ACTIVE
  const activeView = deriveAgentStatusView({
    killSwitch: null,
    activeTaskId: null,
    taskMeta: null,
    fetchedAt: now,
    heartbeat: {
      agentId: "mint-1",
      lastSeenAt: now - 2_000,
      state: "ready",
      localStopActive: false,
      hotkeyStatus: "armed",
      browserOpen: false,
    },
  });
  assert.equal(activeView.hotkeyLabel, "ACTIVE");
  assert.equal(activeView.stopActive, false);

  // 3. Hotkey UNAVAILABLE with failure reason
  const unavailableView = deriveAgentStatusView({
    killSwitch: null,
    activeTaskId: null,
    taskMeta: null,
    fetchedAt: now,
    heartbeat: {
      agentId: "mint-1",
      lastSeenAt: now - 2_000,
      state: "halted_local",
      localStopActive: true,
      hotkeyStatus: "unavailable",
      lastError: "Emergency stop hotkey unavailable: X11_GRAB_FAILED_BAD_ACCESS",
      browserOpen: false,
    },
  });
  assert.equal(unavailableView.hotkeyLabel, "UNAVAILABLE");
  assert.ok(unavailableView.hotkeyReason?.includes("X11_GRAB_FAILED_BAD_ACCESS"));
  assert.equal(unavailableView.stopActive, true);

  // 4. Expired heartbeat must NEVER look connected or healthy
  const expiredView = deriveAgentStatusView({
    killSwitch: null,
    activeTaskId: null,
    taskMeta: null,
    fetchedAt: now,
    heartbeat: {
      agentId: "mint-1",
      lastSeenAt: now - 120_000,
      state: "ready",
      localStopActive: false,
      hotkeyStatus: "armed",
      browserOpen: false,
    },
  });
  assert.equal(expiredView.connected, false);
  assert.equal(expiredView.heartbeatExpired, true);
  assert.equal(expiredView.primaryLabel, "DISCONNECTED (EXPIRED)");
  assert.equal(expiredView.executionStatus, "disconnected (heartbeat expired)");

  // 5. Offline local stop with expired heartbeat AND cloud-unconfirmed stop remains EMERGENCY STOPPED
  const offlineStoppedView = deriveAgentStatusView({
    killSwitch: null,
    activeTaskId: null,
    taskMeta: null,
    fetchedAt: now,
    persistedLocalStop: true,
    heartbeat: {
      agentId: "mint-1",
      lastSeenAt: now - 180_000,
      state: "halted_local",
      localStopActive: true,
      stopReason: "LOCAL_HOTKEY_CTRL_ALT_SHIFT_X",
      hotkeyStatus: "armed",
      browserOpen: false,
    },
  });
  assert.equal(offlineStoppedView.connected, false);
  assert.equal(offlineStoppedView.stopActive, true);
  assert.equal(offlineStoppedView.localStopActive, true);
  assert.equal(offlineStoppedView.cloudStopActive, false);
  assert.equal(offlineStoppedView.primaryLabel, "EMERGENCY STOPPED (OFFLINE)");
  assert.equal(
    offlineStoppedView.stopScopeSummary,
    "Local Stop: ACTIVE | Cloud Stop: UNCONFIRMED (offline)"
  );
  assert.equal(offlineStoppedView.executionStatus, "halted (heartbeat expired)");

  // 6. Cloud-unconfirmed local stop even after Redis heartbeat TTL (heartbeat === null)
  const postTtlLocalStop = deriveAgentStatusView({
    killSwitch: null,
    activeTaskId: null,
    taskMeta: null,
    fetchedAt: now,
    persistedLocalStop: true,
    heartbeat: null,
  });
  assert.equal(postTtlLocalStop.stopActive, true);
  assert.equal(postTtlLocalStop.primaryLabel, "EMERGENCY STOPPED (OFFLINE)");
  assert.equal(
    postTtlLocalStop.stopScopeSummary,
    "Local Stop: ACTIVE | Cloud Stop: UNCONFIRMED (offline)"
  );
});

test("Preview/Production Redis isolation: ULTRON_CU_KEY_PREFIX isolates queues/stops/nonces while sharing monthly budget", async () => {
  // 1. Default Production prefix preserves exact existing key names
  const prodKeys = getComputerKeys();
  assert.equal(prodKeys.prefix, "ultron:cu");
  assert.equal(prodKeys.queueKey, "ultron:cu:queue");
  assert.equal(prodKeys.headKey, "ultron:cu:head");
  assert.equal(prodKeys.activeKey, "ultron:cu:active");
  assert.equal(prodKeys.killKey, "ultron:cu:kill");
  assert.equal(prodKeys.heartbeatKey, "ultron:cu:heartbeat");
  assert.equal(prodKeys.stopGenKey, "ultron:cu:stop_gen");
  assert.equal(prodKeys.metaKey("t1"), "ultron:cu:meta:t1");
  assert.equal(prodKeys.payloadKey("t1"), "ultron:cu:payload:t1");
  assert.equal(prodKeys.resultKey("t1"), "ultron:cu:result:t1");
  assert.equal(prodKeys.screenshotKey("t1"), "ultron:cu:shot:t1");
  assert.equal(prodKeys.proposalUsedKey("p1"), "ultron:cu:proposal_used:p1");
  assert.equal(prodKeys.nonceKey("n1"), "ultron:cu:nonce:n1");

  // 2. Preview prefix isolates every queue/stop/heartbeat/proposal/nonce key
  const previewKeys = getComputerKeys("ultron:cu:preview");
  assert.equal(previewKeys.queueKey, "ultron:cu:preview:queue");
  assert.equal(previewKeys.killKey, "ultron:cu:preview:kill");
  assert.equal(previewKeys.heartbeatKey, "ultron:cu:preview:heartbeat");
  assert.equal(previewKeys.proposalUsedKey("p1"), "ultron:cu:preview:proposal_used:p1");
  assert.equal(previewKeys.nonceKey("n1"), "ultron:cu:preview:nonce:n1");

  // 3. Invalid / unsafe / colliding prefixes are rejected
  for (const bad of [
    "",
    "  ",
    "ab",
    "a".repeat(60),
    "ultron::cu",
    "ultron:cu:",
    "ultron:cu*",
    "ultron:cu/bad",
    "ultron:cu:usage",
    "ultron:cu:usage:2026",
  ]) {
    assert.throws(() => validateComputerKeyPrefix(bad));
  }

  // Vercel Preview fails closed if ULTRON_CU_KEY_PREFIX is unset or set to 'ultron:cu'
  assert.throws(() => getComputerKeyPrefix(undefined, { VERCEL_ENV: "preview" }));
  assert.throws(() =>
    getComputerKeyPrefix(undefined, {
      VERCEL_ENV: "preview",
      ULTRON_CU_KEY_PREFIX: "ultron:cu",
    })
  );
  assert.equal(
    getComputerKeyPrefix(undefined, {
      VERCEL_ENV: "preview",
      ULTRON_CU_KEY_PREFIX: "ultron:cu:preview",
    }),
    "ultron:cu:preview"
  );

  // 4. Missing Preview credentials fail closed
  const missingCreds = validatePreviewRequiredSecrets({ VERCEL_ENV: "preview" });
  assert.equal(missingCreds.ok, false);
  assert.ok(missingCreds.missing.includes("ULTRON_CU_KEY_PREFIX"));
  assert.ok(missingCreds.missing.includes("ULTRON_AGENT_TOKEN"));
  assert.ok(missingCreds.missing.includes("ULTRON_AGENT_APPROVAL_SECRET"));
  assert.ok(missingCreds.missing.includes("ULTRON_APPROVAL_PRIVATE_KEY"));

  // 5. Shared Redis database: Preview and Production tasks/stops/nonces never cross-contaminate,
  //    while monthly usage counter (ultron:cu:usage:<YYYY-MM>) stays globally shared!
  const now = Date.now();
  const sharedStore = new Phase3MockRedisStore(() => now);
  const sharedRedis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: sharedStore.makeFetch(),
  });

  const enqPreview = await enqueueApprovedComputerTask({
    summary: "Preview isolated task",
    target: "desktop",
    riskTier: "low",
    sensitivity: "public",
    approvalScope: "autonomous_read",
    steps: [{ index: 0, kind: "desktop.wait", waitMs: 10 }],
    proposalId: "prop-preview-iso-1",
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis: sharedRedis,
    keyPrefix: "ultron:cu:preview",
  });
  assert.ok(enqPreview.taskId);

  // Proposal replay protection blocks duplicate enqueue in Preview
  await assert.rejects(
    () =>
      enqueueApprovedComputerTask({
        summary: "Preview isolated task",
        target: "desktop",
        riskTier: "low",
        sensitivity: "public",
        approvalScope: "autonomous_read",
        steps: [{ index: 0, kind: "desktop.wait", waitMs: 10 }],
        proposalId: "prop-preview-iso-1",
        nowMs: now,
        approvalSecret: APPROVAL_SECRET,
        vaultSecret: VAULT_SECRET,
        redis: sharedRedis,
        keyPrefix: "ultron:cu:preview",
      }),
    (err: unknown) =>
      err instanceof EnqueueRejectedError && err.code === "PROPOSAL_TOKEN_REPLAYED"
  );

  // Production poll against the exact same Redis sees NOTHING
  const prodPoll = await pollAndClaimNextTask({
    agentId: "prod-agent",
    sweepQueue: true,
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis: sharedRedis,
    keyPrefix: "ultron:cu",
  });
  assert.equal(prodPoll.task, null);

  // Preview poll claims, renews lease, and completes the Preview task
  const previewPoll = await pollAndClaimNextTask({
    agentId: "preview-agent",
    sweepQueue: true,
    nowMs: now,
    approvalSecret: APPROVAL_SECRET,
    vaultSecret: VAULT_SECRET,
    redis: sharedRedis,
    keyPrefix: "ultron:cu:preview",
  });
  assert.equal(previewPoll.task?.meta.taskId, enqPreview.taskId);

  const renewPreview = await renewTaskLease({
    taskId: enqPreview.taskId,
    leaseId: previewPoll.task!.meta.leaseId,
    currentStepIndex: 0,
    nowMs: now + 1000,
    redis: sharedRedis,
    keyPrefix: "ultron:cu:preview",
  });
  assert.equal(renewPreview.ok, true);

  const reportPreview = await reportTaskProgress({
    taskId: enqPreview.taskId,
    leaseId: previewPoll.task!.meta.leaseId,
    nextStatus: "completed",
    currentStepIndex: 0,
    nowMs: now + 2000,
    vaultSecret: VAULT_SECRET,
    redis: sharedRedis,
    keyPrefix: "ultron:cu:preview",
  });
  assert.equal(reportPreview.ok, true);

  // Preview emergency stop + reset does NOT stop Production
  await triggerEmergencyStop({
    reason: "PREVIEW_STOP_TEST",
    nowMs: now,
    redis: sharedRedis,
    keyPrefix: "ultron:cu:preview",
  });
  const prodStatus = await getComputerSystemStatus({
    nowMs: now,
    vaultSecret: VAULT_SECRET,
    redis: sharedRedis,
    keyPrefix: "ultron:cu",
  });
  const previewStatus = await getComputerSystemStatus({
    nowMs: now,
    vaultSecret: VAULT_SECRET,
    redis: sharedRedis,
    keyPrefix: "ultron:cu:preview",
  });
  assert.equal(prodStatus.killSwitch, null);
  assert.ok(previewStatus.killSwitch?.startsWith("PREVIEW_STOP_TEST"));

  const resetPreview = await resetEmergencyStop({
    nowMs: now + 20_000,
    redis: sharedRedis,
    keyPrefix: "ultron:cu:preview",
  });
  assert.equal(resetPreview.ok, true);

  // Nonce replay keys are isolated by prefix with valid HMAC signatures
  const previewNonce = "nonce_isolation_test_123456";
  const sig = computeAgentRequestSignature({
    token: AGENT_TOKEN,
    timestamp: String(now),
    nonce: previewNonce,
    method: "POST",
    pathname: "/api/agent/poll",
    rawBody: "{}",
  });
  const makeNonceReq = () =>
    new Request("https://preview.example/api/agent/poll", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${AGENT_TOKEN}`,
        "x-ultron-timestamp": String(now),
        "x-ultron-nonce": previewNonce,
        "x-ultron-signature": sig,
      },
    });
  const consumeWithStore = async (nonceKey: string) => {
    const res = await sharedRedis.command<string | null>([
      "SET",
      nonceKey,
      "1",
      "NX",
      "EX",
      120,
    ]);
    return res === "OK";
  };

  const previewAuth1 = await verifySignedAgentRequest({
    request: makeNonceReq(),
    rawBody: "{}",
    consumeNonce: consumeWithStore,
    override: { agentToken: AGENT_TOKEN, nowMs: now, keyPrefix: "ultron:cu:preview" },
  });
  assert.equal(previewAuth1.ok, true);
  assert.equal(sharedStore.getStr(`ultron:cu:preview:nonce:${previewNonce}`), "1");

  // Replaying the same nonce in Preview fails with 409 REPLAY_DETECTED
  const previewAuthReplay = await verifySignedAgentRequest({
    request: makeNonceReq(),
    rawBody: "{}",
    consumeNonce: consumeWithStore,
    override: { agentToken: AGENT_TOKEN, nowMs: now, keyPrefix: "ultron:cu:preview" },
  });
  assert.equal(previewAuthReplay.ok, false);
  assert.equal(previewAuthReplay.code, "REPLAY_DETECTED");

  // Missing agent token fails closed (401 AGENT_TOKEN_UNCONFIGURED)
  const missingTokenCheck = verifyAgentProxyHeaders(makeNonceReq(), {
    agentToken: null,
    agentTokenPrevious: null,
    nowMs: now,
  });
  assert.equal(missingTokenCheck.ok, false);
  assert.equal(missingTokenCheck.code, "AGENT_TOKEN_UNCONFIGURED");

  // Shared monthly usage key accumulated commands from BOTH Preview and Production
  const usageVal = Number(sharedStore.getStr(budgetUsageKey()) || "0");
  assert.ok(usageVal > 0);
});

test("INVALID_AGENT_TOKEN diagnostic logging captures safe metadata and never exposes secrets", async () => {
  const originalEnv = process.env.VERCEL_ENV;
  const originalSha = process.env.VERCEL_GIT_COMMIT_SHA;
  const originalWarn = console.warn;

  const loggedCalls: unknown[][] = [];
  console.warn = (...args: unknown[]) => {
    loggedCalls.push(args);
  };

  try {
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_SHA = "abc123def456";

    // 1. Direct helper checks across missing bearer, mismatched bearer, and previous-only mismatch
    const missingBearerDiag = buildInvalidAgentTokenDiagnostics({
      primary: "secret-primary-token-1234",
      previous: "secret-previous-token-5678",
      bearer: null,
    });
    assert.deepEqual(missingBearerDiag, {
      vercelEnv: "preview",
      primaryConfigured: true,
      previousConfigured: true,
      bearerReceived: false,
      configuredPrimaryLength: "secret-primary-token-1234".length,
      incomingBearerLength: 0,
      primaryMatched: false,
      previousMatched: false,
      vercelGitCommitSha: "abc123def456",
    });

    const mismatchDiag = buildInvalidAgentTokenDiagnostics({
      primary: "secret-primary-token-1234",
      previous: null,
      bearer: "wrong-incoming-token",
    });
    assert.deepEqual(mismatchDiag, {
      vercelEnv: "preview",
      primaryConfigured: true,
      previousConfigured: false,
      bearerReceived: true,
      configuredPrimaryLength: "secret-primary-token-1234".length,
      incomingBearerLength: "wrong-incoming-token".length,
      primaryMatched: false,
      previousMatched: false,
      vercelGitCommitSha: "abc123def456",
    });

    // 2. End-to-end verifyAgentProxyHeaders + handleAgentPoll check
    const secretPrimary = "primary-secret-value-xyz";
    const secretPrevious = "previous-secret-value-uvw";
    const wrongBearer = "wrong-bearer-value-999";
    const bypassSecret = "vercel-bypass-secret-888";
    const hmacSig = "hmac-sig-deadbeef";
    const cookieVal = "session=super-secret-cookie";
    const bodyPayload = JSON.stringify({ sensitiveBodyField: "do-not-log-me" });

    const req = new Request("https://preview.example.com/api/agent/poll", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${wrongBearer}`,
        "x-vercel-protection-bypass": bypassSecret,
        "x-ultron-agent-sig": hmacSig,
        "x-ultron-agent-ts": String(Date.now()),
        "x-ultron-agent-nonce": "nonce-diag-1",
        cookie: cookieVal,
      },
      body: bodyPayload,
    });

    const authResult = verifyAgentProxyHeaders(req, {
      agentToken: secretPrimary,
      agentTokenPrevious: secretPrevious,
    });
    assert.equal(authResult.ok, false);
    assert.equal(authResult.status, 401);
    assert.equal(authResult.code, "INVALID_AGENT_TOKEN");

    assert.equal(loggedCalls.length, 1);
    assert.equal(loggedCalls[0]?.[0], "[agent-auth-diag] INVALID_AGENT_TOKEN");
    const serializedLog = JSON.stringify(loggedCalls[0]);

    // Verify none of the sensitive values appear in the log
    for (const forbidden of [
      secretPrimary,
      secretPrevious,
      wrongBearer,
      bypassSecret,
      hmacSig,
      cookieVal,
      "do-not-log-me",
      "Authorization",
    ]) {
      assert.equal(
        serializedLog.includes(forbidden),
        false,
        `Log must not include ${forbidden}`
      );
    }

    // Verify API response does not leak diagnostic info
    const pollRes = await handleAgentPoll(
      new Request("https://preview.example.com/api/agent/poll", {
        method: "POST",
        headers: { Authorization: `Bearer ${wrongBearer}` },
        body: "{}",
      }),
      {
        redis: { set: async () => "OK" } as never,
        authOverride: {
          agentToken: secretPrimary,
          agentTokenPrevious: secretPrevious,
        },
      }
    );
    assert.equal(pollRes.status, 401);
    const pollJson = (await pollRes.json()) as Record<string, unknown>;
    assert.deepEqual(pollJson, {
      error: "Agent authentication failed.",
      code: "INVALID_AGENT_TOKEN",
    });
  } finally {
    console.warn = originalWarn;
    if (originalEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalEnv;
    if (originalSha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = originalSha;
  }
});

test("Ed25519 asymmetric approval signing, envelope validation, legacy HMAC rejection, and execution gate", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ultron-approval-ed25519-"));
  const vaultSecret = "preview-vault-secret-32-characters!";
  const now = Date.now();
  const store = new Phase3MockRedisStore(() => now);
  const redis = new UpstashComputerRedisClient({
    url: "https://upstash.example",
    token: "t",
    fetchImpl: store.makeFetch(),
  });

  // Keypair validation detects matched vs mismatched keypairs
  assert.equal(
    validateApprovalKeyPair({
      privateKeyPem: TEST_ED25519.privateKey,
      publicKeyPem: TEST_ED25519.publicKey,
    }).ok,
    true
  );
  assert.equal(
    validateApprovalKeyPair({
      privateKeyPem: TEST_ED25519.privateKey,
      publicKeyPem: WRONG_ED25519.publicKey,
    }).ok,
    false
  );

  // Config rejects private key in local config.json
  const badConfigPath = path.join(tmpDir, "bad-config.json");
  fs.writeFileSync(
    badConfigPath,
    JSON.stringify({
      backendUrl: "https://preview.example.com",
      agentToken: AGENT_TOKEN,
      approvalPrivateKey: TEST_ED25519.privateKey,
    }),
    "utf8"
  );
  assert.throws(
    () => loadAgentConfig({ configPath: badConfigPath }),
    /must NEVER contain approvalPrivateKey/
  );

  const baseConfig = loadAgentConfig({
    overrides: {
      stateDir: tmpDir,
      backendUrl: "https://preview.example.com",
      agentToken: AGENT_TOKEN,
      approvalPublicKey: TEST_ED25519.publicKey,
      approvalKeyId: "ed25519-v1",
      allowInsecureLocalDev: false,
    },
  });

  // 1 & 7 & 8: Enqueue -> Redis -> JSON transport -> Poll & Claim -> Local Ed25519 verification agrees
  const enqueued = await enqueueApprovedComputerTask({
    summary: "Open Nautilus",
    target: "desktop",
    riskTier: "medium",
    sensitivity: "public",
    approvalScope: "standard",
    steps: [{ index: 0, kind: "desktop.launch_allowed_app", appId: "nautilus" }],
    nowMs: now,
    approvalPrivateKey: TEST_ED25519.privateKey,
    approvalKeyId: "ed25519-v1",
    vaultSecret,
    redis,
  });

  const claimed = await pollAndClaimNextTask({
    agentId: "mint-desktop-1",
    sweepQueue: true,
    nowMs: now + 1000,
    approvalPublicKey: TEST_ED25519.publicKey,
    approvalKeyId: "ed25519-v1",
    vaultSecret,
    redis,
  });
  assert.ok(claimed.task, "Server should claim and deliver the task");
  assert.equal(claimed.task.payload.approvalSignature.v, 2);
  assert.equal(claimed.task.payload.approvalSignature.alg, "Ed25519");
  assert.equal(claimed.task.payload.approvalSignature.keyId, "ed25519-v1");

  // Simulate HTTP JSON serialization round-trip between Vercel route and AgentHttpClient
  const transported = JSON.parse(JSON.stringify(claimed.task)) as typeof claimed.task;

  const validLocal = await validateClaimedTaskLocally({
    task: transported,
    config: baseConfig,
    nowMs: now + 1500,
  });
  assert.equal(validLocal.valid, true);

  // 2: Wrong public key is rejected with APPROVAL_SIGNATURE_INVALID
  const wrongKeyCfg = { ...baseConfig, approvalPublicKey: WRONG_ED25519.publicKey };
  const wrongKeyRes = await validateClaimedTaskLocally({
    task: transported,
    config: wrongKeyCfg,
    nowMs: now + 1500,
  });
  assert.equal(wrongKeyRes.valid, false);
  assert.equal(wrongKeyRes.reason, "APPROVAL_SIGNATURE_INVALID");

  // 3: Missing public key fails closed (never skips verification)
  const missingKeyCfg = { ...baseConfig, approvalPublicKey: undefined };
  const missingKeyRes = await validateClaimedTaskLocally({
    task: transported,
    config: missingKeyCfg,
    nowMs: now + 1500,
  });
  assert.equal(missingKeyRes.valid, false);
  assert.equal(missingKeyRes.reason, "APPROVAL_PUBLIC_KEY_UNCONFIGURED");

  // 4: Tampered signature is rejected with APPROVAL_SIGNATURE_INVALID
  const tamperedSigTask = structuredClone(transported);
  tamperedSigTask.payload.approvalSignature.sig = Buffer.alloc(64, 0).toString("base64url");
  const tamperedSigRes = await validateClaimedTaskLocally({
    task: tamperedSigTask,
    config: baseConfig,
    nowMs: now + 1500,
  });
  assert.equal(tamperedSigRes.valid, false);
  assert.equal(tamperedSigRes.reason, "APPROVAL_SIGNATURE_INVALID");

  // 5: Unknown keyId, unsupported version/alg, and legacy HMAC are rejected
  const unknownKeyIdTask = structuredClone(transported);
  unknownKeyIdTask.payload.approvalSignature.keyId = "ed25519-unknown";
  assert.equal(
    (await validateClaimedTaskLocally({ task: unknownKeyIdTask, config: baseConfig, nowMs: now + 1500 })).reason,
    "UNKNOWN_APPROVAL_KEY_ID"
  );

  const badAlgTask = structuredClone(transported);
  (badAlgTask.payload.approvalSignature as unknown as { alg: string }).alg = "HS256";
  assert.equal(
    (await validateClaimedTaskLocally({ task: badAlgTask, config: baseConfig, nowMs: now + 1500 })).reason,
    "UNSUPPORTED_APPROVAL_ALGORITHM"
  );

  const legacyTask = structuredClone(transported);
  delete (legacyTask.payload as unknown as { approvalSignature?: unknown }).approvalSignature;
  legacyTask.payload.approvalMac = "a".repeat(64);
  assert.equal(
    (await validateClaimedTaskLocally({ task: legacyTask, config: baseConfig, nowMs: now + 1500 })).reason,
    "LEGACY_APPROVAL_FORMAT_REJECTED"
  );

  // 6: Modified taskId, approvalHash, or expiry is rejected
  const tamperedIdTask = structuredClone(transported);
  tamperedIdTask.meta.taskId = `${tamperedIdTask.meta.taskId}-tampered`;
  assert.equal(
    (await validateClaimedTaskLocally({ task: tamperedIdTask, config: baseConfig, nowMs: now + 1500 })).reason,
    "APPROVAL_HASH_MISMATCH"
  );

  const tamperedHashTask = structuredClone(transported);
  tamperedHashTask.meta.approvalHash = "f".repeat(64);
  assert.equal(
    (await validateClaimedTaskLocally({ task: tamperedHashTask, config: baseConfig, nowMs: now + 1500 })).reason,
    "APPROVAL_HASH_MISMATCH"
  );

  const tamperedExpiryTask = structuredClone(transported);
  tamperedExpiryTask.meta.expiresAt = tamperedExpiryTask.meta.expiresAt + 1000;
  assert.equal(
    (await validateClaimedTaskLocally({ task: tamperedExpiryTask, config: baseConfig, nowMs: now + 1500 })).reason,
    "APPROVAL_HASH_MISMATCH"
  );

  // Diagnostics helper produces safe public-key fingerprints and never leaks private key or full signature
  const serverDiag = buildApprovalDiagnostics({
    meta: transported.meta,
    steps: transported.payload.steps,
    approvalSignature: transported.payload.approvalSignature,
    approvalPrivateKey: TEST_ED25519.privateKey,
    expectedKeyId: "ed25519-v1",
    keySource: "env_var",
    nowMs: now + 1500,
  });
  const localMismatchDiag = buildApprovalDiagnostics({
    meta: transported.meta,
    steps: transported.payload.steps,
    approvalSignature: transported.payload.approvalSignature,
    approvalPublicKey: WRONG_ED25519.publicKey,
    expectedKeyId: "ed25519-v1",
    keySource: "config_file",
    nowMs: now + 1500,
  });
  assert.equal(serverDiag.valid, true);
  assert.equal(localMismatchDiag.valid, false);
  assert.equal(localMismatchDiag.reason, "APPROVAL_SIGNATURE_INVALID");
  assert.notEqual(serverDiag.keyFingerprint, localMismatchDiag.keyFingerprint);
  const diagJson = JSON.stringify({ serverDiag, localMismatchDiag });
  for (const forbidden of [
    TEST_ED25519.privateKey,
    transported.payload.approvalSignature.sig,
    transported.meta.approvalHash,
    vaultSecret,
  ]) {
    assert.equal(diagJson.includes(forbidden), false, `Diag must not expose ${forbidden}`);
  }

  // Invalid approval never reaches desktop execution
  let desktopInvoked = false;
  const fakeDesktop = {
    executeStep: async () => {
      desktopInvoked = true;
      return { ok: true };
    },
  } as unknown as DesktopEngine;
  const fakeBrowser = {
    close: async () => undefined,
  } as unknown as BrowserEngine;
  const fakeClient = {
    renewLease: async () => ({ status: 200, data: { ok: true } }),
    reportProgress: async () => ({ status: 200, data: { ok: true } }),
  } as unknown as AgentHttpClient;

  const executor = new TaskExecutor({
    config: wrongKeyCfg,
    client: fakeClient,
    browser: fakeBrowser,
    desktop: fakeDesktop,
    stopLatch: new LocalStopLatch(path.join(tmpDir, "stop-state.json")),
    logger: new AgentLogger({ logFilePath: path.join(tmpDir, "agent.log") }),
  });

  const summary = await executor.executeTask(transported);
  assert.equal(summary.finalStatus, "failed");
  assert.equal(summary.abortCode, "APPROVAL_SIGNATURE_INVALID");
  assert.equal(desktopInvoked, false);
  assert.equal(enqueued.taskId, transported.meta.taskId);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Preview queue diagnostics emit safe metadata for empty poll, enqueue, and claim without exposing secrets", async () => {
  const originalEnv = process.env.VERCEL_ENV;
  const originalSha = process.env.VERCEL_GIT_COMMIT_SHA;
  const originalPrefix = process.env.ULTRON_CU_KEY_PREFIX;
  const originalInfo = console.info;

  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => {
    infoLogs.push(args);
  };

  try {
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_SHA = "a778595";
    process.env.ULTRON_CU_KEY_PREFIX = "ultron:cu:preview";

    const now = Date.now();
    const store = new Phase3MockRedisStore(() => now);
    const redis = new UpstashComputerRedisClient({
      url: "https://upstash.example",
      token: "t",
      fetchImpl: store.makeFetch(),
    });
    const approvalSecret = "preview-approval-secret-32-chars!!";
    const vaultSecret = "preview-vault-secret-32-characters!";

    // 1. Empty poll logs poll_empty with keyPrefix and commit SHA
    const emptyPoll = await pollAndClaimNextTask({
      agentId: "mint-desktop-1",
      sweepQueue: true,
      nowMs: now,
      approvalSecret,
      vaultSecret,
      redis,
    });
    assert.equal(emptyPoll.task, null);

    // 2. Enqueue logs [queue-diag] enqueued
    const enqueued = await enqueueApprovedComputerTask({
      summary: "Open Nautilus",
      target: "desktop",
      riskTier: "medium",
      sensitivity: "public",
      approvalScope: "standard",
      steps: [{ index: 0, kind: "desktop.launch_allowed_app", appId: "nautilus" }],
      nowMs: now + 100,
      approvalSecret,
      vaultSecret,
      redis,
    });

    // 3. Claim poll logs [queue-diag] claim_result + [approval-diag] server_verify_ok
    const claimed = await pollAndClaimNextTask({
      agentId: "mint-desktop-1",
      sweepQueue: true,
      nowMs: now + 200,
      approvalSecret,
      vaultSecret,
      redis,
    });
    assert.equal(claimed.task?.meta.taskId, enqueued.taskId);

    const tags = infoLogs.map((entry) => entry[0]);
    assert.equal(tags.includes("[queue-diag] poll_empty"), true);
    assert.equal(tags.includes("[queue-diag] enqueued"), true);
    assert.equal(tags.includes("[queue-diag] claim_result"), true);
    assert.equal(tags.includes("[approval-diag] server_verify_ok"), true);

    const serialized = JSON.stringify(infoLogs);
    assert.equal(serialized.includes("ultron:cu:preview"), true);
    assert.equal(serialized.includes("a778595"), true);
    assert.equal(serialized.includes(approvalSecret), false);
    assert.equal(serialized.includes(vaultSecret), false);
    assert.equal(serialized.includes("Open Nautilus"), false);
  } finally {
    console.info = originalInfo;
    if (originalEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalEnv;
    if (originalSha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = originalSha;
    if (originalPrefix === undefined) delete process.env.ULTRON_CU_KEY_PREFIX;
    else process.env.ULTRON_CU_KEY_PREFIX = originalPrefix;
  }
});

test("Preview poll route entry diagnostic executes under Preview conditions without exposing secrets", async () => {
  const originalEnv = process.env.VERCEL_ENV;
  const originalSha = process.env.VERCEL_GIT_COMMIT_SHA;
  const originalInfo = console.info;

  const infoLogs: unknown[][] = [];
  console.info = (...args: unknown[]) => {
    infoLogs.push(args);
  };

  try {
    process.env.VERCEL_ENV = "preview";
    process.env.VERCEL_GIT_COMMIT_SHA = "b00bc04";

    const res = await handleAgentPoll(
      new Request("https://preview.example.com/api/agent/poll", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-token-value" },
        body: "{}",
      }),
      {
        redis: { set: async () => "OK" } as never,
        authOverride: { agentToken: "expected-secret-token-value" },
      }
    );
    assert.equal(res.status, 401);

    const routeLog = infoLogs.find(
      (entry) => entry[0] === "[poll-route-diag] request_received"
    );
    assert.ok(routeLog, "Expected [poll-route-diag] request_received to log in Preview");
    assert.deepEqual(routeLog[1], {
      vercelEnv: "preview",
      vercelGitCommitSha: "b00bc04",
      path: "/api/agent/poll",
    });
  } finally {
    console.info = originalInfo;
    if (originalEnv === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = originalEnv;
    if (originalSha === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = originalSha;
  }
});

test("Approved proposal live status polling maps taskMeta transitions and abortCode without staying stuck on queued", async () => {
  assert.equal(mapTaskMetaStatusToProposalStatus("queued"), "queued");
  assert.equal(mapTaskMetaStatusToProposalStatus("leased"), "running");
  assert.equal(mapTaskMetaStatusToProposalStatus("running"), "running");
  assert.equal(mapTaskMetaStatusToProposalStatus("completed"), "completed");
  assert.equal(mapTaskMetaStatusToProposalStatus("failed"), "failed");
  assert.equal(mapTaskMetaStatusToProposalStatus("aborted"), "aborted");
  assert.equal(mapTaskMetaStatusToProposalStatus("expired"), "expired");
  assert.equal(mapTaskMetaStatusToProposalStatus("outcome_unknown"), "outcome_unknown");

  const failedRes = await fetchComputerTaskStatus({
    taskId: "cu-1796824379344-df84fd87",
    fetchImpl: (async (url: RequestInfo | URL) => {
      assert.equal(
        String(url),
        "/api/computer/status?taskId=cu-1796824379344-df84fd87"
      );
      return new Response(
        JSON.stringify({
          ok: true,
          taskMeta: {
            taskId: "cu-1796824379344-df84fd87",
            status: "failed",
            abortCode: "APPROVAL_MAC_MISMATCH",
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as typeof fetch,
  });
  assert.deepEqual(failedRes, {
    found: true,
    status: "failed",
    abortCode: "APPROVAL_MAC_MISMATCH",
    terminal: true,
  });

  const runningRes = await fetchComputerTaskStatus({
    taskId: "cu-test-running",
    fetchImpl: (async () =>
      new Response(
        JSON.stringify({
          ok: true,
          taskMeta: { taskId: "cu-test-running", status: "leased" },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )) as typeof fetch,
  });
  assert.deepEqual(runningRes, {
    found: true,
    status: "running",
    terminal: false,
  });

  const missingRes = await fetchComputerTaskStatus({
    taskId: "cu-missing",
    fetchImpl: (async () =>
      new Response(JSON.stringify({ ok: true, taskMeta: null }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as typeof fetch,
  });
  assert.equal(missingRes, null);
});

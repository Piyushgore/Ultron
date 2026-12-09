import assert from "node:assert/strict";
import test from "node:test";
import {
  BOOT_SESSION_STORAGE_KEY,
  createCheckingBootReport,
  deriveBootReadinessReport,
  markBootSequenceCompleted,
  prefersReducedMotion,
  runBootReadinessChecks,
  shouldRunBootSequence,
} from "@/lib/client/boot-readiness";

function findItem(
  report: ReturnType<typeof deriveBootReadinessReport>,
  id: string
) {
  const item = report.items.find((i) => i.id === id);
  assert.ok(item, `Missing boot check item: ${id}`);
  return item;
}

test("Initial boot report starts in CHECKING state with no false ONLINE claims", () => {
  const checking = createCheckingBootReport(1_000);
  assert.equal(checking.overallState, "CHECKING");
  assert.equal(checking.chatReady, false);
  for (const item of checking.items) {
    assert.equal(item.state, "CHECKING");
  }
});

test("Full online startup marks all core services ONLINE only after verification", () => {
  const now = 1_765_000_000_000;
  const report = deriveBootReadinessReport({
    health: {
      ok: true,
      data: {
        ok: true,
        geminiConfigured: true,
        groqConfigured: true,
        aiConfigured: true,
        aiProvider: "auto",
        googleOAuthConfigured: true,
      },
    },
    computer: {
      ok: true,
      data: {
        ok: true,
        killSwitch: null,
        heartbeat: {
          agentId: "mint-desktop-1",
          version: "0.3.0",
          lastSeenAt: now - 5_000,
          state: "ready",
          mode: "idle",
          localStopActive: false,
          hotkeyStatus: "armed",
          browserOpen: false,
          freeMemMb: 2048,
        },
      },
    },
    google: {
      ok: true,
      data: {
        connected: true,
        configured: true,
        scopes: [],
        hasCalendarWrite: true,
      },
    },
    nowMs: now,
  });

  assert.equal(report.overallState, "ONLINE");
  assert.equal(report.chatReady, true);
  assert.equal(findItem(report, "backend").state, "ONLINE");
  assert.equal(findItem(report, "gemini").state, "ONLINE");
  assert.equal(findItem(report, "groq").state, "ONLINE");
  assert.equal(findItem(report, "computerAgent").state, "ONLINE");
  assert.equal(findItem(report, "desktopControl").state, "ONLINE");
  assert.equal(findItem(report, "browserControl").state, "ONLINE");
  assert.equal(findItem(report, "integrations").state, "ONLINE");
});

test("Single AI provider availability (Gemini-only or Groq-only) keeps chat ready in DEGRADED mode", () => {
  const now = 1_765_000_000_000;
  const geminiOnly = deriveBootReadinessReport({
    health: {
      ok: true,
      data: { ok: true, geminiConfigured: true, groqConfigured: false, aiConfigured: true },
    },
    computer: { ok: false, status: 503, data: null },
    google: { ok: true, data: { connected: false, configured: false, scopes: [], hasCalendarWrite: false } },
    nowMs: now,
  });
  assert.equal(geminiOnly.chatReady, true);
  assert.equal(geminiOnly.overallState, "DEGRADED");
  assert.equal(findItem(geminiOnly, "gemini").state, "ONLINE");
  assert.equal(findItem(geminiOnly, "groq").state, "NOT_CONFIGURED");
  assert.equal(findItem(geminiOnly, "computerAgent").state, "UNAVAILABLE");
  assert.equal(findItem(geminiOnly, "desktopControl").state, "UNAVAILABLE");
  assert.equal(findItem(geminiOnly, "browserControl").state, "UNAVAILABLE");

  const groqOnly = deriveBootReadinessReport({
    health: {
      ok: true,
      data: { ok: true, geminiConfigured: false, groqConfigured: true, aiConfigured: true },
    },
    computer: { ok: false, status: 503, data: null },
    google: { ok: true, data: { connected: false, configured: false, scopes: [], hasCalendarWrite: false } },
    nowMs: now,
  });
  assert.equal(groqOnly.chatReady, true);
  assert.equal(groqOnly.overallState, "DEGRADED");
  assert.equal(findItem(groqOnly, "groq").state, "ONLINE");
  assert.equal(findItem(groqOnly, "gemini").state, "NOT_CONFIGURED");
});

test("Both AI providers missing or backend failure marks overallState UNAVAILABLE and chatReady false", () => {
  const noProviders = deriveBootReadinessReport({
    health: {
      ok: true,
      data: { ok: true, geminiConfigured: false, groqConfigured: false, aiConfigured: false },
    },
    computer: { ok: false, data: null },
    google: { ok: false, data: null },
  });
  assert.equal(noProviders.overallState, "UNAVAILABLE");
  assert.equal(noProviders.chatReady, false);

  const backendDown = deriveBootReadinessReport({
    health: { ok: false, status: 500, data: null },
    computer: { ok: false, status: 500, data: null },
    google: { ok: false, status: 500, data: null },
  });
  assert.equal(backendDown.overallState, "UNAVAILABLE");
  assert.equal(backendDown.chatReady, false);
  assert.equal(findItem(backendDown, "backend").state, "UNAVAILABLE");
  assert.equal(findItem(backendDown, "gemini").state, "UNAVAILABLE");
  assert.equal(findItem(backendDown, "groq").state, "UNAVAILABLE");
});

test("Stale heartbeat, emergency stop, and partial integrations are reported accurately without blocking chat", () => {
  const now = 1_765_000_000_000;
  const staleHb = deriveBootReadinessReport({
    health: {
      ok: true,
      data: {
        ok: true,
        geminiConfigured: true,
        groqConfigured: true,
        googleOAuthConfigured: true,
      },
    },
    computer: {
      ok: true,
      data: {
        ok: true,
        killSwitch: null,
        heartbeat: {
          agentId: "mint-desktop-1",
          version: "0.3.0",
          lastSeenAt: now - 120_000,
          state: "ready",
          mode: "idle",
          localStopActive: false,
          hotkeyStatus: "armed",
          browserOpen: false,
          freeMemMb: 1024,
        },
      },
    },
    google: {
      ok: true,
      data: { connected: false, configured: true, scopes: [], hasCalendarWrite: false },
    },
    nowMs: now,
  });

  assert.equal(staleHb.chatReady, true);
  assert.equal(staleHb.overallState, "DEGRADED");
  assert.equal(findItem(staleHb, "computerAgent").state, "UNAVAILABLE");
  assert.equal(findItem(staleHb, "desktopControl").state, "UNAVAILABLE");
  assert.equal(findItem(staleHb, "browserControl").state, "UNAVAILABLE");
  assert.equal(findItem(staleHb, "integrations").state, "DEGRADED");

  const killActive = deriveBootReadinessReport({
    health: { ok: true, data: { ok: true, geminiConfigured: true, groqConfigured: true } },
    computer: {
      ok: true,
      data: {
        ok: true,
        killSwitch: "USER_UI_STOP",
        heartbeat: {
          agentId: "mint-desktop-1",
          version: "0.3.0",
          lastSeenAt: now - 1_000,
          state: "ready",
          mode: "idle",
          localStopActive: false,
          hotkeyStatus: "armed",
          browserOpen: false,
          freeMemMb: 1024,
        },
      },
    },
    google: { ok: true, data: { connected: false, configured: false, scopes: [], hasCalendarWrite: false } },
    nowMs: now,
  });
  assert.equal(findItem(killActive, "computerAgent").state, "UNAVAILABLE");
  assert.match(findItem(killActive, "computerAgent").detail, /Emergency stop active/);
});

test("runBootReadinessChecks handles endpoint timeouts cleanly without hanging", async () => {
  const hangingFetch = ((_url: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      });
    });
  }) as typeof fetch;

  const { report } = await runBootReadinessChecks({
    fetchImpl: hangingFetch,
    timeoutMs: 30,
  });

  assert.equal(report.overallState, "UNAVAILABLE");
  assert.equal(report.chatReady, false);
  assert.match(findItem(report, "backend").detail, /timed out/i);
  assert.match(findItem(report, "computerAgent").detail, /timed out/i);
});

test("Session-once boot guard prevents duplicate replay and reduced-motion helper is safe", () => {
  const map = new Map<string, string>();
  const mockStorage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  assert.equal(shouldRunBootSequence(mockStorage), true);
  markBootSequenceCompleted(mockStorage);
  assert.equal(map.get(BOOT_SESSION_STORAGE_KEY), "1");
  assert.equal(shouldRunBootSequence(mockStorage), false);
  assert.equal(typeof prefersReducedMotion(), "boolean");
});

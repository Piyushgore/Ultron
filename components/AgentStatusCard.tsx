"use client";

import {
  Activity,
  AlertOctagon,
  Laptop,
  RefreshCw,
  RotateCcw,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { deriveAgentStatusView } from "@/lib/client/agent-status-view";
import type {
  AgentHeartbeatState,
  ComputerTaskMeta,
} from "@/lib/server/computer/types";

const LOCAL_STOP_STORAGE_KEY = "ultron_local_stop_observed_v1";

interface ComputerStatusResponse {
  ok?: boolean;
  killSwitch: string | null;
  heartbeat: AgentHeartbeatState | null;
  activeTaskId: string | null;
  taskMeta: ComputerTaskMeta | null;
  error?: string;
  fetchedAt?: number;
}

export function AgentStatusCard() {
  const [status, setStatus] = useState<ComputerStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [uiError, setUiError] = useState<string | null>(null);
  const [persistedLocalStop, setPersistedLocalStop] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const persistLocalStopFlag = useCallback((active: boolean) => {
    setPersistedLocalStop(active);
    try {
      if (active) {
        window.localStorage.setItem(LOCAL_STOP_STORAGE_KEY, "1");
      } else {
        window.localStorage.removeItem(LOCAL_STOP_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const fetchStatus = useCallback(async () => {
    setLoading(true);
    setUiError(null);
    try {
      const res = await fetch("/api/computer/status", { cache: "no-store" });
      const data = (await res.json()) as ComputerStatusResponse;
      if (!res.ok) {
        setUiError(data.error || `Status check failed (${res.status})`);
      } else {
        if (data.heartbeat?.localStopActive || data.heartbeat?.state === "halted_local") {
          persistLocalStopFlag(true);
        }
        setStatus({ ...data, fetchedAt: Date.now() });
      }
    } catch (err) {
      setUiError(
        err instanceof Error ? err.message : "Failed to reach computer status."
      );
    } finally {
      setLoading(false);
    }
  }, [persistLocalStopFlag]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const hasStoredStop =
          window.localStorage.getItem(LOCAL_STOP_STORAGE_KEY) === "1";
        const res = await fetch("/api/computer/status", { cache: "no-store" });
        const data = (await res.json()) as ComputerStatusResponse;
        if (!cancelled) {
          if (hasStoredStop) {
            setPersistedLocalStop(true);
          }
          if (!res.ok) {
            setUiError(data.error || `Status check failed (${res.status})`);
          } else {
            if (data.heartbeat?.localStopActive || data.heartbeat?.state === "halted_local") {
              persistLocalStopFlag(true);
            }
            setStatus({ ...data, fetchedAt: Date.now() });
          }
        }
      } catch (err) {
        if (!cancelled) {
          try {
            if (window.localStorage.getItem(LOCAL_STOP_STORAGE_KEY) === "1") {
              setPersistedLocalStop(true);
            }
          } catch {
            // ignore
          }
          setUiError(
            err instanceof Error ? err.message : "Failed to reach computer status."
          );
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [persistLocalStopFlag]);

  const handleEmergencyStop = async () => {
    setActionBusy(true);
    setUiError(null);
    try {
      const res = await fetch("/api/computer/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "UI_EMERGENCY_STOP" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        killConfirmed?: boolean;
        localStopRequired?: boolean;
        error?: string;
      };
      if (!res.ok || !data.killConfirmed) {
        persistLocalStopFlag(true);
        setUiError(
          data.error ||
            "Cloud stop unconfirmed — press Ctrl+Alt+Shift+X or run agent stop locally."
        );
      }
      await fetchStatus();
    } catch {
      persistLocalStopFlag(true);
      setUiError("Emergency stop request failed — use Ctrl+Alt+Shift+X locally.");
    } finally {
      setActionBusy(false);
    }
  };

  const handleResetStop = async () => {
    setActionBusy(true);
    setUiError(null);
    try {
      const res = await fetch("/api/computer/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "reset" }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        code?: string;
        retryAfterSeconds?: number;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setUiError(
          data.error ||
            (data.retryAfterSeconds
              ? `Reset blocked (${data.code}); retry in ${data.retryAfterSeconds}s.`
              : `Reset blocked: ${data.code || res.status}`)
        );
      } else {
        persistLocalStopFlag(false);
      }
      await fetchStatus();
    } catch {
      setUiError("Reset request failed.");
    } finally {
      setActionBusy(false);
    }
  };

  const hb = status?.heartbeat ?? null;
  const view = deriveAgentStatusView({
    killSwitch: status?.killSwitch ?? null,
    heartbeat: hb,
    activeTaskId: status?.activeTaskId ?? null,
    taskMeta: status?.taskMeta ?? null,
    fetchedAt: status?.fetchedAt ?? null,
    uiError,
    persistedLocalStop,
  });
  const currentTaskId = status?.activeTaskId || hb?.currentTaskId || null;

  return (
    <section className="mt-3 rounded-2xl border border-white/10 bg-black/55 px-3.5 py-2.5 text-xs font-mono text-zinc-300">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-2 text-left cursor-pointer"
        >
          <Laptop className="h-3.5 w-3.5 text-[#00e5ff]" />
          <span className="font-semibold tracking-wider text-white">
            LOCAL AGENT
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] ${
              view.stopActive
                ? "border-rose-500/50 bg-rose-500/15 text-rose-300"
                : view.connected
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-zinc-600/50 bg-zinc-800/60 text-zinc-400"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                view.stopActive
                  ? "bg-rose-400"
                  : view.connected
                    ? "bg-emerald-400"
                    : "bg-zinc-500"
              }`}
            />
            {view.primaryLabel}
          </span>
          {hb?.mode && hb.mode !== "idle" && (
            <span className="rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2 py-0.5 text-[10px] text-[#00e5ff]">
              {hb.mode.toUpperCase()}
            </span>
          )}
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void fetchStatus()}
            disabled={loading || actionBusy}
            title="Refresh local agent status"
            className="flex items-center gap-1 rounded-full border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] text-zinc-300 hover:bg-white/10 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} />
            <span className="hidden sm:inline">Refresh</span>
          </button>

          {view.stopActive && (
            <button
              type="button"
              onClick={() => void handleResetStop()}
              disabled={actionBusy}
              className="flex items-center gap-1 rounded-full border border-amber-500/50 bg-amber-500/15 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-500/25 disabled:opacity-50 cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset Stop</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => void handleEmergencyStop()}
            disabled={actionBusy}
            className="flex items-center gap-1 rounded-full border border-rose-500/60 bg-rose-500/20 px-2.5 py-1 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/30 disabled:opacity-50 cursor-pointer"
          >
            <AlertOctagon className="h-3 w-3" />
            <span>Emergency Stop</span>
          </button>
        </div>
      </div>

      {(expanded || view.lastError || currentTaskId || view.stopActive) && (
        <div className="mt-2.5 grid grid-cols-1 gap-1.5 border-t border-white/10 pt-2 text-[11px] text-zinc-400 sm:grid-cols-3">
          <div>
            <span className="text-zinc-500">Version:</span>{" "}
            <span className="text-zinc-200">{hb?.version || "—"}</span>
          </div>
          <div>
            <span className="text-zinc-500">Last Heartbeat:</span>{" "}
            <span className="text-zinc-200">
              {hb?.lastSeenAt
                ? `${new Date(hb.lastSeenAt).toLocaleTimeString()}${view.heartbeatExpired ? " (expired)" : ""}`
                : "Never"}
            </span>
          </div>
          <div>
            <span className="text-zinc-500">Hotkey (Ctrl+Alt+Shift+X):</span>{" "}
            <span
              className={
                view.hotkeyLabel === "ACTIVE"
                  ? "text-emerald-300"
                  : view.hotkeyLabel === "UNAVAILABLE"
                    ? "text-rose-300"
                    : "text-amber-300"
              }
            >
              {view.hotkeyLabel}
            </span>
          </div>
          <div>
            <span className="text-zinc-500">Current Task:</span>{" "}
            <span className="text-zinc-200">{currentTaskId || "None"}</span>
          </div>
          <div>
            <span className="text-zinc-500">Execution Status:</span>{" "}
            <span className="text-zinc-200">{view.executionStatus}</span>
          </div>
          <div>
            <span className="text-zinc-500">Emergency Stop:</span>{" "}
            <span className={view.stopActive ? "text-rose-300" : "text-emerald-300"}>
              {view.stopScopeSummary}
            </span>
          </div>
          {view.hotkeyReason && (
            <div className="sm:col-span-3 flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-amber-200">
              <Activity className="h-3 w-3 shrink-0" />
              <span>Hotkey error: {view.hotkeyReason}</span>
            </div>
          )}
          {view.lastError && (
            <div className="sm:col-span-3 flex items-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-1 text-rose-200">
              <Activity className="h-3 w-3 shrink-0" />
              <span>Last error: {view.lastError}</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

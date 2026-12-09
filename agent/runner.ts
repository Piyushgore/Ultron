import { type ChildProcess, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentHeartbeatState } from "@/lib/server/computer/types";
import { AgentHttpClient } from "./auth-client";
import { BrowserEngine } from "./browser-engine";
import type { LocalAgentConfig } from "./config";
import { DesktopEngine } from "./desktop-engine";
import { TaskExecutor } from "./executor";
import { AgentLogger } from "./logger";
import { resolvePythonInterpreter } from "./python-env";
import { LocalStopLatch } from "./stop-state";

export interface LocalAgentStatusFile {
  agentId: string;
  version: string;
  pid: number;
  running: boolean;
  state: AgentHeartbeatState["state"];
  mode: "idle" | "browser" | "desktop";
  currentTaskId: string | null;
  localStopActive: boolean;
  stopReason: string | null;
  hotkeyStatus: "starting" | "armed" | "unavailable";
  lastHeartbeatAt: number | null;
  lastError: string | null;
  updatedAt: number;
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

export function acquirePidLock(pidFilePath: string, pid = process.pid): void {
  fs.mkdirSync(path.dirname(pidFilePath), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(pidFilePath, "wx", 0o600);
      try {
        fs.writeFileSync(fd, String(pid), "utf8");
      } finally {
        fs.closeSync(fd);
      }
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== "EEXIST") {
        throw err;
      }
      let rawExisting = "";
      try {
        rawExisting = fs.readFileSync(pidFilePath, "utf8").trim();
      } catch {
        continue;
      }
      const existingPid = Number(rawExisting);
      if (isPidAlive(existingPid)) {
        throw new Error(
          `ULTRON Local Agent is already running (pid=${existingPid}).`
        );
      }
      // Stale lock: remove only if contents still match what we inspected
      if (attempt === 0) {
        try {
          const recheck = fs.readFileSync(pidFilePath, "utf8").trim();
          if (recheck === rawExisting) {
            fs.unlinkSync(pidFilePath);
          }
        } catch {
          // ignore race
        }
      }
    }
  }
  throw new Error(`Failed to acquire PID lock at ${pidFilePath}.`);
}

export function releasePidLock(pidFilePath: string, pid = process.pid): void {
  try {
    if (!fs.existsSync(pidFilePath)) return;
    const raw = fs.readFileSync(pidFilePath, "utf8").trim();
    if (raw === String(pid)) {
      fs.unlinkSync(pidFilePath);
    }
  } catch {
    // ignore cleanup errors
  }
}

export class UltronLocalAgent {
  private readonly config: LocalAgentConfig;
  private readonly logger: AgentLogger;
  private readonly stopLatch: LocalStopLatch;
  private readonly client: AgentHttpClient;
  private readonly browser: BrowserEngine;
  private readonly desktop: DesktopEngine;
  private readonly executor: TaskExecutor;
  private readonly requireHotkey: boolean;
  private readonly hotkeyScriptPath: string;
  private readonly hotkeyStartupTimeoutMs: number;

  private running = false;
  private hotkeyProc: ChildProcess | null = null;
  private hotkeyStatus: "starting" | "armed" | "unavailable" = "starting";
  private pidLocked = false;
  private currentTaskId: string | null = null;
  private currentMode: "idle" | "browser" | "desktop" = "idle";
  private lastError: string | null = null;
  private lastHeartbeatAt: number | null = null;
  private consecutiveErrors = 0;
  private wakeResolver: (() => void) | null = null;

  constructor(
    config: LocalAgentConfig,
    deps?: {
      fetchImpl?: typeof fetch;
      logger?: AgentLogger;
      requireHotkey?: boolean;
      hotkeyScriptPath?: string;
      hotkeyStartupTimeoutMs?: number;
    }
  ) {
    this.config = config;
    this.requireHotkey = deps?.requireHotkey ?? true;
    this.hotkeyScriptPath =
      deps?.hotkeyScriptPath ||
      path.resolve(process.cwd(), "agent/hotkey_listener.py");
    this.hotkeyStartupTimeoutMs = deps?.hotkeyStartupTimeoutMs ?? 3_000;
    fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
    this.logger = deps?.logger || new AgentLogger({ logFilePath: config.logFilePath });
    this.stopLatch = new LocalStopLatch(config.stopStatePath);
    this.client = new AgentHttpClient({
      backendUrl: config.backendUrl,
      token: config.agentToken,
      previousToken: config.agentTokenPrevious,
      vercelBypassSecret: config.vercelBypassSecret,
      timeoutMs: config.requestTimeoutMs,
      fetchImpl: deps?.fetchImpl,
    });
    this.browser = new BrowserEngine({
      profileDir: config.browserProfileDir,
      headless: config.headlessBrowser,
      allowScreenshots: config.allowScreenshots,
      logger: this.logger,
    });
    this.desktop = new DesktopEngine({
      pythonBin: resolvePythonInterpreter({ stateDir: config.stateDir }).pythonBin,
      allowScreenshots: config.allowScreenshots,
      logger: this.logger,
    });
    this.executor = new TaskExecutor({
      config: this.config,
      client: this.client,
      browser: this.browser,
      desktop: this.desktop,
      stopLatch: this.stopLatch,
      logger: this.logger,
    });
  }

  private writeStatusFile(state: AgentHeartbeatState["state"]): void {
    const snap = this.stopLatch.getSnapshot();
    const payload: LocalAgentStatusFile = {
      agentId: this.config.agentId,
      version: this.config.version,
      pid: process.pid,
      running: this.running,
      state,
      mode: this.currentMode,
      currentTaskId: this.currentTaskId,
      localStopActive: snap.stopped,
      stopReason: snap.reason,
      hotkeyStatus: this.hotkeyStatus,
      lastHeartbeatAt: this.lastHeartbeatAt,
      lastError: this.lastError,
      updatedAt: Date.now(),
    };
    try {
      fs.writeFileSync(this.config.statusFilePath, JSON.stringify(payload, null, 2), {
        mode: 0o600,
      });
    } catch {
      // ignore status write failures
    }
  }

  private buildHeartbeat(state: AgentHeartbeatState["state"]): AgentHeartbeatState {
    const snap = this.stopLatch.getSnapshot();
    const freeMemMb = Math.round(os.freemem() / (1024 * 1024));
    return {
      agentId: this.config.agentId,
      version: this.config.version,
      lastSeenAt: Date.now(),
      state,
      mode: this.currentMode,
      ...(this.currentTaskId ? { currentTaskId: this.currentTaskId } : {}),
      localStopActive: snap.stopped,
      ...(snap.reason ? { stopReason: snap.reason } : {}),
      hotkeyStatus: this.hotkeyStatus,
      ...(this.lastError ? { lastError: this.lastError.slice(0, 160) } : {}),
      browserOpen: this.browser.isOpen(),
      freeMemMb,
    };
  }

  private handleHotkeyFailure(reason: string): void {
    this.hotkeyStatus = "unavailable";
    this.lastError = `Emergency stop hotkey unavailable: ${reason}`;
    this.logger.error("Emergency stop hotkey unavailable; failing closed", {
      reason,
    });
    if (this.requireHotkey) {
      this.stopLatch.triggerStop({
        reason: `HOTKEY_UNAVAILABLE:${reason}`.slice(0, 80),
        source: "failsafe",
      });
      this.writeStatusFile("halted_local");
      this.wakeNow();
    } else {
      this.writeStatusFile(this.stopLatch.isStopped() ? "halted_local" : "ready");
    }
  }

  private startHotkeyListener(): Promise<boolean> {
    this.hotkeyStatus = "starting";
    if (!fs.existsSync(this.hotkeyScriptPath)) {
      this.handleHotkeyFailure("HOTKEY_SCRIPT_MISSING");
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(startupTimer);
        resolve(ok);
      };

      const startupTimer = setTimeout(() => {
        const proc = this.hotkeyProc;
        this.hotkeyProc = null;
        if (proc) {
          try {
            proc.removeAllListeners("exit");
            proc.kill("SIGTERM");
          } catch {
            // ignore
          }
        }
        this.handleHotkeyFailure("HOTKEY_STARTUP_TIMEOUT");
        finish(false);
      }, this.hotkeyStartupTimeoutMs);

      try {
        const pythonBin = resolvePythonInterpreter({ stateDir: this.config.stateDir }).pythonBin;
        this.hotkeyProc = spawn(pythonBin, [this.hotkeyScriptPath], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        this.hotkeyProc.stdout?.on("data", (chunk: Buffer) => {
          for (const line of chunk.toString("utf8").split("\n")) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const ev = JSON.parse(trimmed) as {
                event?: string;
                reason?: string;
                combo?: string;
              };
              if (ev.event === "hotkey_ready") {
                this.hotkeyStatus = "armed";
                this.logger.info("Global X11 emergency stop hotkey armed", {
                  combo: ev.combo,
                });
                this.writeStatusFile(this.stopLatch.isStopped() ? "halted_local" : "ready");
                finish(true);
              } else if (ev.event === "hotkey_unavailable") {
                this.handleHotkeyFailure(ev.reason || "HOTKEY_UNAVAILABLE");
                finish(false);
              } else if (ev.event === "emergency_stop") {
                void this.triggerEmergencyStop(
                  ev.reason || "LOCAL_HOTKEY_CTRL_ALT_SHIFT_X",
                  "hotkey"
                );
              }
            } catch {
              // ignore non-JSON lines
            }
          }
        });
        this.hotkeyProc.on("error", (err) => {
          this.hotkeyProc = null;
          this.handleHotkeyFailure(err.message || "HOTKEY_SPAWN_ERROR");
          finish(false);
        });
        this.hotkeyProc.on("exit", (code, signal) => {
          this.hotkeyProc = null;
          if (!settled) {
            this.handleHotkeyFailure(
              `HOTKEY_EXITED_BEFORE_READY(code=${code ?? "null"},signal=${signal ?? "none"})`
            );
            finish(false);
          } else if (this.running) {
            this.handleHotkeyFailure(
              `HOTKEY_EXITED(code=${code ?? "null"},signal=${signal ?? "none"})`
            );
          }
        });
      } catch (err) {
        this.hotkeyProc = null;
        this.handleHotkeyFailure(
          err instanceof Error ? err.message : "HOTKEY_START_EXCEPTION"
        );
        finish(false);
      }
    });
  }

  async triggerEmergencyStop(
    reason: string,
    source: "hotkey" | "cli" | "cloud" | "failsafe"
  ): Promise<void> {
    this.logger.warn("EMERGENCY STOP TRIGGERED", { reason, source });
    this.stopLatch.triggerStop({ reason, source });
    this.writeStatusFile("halted_local");
    this.wakeNow();

    // Best-effort cloud notification; local stop remains latched even if offline
    try {
      const res = await this.client.triggerCloudStop(reason);
      if (res.data?.killConfirmed) {
        this.stopLatch.markCloudConfirmed();
      }
    } catch (err) {
      this.logger.warn("Cloud emergency stop notification failed (local stop remains active)", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async runOnce(): Promise<{ nextWaitMs: number }> {
    if (this.stopLatch.isStopped()) {
      this.currentMode = "idle";
      this.currentTaskId = null;
      this.writeStatusFile("halted_local");
      // Do not poll backend while locally stopped
      return { nextWaitMs: 5_000 };
    }

    try {
      const hb = this.buildHeartbeat("ready");
      const res = await this.client.poll({
        agentId: this.config.agentId,
        sweepQueue: true,
        heartbeat: hb,
      });

      this.lastHeartbeatAt = Date.now();

      if (res.status === 401 || res.status === 403) {
        this.lastError = `Authentication rejected (${res.status})`;
        this.consecutiveErrors += 1;
        this.writeStatusFile("eco_standby");
        return {
          nextWaitMs: Math.min(
            this.config.maxBackoffMs,
            5_000 * 2 ** Math.min(4, this.consecutiveErrors)
          ),
        };
      }

      if (res.status === 429 || res.data.ecoStandby) {
        const waitSec = res.retryAfterSec ?? res.data.retryAfterSeconds ?? 60;
        this.lastError = "Budget guard active (eco_standby)";
        this.writeStatusFile("eco_standby");
        return { nextWaitMs: Math.max(30_000, waitSec * 1000) };
      }

      if (res.status >= 500) {
        this.lastError = `Backend unavailable (${res.status})`;
        this.consecutiveErrors += 1;
        this.writeStatusFile("ready");
        return {
          nextWaitMs: Math.min(
            this.config.maxBackoffMs,
            5_000 * 2 ** Math.min(4, this.consecutiveErrors)
          ),
        };
      }

      this.consecutiveErrors = 0;
      this.lastError = null;

      if (res.data.killSwitch) {
        this.stopLatch.triggerStop({
          reason: res.data.stopReason || "CLOUD_KILL_SWITCH_ACTIVE",
          source: "cloud",
          cloudConfirmed: true,
        });
        this.writeStatusFile("halted_cloud");
        return { nextWaitMs: 5_000 };
      }

      if (!res.data.task) {
        this.currentMode = "idle";
        this.currentTaskId = null;
        this.writeStatusFile("ready");
        return { nextWaitMs: this.config.idlePollMs };
      }

      const task = res.data.task;
      this.currentTaskId = task.meta.taskId;
      this.currentMode = task.meta.target;
      this.writeStatusFile("busy");
      this.logger.info("Claimed computer task", {
        taskId: task.meta.taskId,
        target: task.meta.target,
        riskTier: task.meta.riskTier,
        totalSteps: task.meta.totalSteps,
      });

      const summary = await this.executor.executeTask(task);
      this.logger.info("Finished computer task", {
        taskId: summary.taskId,
        finalStatus: summary.finalStatus,
        abortCode: summary.abortCode,
      });

      this.currentTaskId = null;
      this.currentMode = "idle";
      this.writeStatusFile(
        this.stopLatch.isStopped() ? "halted_local" : "ready"
      );
      return { nextWaitMs: this.config.activePollMs };
    } catch (err) {
      this.consecutiveErrors += 1;
      this.lastError =
        err instanceof Error ? err.message.slice(0, 160) : "Network poll error";
      this.logger.warn("Poll cycle error; backing off", {
        error: this.lastError,
        attempt: this.consecutiveErrors,
      });
      this.writeStatusFile("ready");
      return {
        nextWaitMs: Math.min(
          this.config.maxBackoffMs,
          5_000 * 2 ** Math.min(4, this.consecutiveErrors)
        ),
      };
    }
  }

  private wakeNow(): void {
    if (this.wakeResolver) {
      const fn = this.wakeResolver;
      this.wakeResolver = null;
      fn();
    }
  }

  private sleepInterruptible(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wakeResolver = null;
        resolve();
      }, ms);
      this.wakeResolver = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  async start(): Promise<void> {
    if (this.running) return;
    if (!this.config.approvalPublicKey) {
      throw new Error(
        "ULTRON_APPROVAL_PUBLIC_KEY (or config.approvalPublicKey) is required to verify server-signed tasks."
      );
    }
    acquirePidLock(this.config.pidFilePath);
    this.pidLocked = true;
    this.running = true;
    const hotkeyReady = await this.startHotkeyListener();
    if (!this.running) {
      return;
    }
    this.logger.info("ULTRON Local Computer Agent started", {
      agentId: this.config.agentId,
      version: this.config.version,
      idlePollMs: this.config.idlePollMs,
      activePollMs: this.config.activePollMs,
      hotkeyReady,
      hotkeyStatus: this.hotkeyStatus,
      localStopActive: this.stopLatch.isStopped(),
      approvalKeyId: this.config.approvalKeyId,
      approvalKeyFingerprint: this.config.approvalKeyFingerprint || null,
      approvalPublicKeySource: this.config.approvalPublicKeySource || "unset",
    });

    while (this.running) {
      const { nextWaitMs } = await this.runOnce();
      if (!this.running) break;
      await this.sleepInterruptible(nextWaitMs);
    }
  }

  async shutdown(): Promise<void> {
    if (!this.running && !this.pidLocked) return;
    this.running = false;
    this.wakeNow();
    if (this.hotkeyProc) {
      try {
        this.hotkeyProc.kill("SIGTERM");
      } catch {
        // ignore
      }
      this.hotkeyProc = null;
    }
    await this.browser.close().catch(() => undefined);
    this.writeStatusFile(this.stopLatch.isStopped() ? "halted_local" : "ready");
    if (this.pidLocked) {
      releasePidLock(this.config.pidFilePath);
      this.pidLocked = false;
    }
    this.logger.info("ULTRON Local Computer Agent shut down cleanly");
  }
}

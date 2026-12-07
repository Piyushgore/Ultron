import fs from "node:fs";
import path from "node:path";

export interface LocalStopSnapshot {
  stopped: boolean;
  reason: string | null;
  stoppedAt: number | null;
  source: "hotkey" | "cli" | "cloud" | "failsafe" | null;
  cloudConfirmed: boolean;
}

export class LocalStopLatch {
  private readonly filePath: string;
  private state: LocalStopSnapshot;
  private activeAbortController: AbortController | null = null;
  private listeners = new Set<(snap: LocalStopSnapshot) => void>();

  constructor(filePath: string) {
    this.filePath = filePath;
    fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
    this.state = this.readFromDisk();
  }

  private readFromDisk(): LocalStopSnapshot {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.filePath, "utf8")
        ) as Partial<LocalStopSnapshot>;
        return {
          stopped: Boolean(parsed.stopped),
          reason: parsed.reason ?? null,
          stoppedAt: typeof parsed.stoppedAt === "number" ? parsed.stoppedAt : null,
          source: parsed.source ?? null,
          cloudConfirmed: Boolean(parsed.cloudConfirmed),
        };
      }
    } catch {
      // Fail closed if stop-state file is unreadable/corrupted
      return {
        stopped: true,
        reason: "CORRUPTED_STOP_STATE_FAIL_CLOSED",
        stoppedAt: Date.now(),
        source: "failsafe",
        cloudConfirmed: false,
      };
    }
    return {
      stopped: false,
      reason: null,
      stoppedAt: null,
      source: null,
      cloudConfirmed: false,
    };
  }

  private persist(): void {
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  refresh(): LocalStopSnapshot {
    this.state = this.readFromDisk();
    return this.getSnapshot();
  }

  isStopped(): boolean {
    this.state = this.readFromDisk();
    return this.state.stopped;
  }

  getSnapshot(): LocalStopSnapshot {
    return { ...this.state };
  }

  beginTaskAbortScope(): AbortSignal {
    if (this.activeAbortController) {
      this.activeAbortController.abort("Superseded by new task scope");
    }
    this.activeAbortController = new AbortController();
    if (this.isStopped()) {
      this.activeAbortController.abort(this.state.reason || "LOCAL_STOP_ACTIVE");
    }
    return this.activeAbortController.signal;
  }

  clearTaskAbortScope(): void {
    this.activeAbortController = null;
  }

  abortActiveTask(reason: string): void {
    if (this.activeAbortController && !this.activeAbortController.signal.aborted) {
      this.activeAbortController.abort(reason);
    }
  }

  triggerStop(params: {
    reason: string;
    source: "hotkey" | "cli" | "cloud" | "failsafe";
    cloudConfirmed?: boolean;
    nowMs?: number;
  }): LocalStopSnapshot {
    this.state = {
      stopped: true,
      reason: params.reason.slice(0, 80) || "LOCAL_EMERGENCY_STOP",
      stoppedAt: params.nowMs ?? Date.now(),
      source: params.source,
      cloudConfirmed: Boolean(params.cloudConfirmed),
    };
    this.persist();
    if (this.activeAbortController && !this.activeAbortController.signal.aborted) {
      this.activeAbortController.abort(this.state.reason || "LOCAL_EMERGENCY_STOP");
    }
    for (const fn of this.listeners) {
      try {
        fn(this.getSnapshot());
      } catch {
        // Never block emergency stop propagation
      }
    }
    return this.getSnapshot();
  }

  markCloudConfirmed(): void {
    if (this.state.stopped) {
      this.state.cloudConfirmed = true;
      this.persist();
    }
  }

  reset(): LocalStopSnapshot {
    this.state = {
      stopped: false,
      reason: null,
      stoppedAt: null,
      source: null,
      cloudConfirmed: false,
    };
    this.persist();
    return this.getSnapshot();
  }

  onStop(listener: (snap: LocalStopSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
}

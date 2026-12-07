import { spawn } from "node:child_process";
import path from "node:path";
import type {
  ComputerStep,
  ComputerStepOutcome,
} from "@/lib/server/computer/types";
import type { AgentLogger } from "./logger";
import { resolvePythonInterpreter } from "./python-env";

interface DesktopBridgeResult {
  ok: boolean;
  verified: boolean;
  reason: string;
  code?: string;
  dependency?: string;
  screenshotDataUrl?: string;
  screenshotRefused?: boolean;
  refusalReason?: string;
  activeWindow?: string;
}

export class DesktopEngine {
  private readonly bridgeScriptPath: string;
  private readonly pythonBin: string;
  private readonly allowScreenshots: boolean;
  private readonly logger: AgentLogger;

  constructor(params: {
    bridgeScriptPath?: string;
    pythonBin?: string;
    allowScreenshots?: boolean;
    logger: AgentLogger;
  }) {
    this.bridgeScriptPath =
      params.bridgeScriptPath || path.resolve(process.cwd(), "agent/desktop_bridge.py");
    this.pythonBin = params.pythonBin || resolvePythonInterpreter().pythonBin;
    this.allowScreenshots = params.allowScreenshots ?? true;
    this.logger = params.logger;
  }

  async executeStep(params: {
    step: ComputerStep;
    signal: AbortSignal;
  }): Promise<{ outcome: ComputerStepOutcome; screenshotDataUrl?: string }> {
    const { step, signal } = params;
    if (signal.aborted) {
      return {
        outcome: {
          stepIndex: step.index,
          kind: step.kind,
          verified: false,
          reason: "CANCELLED_BEFORE_STEP",
        },
      };
    }

    return new Promise((resolve) => {
      const child = spawn(this.pythonBin, [this.bridgeScriptPath], {
        stdio: ["pipe", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let settled = false;

      const finish = (res: {
        outcome: ComputerStepOutcome;
        screenshotDataUrl?: string;
      }) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        clearTimeout(timer);
        resolve(res);
      };

      const onAbort = () => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish({
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: false,
            reason: "ABORTED_BY_EMERGENCY_STOP",
          },
        });
      };

      signal.addEventListener("abort", onAbort, { once: true });

      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // ignore
        }
        finish({
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: false,
            reason: "DESKTOP_STEP_TIMEOUT",
          },
        });
      }, 15_000);

      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      child.on("error", (err) => {
        this.logger.error("Desktop bridge spawn failed", { error: err.message });
        finish({
          outcome: {
            stepIndex: step.index,
            kind: step.kind,
            verified: false,
            reason: `DESKTOP_BRIDGE_SPAWN_ERROR:${err.message}`,
          },
        });
      });

      child.on("close", () => {
        try {
          const parsed = JSON.parse(stdout.trim() || "{}") as DesktopBridgeResult;
          finish({
            screenshotDataUrl: parsed.screenshotDataUrl,
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: Boolean(parsed.verified),
              reason: parsed.reason || stderr.trim().slice(0, 160) || "Desktop step finished.",
              ...(parsed.activeWindow
                ? { redactedExcerpt: `Window: ${parsed.activeWindow}` }
                : {}),
              ...(parsed.screenshotRefused
                ? {
                    screenshotRefused: true,
                    refusalReason: parsed.refusalReason || parsed.reason,
                  }
                : {}),
            },
          });
        } catch {
          finish({
            outcome: {
              stepIndex: step.index,
              kind: step.kind,
              verified: false,
              reason:
                stderr.trim().slice(0, 160) ||
                "Desktop bridge returned malformed JSON.",
            },
          });
        }
      });

      child.stdin.write(
        JSON.stringify({
          step,
          allowScreenshots: this.allowScreenshots,
        })
      );
      child.stdin.end();
    });
  }
}

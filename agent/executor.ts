import { buildApprovalDiagnostics } from "@/lib/server/computer/approval";
import type { DnsLookupFn } from "@/lib/server/computer/policy";
import type {
  ComputerStepOutcome,
  ComputerTaskRecord,
  ComputerTaskStatus,
} from "@/lib/server/computer/types";
import type { AgentHttpClient } from "./auth-client";
import type { BrowserEngine } from "./browser-engine";
import type { LocalAgentConfig } from "./config";
import type { DesktopEngine } from "./desktop-engine";
import type { AgentLogger } from "./logger";
import { isSideEffectingStep, validateClaimedTaskLocally } from "./policy-guard";
import type { LocalStopLatch } from "./stop-state";

export interface TaskExecutionSummary {
  taskId: string;
  finalStatus: ComputerTaskStatus;
  outcomes: ComputerStepOutcome[];
  abortCode?: string;
}

export class TaskExecutor {
  private readonly config: LocalAgentConfig;
  private readonly client: AgentHttpClient;
  private readonly browser: BrowserEngine;
  private readonly desktop: DesktopEngine;
  private readonly stopLatch: LocalStopLatch;
  private readonly logger: AgentLogger;
  private readonly lookupFn?: DnsLookupFn;

  constructor(params: {
    config: LocalAgentConfig;
    client: AgentHttpClient;
    browser: BrowserEngine;
    desktop: DesktopEngine;
    stopLatch: LocalStopLatch;
    logger: AgentLogger;
    lookupFn?: DnsLookupFn;
  }) {
    this.config = params.config;
    this.client = params.client;
    this.browser = params.browser;
    this.desktop = params.desktop;
    this.stopLatch = params.stopLatch;
    this.logger = params.logger;
    this.lookupFn = params.lookupFn;
  }

  async executeTask(task: ComputerTaskRecord): Promise<TaskExecutionSummary> {
    const taskId = task.meta.taskId;
    const leaseId = task.meta.leaseId;
    const outcomes: ComputerStepOutcome[] = [];
    let latestScreenshotDataUrl: string | undefined;
    let currentStepIndex = 0;

    if (this.stopLatch.isStopped()) {
      await this.safeReport({
        taskId,
        leaseId,
        nextStatus: "aborted",
        currentStepIndex: 0,
        abortCode: this.stopLatch.getSnapshot().reason || "LOCAL_STOP_ACTIVE",
        outcomes: [],
      });
      return {
        taskId,
        finalStatus: "aborted",
        outcomes,
        abortCode: "LOCAL_STOP_ACTIVE",
      };
    }

    const validation = await validateClaimedTaskLocally({
      task,
      config: this.config,
      lookupFn: this.lookupFn,
    });

    if (!validation.valid) {
      const abortCode = validation.reason || "LOCAL_VALIDATION_FAILED";
      this.logger.warn("Local task validation rejected claimed task", {
        taskId,
        abortCode,
      });
      if (
        abortCode === "APPROVAL_SIGNATURE_INVALID" ||
        abortCode === "APPROVAL_SIGNATURE_MALFORMED" ||
        abortCode === "APPROVAL_HASH_MISMATCH" ||
        abortCode === "APPROVAL_EXPIRED" ||
        abortCode === "APPROVAL_PUBLIC_KEY_UNCONFIGURED" ||
        abortCode === "APPROVAL_PUBLIC_KEY_INVALID" ||
        abortCode === "LEGACY_APPROVAL_FORMAT_REJECTED" ||
        abortCode === "MISSING_APPROVAL_SIGNATURE" ||
        abortCode === "UNSUPPORTED_APPROVAL_VERSION" ||
        abortCode === "UNSUPPORTED_APPROVAL_ALGORITHM" ||
        abortCode === "UNKNOWN_APPROVAL_KEY_ID" ||
        abortCode === "INVALID_APPROVAL_KEY_ID"
      ) {
        const diag = buildApprovalDiagnostics({
          meta: task.meta,
          steps: task.payload?.steps || [],
          approvalSignature: task.payload?.approvalSignature,
          legacyApprovalMac: task.payload?.approvalMac,
          approvalPublicKey: this.config.approvalPublicKey ?? null,
          expectedKeyId: this.config.approvalKeyId ?? null,
          keySource: this.config.approvalPublicKeySource || "config_file",
        });
        this.logger.warn("[approval-diag] local_verify_failed", { ...diag });
      }
      await this.safeReport({
        taskId,
        leaseId,
        nextStatus: "failed",
        currentStepIndex: 0,
        abortCode,
        outcomes: [],
      });
      return {
        taskId,
        finalStatus: "failed",
        outcomes,
        abortCode,
      };
    }

    const signal = this.stopLatch.beginTaskAbortScope();
    let leaseLost = false;
    let stopInCloud = false;

    const renewTimer = setInterval(async () => {
      if (signal.aborted || leaseLost) return;
      try {
        const res = await this.client.renewLease({
          taskId,
          leaseId,
          currentStepIndex,
        });
        if (!res.data.ok) {
          if (res.data.code === "KILL_SWITCH_ACTIVE") {
            stopInCloud = true;
            this.stopLatch.triggerStop({
              reason: "CLOUD_KILL_SWITCH_ACTIVE",
              source: "cloud",
              cloudConfirmed: true,
            });
          } else {
            leaseLost = true;
            this.stopLatch.abortActiveTask("LEASE_LOST_DURING_EXECUTION");
          }
        }
      } catch (err) {
        this.logger.warn("Lease renewal request failed", {
          taskId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, this.config.leaseRenewIntervalMs);

    try {
      await this.safeReport({
        taskId,
        leaseId,
        nextStatus: "running",
        currentStepIndex: 0,
      });

      for (const step of task.payload.steps) {
        currentStepIndex = step.index;

        // Mandatory pre-step cancellation & kill-switch check
        if (this.stopLatch.isStopped() || signal.aborted || stopInCloud) {
          const abortCode =
            this.stopLatch.getSnapshot().reason || "EMERGENCY_STOP_ABORTED";
          await this.safeReport({
            taskId,
            leaseId,
            nextStatus: "aborted",
            currentStepIndex,
            abortCode,
            outcomes,
            screenshotDataUrl: latestScreenshotDataUrl,
          });
          return { taskId, finalStatus: "aborted", outcomes, abortCode };
        }

        if (leaseLost) {
          const abortCode = "LEASE_LOST_DURING_EXECUTION";
          await this.safeReport({
            taskId,
            leaseId,
            nextStatus: "outcome_unknown",
            currentStepIndex,
            abortCode,
            outcomes,
            screenshotDataUrl: latestScreenshotDataUrl,
          });
          return { taskId, finalStatus: "outcome_unknown", outcomes, abortCode };
        }

        const stepResult =
          task.meta.target === "browser"
            ? await this.browser.executeStep({
                step,
                approvedOrigins: validation.approvedOrigins,
                sensitivity: task.meta.sensitivity,
                readOnlyAuthOrigins: this.config.readOnlyAuthOrigins,
                signal,
              })
            : await this.desktop.executeStep({
                step,
                signal,
              });

        outcomes.push(stepResult.outcome);
        if (stepResult.screenshotDataUrl) {
          latestScreenshotDataUrl = stepResult.screenshotDataUrl;
        }

        if (this.stopLatch.isStopped() || signal.aborted || stopInCloud || leaseLost) {
          const wasSideEffecting = isSideEffectingStep(step);
          if (task.meta.target === "browser") {
            await this.browser.close().catch(() => undefined);
          }
          const nextStatus: ComputerTaskStatus =
            leaseLost || (wasSideEffecting && !stepResult.outcome.verified)
              ? "outcome_unknown"
              : "aborted";
          const abortCode = leaseLost
            ? "LEASE_LOST_DURING_EXECUTION"
            : this.stopLatch.getSnapshot().reason || "EMERGENCY_STOP_MID_STEP";
          await this.safeReport({
            taskId,
            leaseId,
            nextStatus,
            currentStepIndex,
            abortCode,
            outcomes,
            screenshotDataUrl: latestScreenshotDataUrl,
          });
          return { taskId, finalStatus: nextStatus, outcomes, abortCode };
        }

        if (!stepResult.outcome.verified) {
          const isSideEffect = isSideEffectingStep(step);
          const nextStatus: ComputerTaskStatus = isSideEffect
            ? "outcome_unknown"
            : "failed";
          const abortCode = stepResult.outcome.reason.slice(0, 64) || "STEP_VERIFICATION_FAILED";
          await this.safeReport({
            taskId,
            leaseId,
            nextStatus,
            currentStepIndex,
            abortCode,
            outcomes,
            screenshotDataUrl: latestScreenshotDataUrl,
          });
          return { taskId, finalStatus: nextStatus, outcomes, abortCode };
        }
      }

      await this.safeReport({
        taskId,
        leaseId,
        nextStatus: "completed",
        currentStepIndex: task.payload.steps.length - 1,
        outcomes,
        screenshotDataUrl: latestScreenshotDataUrl,
      });

      return {
        taskId,
        finalStatus: "completed",
        outcomes,
      };
    } finally {
      clearInterval(renewTimer);
      this.stopLatch.clearTaskAbortScope();
      // Never retain raw screenshots in memory after reporting
      latestScreenshotDataUrl = undefined;
    }
  }

  private async safeReport(params: {
    taskId: string;
    leaseId: string;
    nextStatus: ComputerTaskStatus;
    currentStepIndex: number;
    abortCode?: string;
    outcomes?: ComputerStepOutcome[];
    screenshotDataUrl?: string;
  }): Promise<void> {
    try {
      await this.client.reportProgress(params);
    } catch (err) {
      this.logger.warn("Failed to report task progress to backend", {
        taskId: params.taskId,
        nextStatus: params.nextStatus,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

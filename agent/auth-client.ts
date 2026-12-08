import crypto from "node:crypto";
import { computeAgentRequestSignature } from "@/lib/server/computer/agent-auth";
import type {
  AgentHeartbeatState,
  ComputerStepOutcome,
  ComputerTaskRecord,
  ComputerTaskStatus,
} from "@/lib/server/computer/types";

export interface AgentPollResponse {
  ecoStandby?: boolean;
  killSwitch?: boolean;
  stopReason?: string;
  task: ComputerTaskRecord | null;
  code?: string;
  retryAfterSeconds?: number;
}

export interface AgentLeaseResponse {
  ok: boolean;
  code?: string;
  leaseExpiresAt?: number;
}

export interface AgentReportResponse {
  ok: boolean;
  code?: string;
  status?: ComputerTaskStatus;
  terminal?: boolean;
}

export interface AgentStopResponse {
  ok: boolean;
  killConfirmed?: boolean;
  abortedQueued?: number;
  localStopRequired?: boolean;
  code?: string;
}

export class AgentHttpClient {
  private readonly backendUrl: string;
  private token: string;
  private readonly previousToken?: string;
  private readonly vercelBypassSecret?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly nowFn: () => number;

  constructor(params: {
    backendUrl: string;
    token: string;
    previousToken?: string;
    vercelBypassSecret?: string;
    timeoutMs?: number;
    fetchImpl?: typeof fetch;
    nowFn?: () => number;
  }) {
    this.backendUrl = params.backendUrl.replace(/\/+$/, "");
    this.token = params.token;
    this.previousToken = params.previousToken;
    this.vercelBypassSecret = params.vercelBypassSecret;
    this.timeoutMs = params.timeoutMs ?? 15_000;
    this.fetchImpl = params.fetchImpl || fetch;
    this.nowFn = params.nowFn || (() => Date.now());
  }

  private async signedPost<T>(
    pathname: string,
    bodyObj: Record<string, unknown>,
    tokenOverride?: string
  ): Promise<{ status: number; data: T; retryAfterSec?: number }> {
    const token = tokenOverride || this.token;
    const rawBody = JSON.stringify(bodyObj);
    const timestamp = String(this.nowFn());
    const nonce = crypto.randomBytes(16).toString("hex");
    const signature = computeAgentRequestSignature({
      token,
      timestamp,
      nonce,
      method: "POST",
      pathname,
      rawBody,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(`${this.backendUrl}${pathname}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "x-ultron-timestamp": timestamp,
          "x-ultron-nonce": nonce,
          "x-ultron-signature": signature,
          ...(this.vercelBypassSecret
            ? { "x-vercel-protection-bypass": this.vercelBypassSecret }
            : {}),
        },
        body: rawBody,
        signal: controller.signal,
      });

      const retryAfterRaw = res.headers.get("retry-after");
      const retryAfterSec = retryAfterRaw ? Number(retryAfterRaw) : undefined;
      const data = (await res.json().catch(() => ({}))) as T;

      // Support seamless token rotation if primary is rejected and previousToken is configured
      if (
        res.status === 401 &&
        !tokenOverride &&
        this.previousToken &&
        this.previousToken !== this.token
      ) {
        const retried = await this.signedPost<T>(
          pathname,
          bodyObj,
          this.previousToken
        );
        if (retried.status < 400) {
          this.token = this.previousToken;
        }
        return retried;
      }

      return {
        status: res.status,
        data,
        ...(Number.isFinite(retryAfterSec) ? { retryAfterSec } : {}),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  poll(params: {
    agentId: string;
    sweepQueue?: boolean;
    heartbeat: AgentHeartbeatState;
  }): Promise<{ status: number; data: AgentPollResponse; retryAfterSec?: number }> {
    return this.signedPost<AgentPollResponse>("/api/agent/poll", {
      agentId: params.agentId,
      sweepQueue: Boolean(params.sweepQueue),
      heartbeat: params.heartbeat,
    });
  }

  renewLease(params: {
    taskId: string;
    leaseId: string;
    currentStepIndex: number;
  }): Promise<{ status: number; data: AgentLeaseResponse; retryAfterSec?: number }> {
    return this.signedPost<AgentLeaseResponse>("/api/agent/lease", {
      taskId: params.taskId,
      leaseId: params.leaseId,
      currentStepIndex: params.currentStepIndex,
    });
  }

  reportProgress(params: {
    taskId: string;
    leaseId: string;
    nextStatus: ComputerTaskStatus;
    currentStepIndex: number;
    abortCode?: string;
    outcomes?: ComputerStepOutcome[];
    screenshotDataUrl?: string;
  }): Promise<{ status: number; data: AgentReportResponse; retryAfterSec?: number }> {
    return this.signedPost<AgentReportResponse>("/api/agent/report", {
      taskId: params.taskId,
      leaseId: params.leaseId,
      nextStatus: params.nextStatus,
      currentStepIndex: params.currentStepIndex,
      ...(params.abortCode ? { abortCode: params.abortCode } : {}),
      ...(params.outcomes ? { outcomes: params.outcomes } : {}),
      ...(params.screenshotDataUrl ? { screenshotDataUrl: params.screenshotDataUrl } : {}),
    });
  }

  triggerCloudStop(reason: string): Promise<{
    status: number;
    data: AgentStopResponse;
    retryAfterSec?: number;
  }> {
    return this.signedPost<AgentStopResponse>("/api/agent/stop", { reason });
  }
}

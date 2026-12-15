import { getCloudWorkerConfig } from "@/lib/env";
import type { ProductionJob } from "../production/types";

export interface WorkerDispatchResult {
  dispatched: boolean;
  workerMode: "local" | "github_actions";
  githubRunId?: number;
  message: string;
}

export interface WorkerRunStatus {
  status: "queued" | "in_progress" | "completed" | "cancelled" | "unknown";
  conclusion?: string | null;
  githubRunId?: number;
}

export interface ProductionWorkerProvider {
  readonly mode: "local" | "github_actions";
  isConfigured(): { available: boolean; reason?: string };
  dispatchJob(job: ProductionJob): Promise<WorkerDispatchResult>;
  getRunStatus(job: ProductionJob): Promise<WorkerRunStatus>;
  cancelRun(job: ProductionJob): Promise<{ cancelled: boolean; message: string }>;
}

export class LocalProductionWorkerProvider implements ProductionWorkerProvider {
  readonly mode = "local" as const;
  private readonly onRunLocal: (jobId: string) => void;

  constructor(onRunLocal: (jobId: string) => void) {
    this.onRunLocal = onRunLocal;
  }

  isConfigured() {
    if (process.env.VERCEL === "1") {
      return {
        available: false,
        reason: "Local Python/FFmpeg worker cannot run inside Vercel serverless functions.",
      };
    }
    return { available: true };
  }

  async dispatchJob(job: ProductionJob): Promise<WorkerDispatchResult> {
    const check = this.isConfigured();
    if (!check.available) {
      throw new Error(check.reason || "Local worker unavailable.");
    }
    this.onRunLocal(job.id);
    return {
      dispatched: true,
      workerMode: "local",
      message: "Dispatched to local Linux production pipeline.",
    };
  }

  async getRunStatus(): Promise<WorkerRunStatus> {
    return { status: "unknown" };
  }

  async cancelRun(): Promise<{ cancelled: boolean; message: string }> {
    return { cancelled: true, message: "Local pipeline abort signalled." };
  }
}

export class GitHubActionsProductionWorkerProvider
  implements ProductionWorkerProvider
{
  readonly mode = "github_actions" as const;
  private readonly fetchFn: typeof fetch;
  private readonly configOverride?: ReturnType<typeof getCloudWorkerConfig>;

  constructor(deps?: {
    fetchFn?: typeof fetch;
    configOverride?: ReturnType<typeof getCloudWorkerConfig>;
  }) {
    this.fetchFn = deps?.fetchFn ?? fetch;
    this.configOverride = deps?.configOverride;
  }

  private getCfg() {
    return this.configOverride ?? getCloudWorkerConfig();
  }

  isConfigured() {
    const cfg = this.getCfg();
    if (!cfg.configured) {
      return {
        available: false,
        reason:
          "GitHub Actions cloud worker is not configured (set ULTRON_WORKER_GITHUB_OWNER, ULTRON_WORKER_GITHUB_REPOSITORY, and ULTRON_WORKER_GITHUB_TOKEN).",
      };
    }
    return { available: true };
  }

  async dispatchJob(job: ProductionJob): Promise<WorkerDispatchResult> {
    const cfg = this.getCfg();
    if (!cfg.configured || !cfg.owner || !cfg.repository || !cfg.token) {
      throw new Error("GitHub Actions cloud worker is not configured.");
    }

    const url = `https://api.github.com/repos/${encodeURIComponent(
      cfg.owner
    )}/${encodeURIComponent(
      cfg.repository
    )}/actions/workflows/${encodeURIComponent(cfg.workflow)}/dispatches`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const res = await this.fetchFn(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          "User-Agent": "ULTRON-Studio-Dispatcher/1.0",
        },
        // Strictly send ONLY the opaque job_id — never secrets or private data
        body: JSON.stringify({
          ref: cfg.ref,
          inputs: {
            job_id: job.id,
          },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(
          `GitHub workflow dispatch failed (${res.status})${
            text ? `: ${text.slice(0, 180)}` : ""
          }`
        );
      }

      return {
        dispatched: true,
        workerMode: "github_actions",
        message: "Dispatched to GitHub Actions public ubuntu-latest worker.",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async getRunStatus(job: ProductionJob): Promise<WorkerRunStatus> {
    const cfg = this.getCfg();
    if (
      !cfg.configured ||
      !cfg.owner ||
      !cfg.repository ||
      !cfg.token ||
      !job.githubRunId
    ) {
      return { status: "unknown" };
    }

    const url = `https://api.github.com/repos/${encodeURIComponent(
      cfg.owner
    )}/${encodeURIComponent(cfg.repository)}/actions/runs/${job.githubRunId}`;

    const res = await this.fetchFn(url, {
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ULTRON-Studio-Dispatcher/1.0",
      },
    });
    if (!res.ok) {
      return { status: "unknown", githubRunId: job.githubRunId };
    }
    const data = (await res.json()) as {
      status?: string;
      conclusion?: string | null;
    };
    const raw = data.status;
    const mapped: WorkerRunStatus["status"] =
      raw === "queued" || raw === "in_progress" || raw === "completed"
        ? raw
        : "unknown";
    return {
      status:
        data.conclusion === "cancelled"
          ? "cancelled"
          : mapped,
      conclusion: data.conclusion ?? null,
      githubRunId: job.githubRunId,
    };
  }

  async cancelRun(
    job: ProductionJob
  ): Promise<{ cancelled: boolean; message: string }> {
    const cfg = this.getCfg();
    if (
      !cfg.configured ||
      !cfg.owner ||
      !cfg.repository ||
      !cfg.token ||
      !job.githubRunId
    ) {
      return {
        cancelled: false,
        message: "No GitHub run ID recorded; marked job cancelled in ULTRON.",
      };
    }

    const url = `https://api.github.com/repos/${encodeURIComponent(
      cfg.owner
    )}/${encodeURIComponent(cfg.repository)}/actions/runs/${job.githubRunId}/cancel`;

    const res = await this.fetchFn(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "ULTRON-Studio-Dispatcher/1.0",
      },
    });
    if (!res.ok && res.status !== 409) {
      return {
        cancelled: false,
        message: `GitHub run cancellation returned HTTP ${res.status}.`,
      };
    }
    return {
      cancelled: true,
      message: `Cancelled GitHub Actions run ${job.githubRunId}.`,
    };
  }
}

export function selectProductionWorkerProvider(params: {
  onRunLocal: (jobId: string) => void;
  forceCloud?: boolean;
}): ProductionWorkerProvider {
  const cfg = getCloudWorkerConfig();
  if (
    params.forceCloud ||
    cfg.isVercelProduction ||
    process.env.ULTRON_WORKER_PROVIDER === "github_actions"
  ) {
    return new GitHubActionsProductionWorkerProvider();
  }
  return new LocalProductionWorkerProvider(params.onRunLocal);
}

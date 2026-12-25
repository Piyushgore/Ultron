import {
  GOOGLE_DRIVE_FILE_SCOPE,
  getValidDriveAccessToken,
} from "./drive-oauth";
import { notifyJobReadyForReview } from "../notifications";
import { generateYouTubeMetadataPackage } from "../publishing/metadata";
import { readPersistedStrategy } from "../strategy/store";
import type { ContentIdea } from "../strategy/types";
import { generateOriginalProductionScript } from "../production/script-generator";
import {
  getProductionJob,
  listProductionJobs,
  saveProductionJob,
  type ProductionStoreDeps,
} from "../production/store";
import {
  resolvePresetDimensions,
  type DriveArtifactRecord,
  type ProductionJob,
  type ProductionJobStatus,
  type ProductionScript,
  type QualityReport,
} from "../production/types";
import {
  readDriveConfig,
  uploadJsonManifestToDrive,
  type DriveConnectionConfig,
} from "./drive";
import { getStudioNarrationSettings } from "../voice/studio-narration-settings";
import type { GitHubOidcClaims } from "./github-oidc";
import type { ProductionWorkerProvider } from "./worker-provider";

const HEARTBEAT_STALE_MS = 10 * 60 * 1000;

const ALLOWED_WORKER_PROGRESS_STATES = new Set<ProductionJobStatus>([
  "RESEARCHING",
  "SCRIPTING",
  "STORYBOARDING",
  "ASSET_GENERATION",
  "NARRATION",
  "RENDERING",
  "QUALITY_CHECK",
]);

function assertRunOwnership(job: ProductionJob, claims: GitHubOidcClaims) {
  const claimRunId = Number(claims.run_id);
  if (
    job.githubRunId !== undefined &&
    Number.isFinite(claimRunId) &&
    job.githubRunId !== claimRunId
  ) {
    throw new Error(
      `Job ${job.id} is owned by GitHub run ${job.githubRunId}, not ${claimRunId}.`
    );
  }
}

async function syncManifestToDriveBestEffort(
  job: ProductionJob,
  deps?: {
    storeDeps?: ProductionStoreDeps;
    driveConfig?: DriveConnectionConfig | null;
    accessToken?: string | null;
  }
) {
  try {
    const driveCfg = deps?.driveConfig ?? (await readDriveConfig());
    if (!driveCfg?.subfolders?.["07 - Project Data"]) return;
    const auth = deps?.accessToken
      ? { accessToken: deps.accessToken }
      : await getValidDriveAccessToken();
    if (!auth.accessToken) return;

    const uploaded = await uploadJsonManifestToDrive({
      accessToken: auth.accessToken,
      folderId: driveCfg.subfolders["07 - Project Data"],
      filename: `${job.id}-manifest.json`,
      existingFileId: job.driveManifestFileId,
      payload: {
        jobId: job.id,
        ideaId: job.ideaId,
        ideaTitle: job.ideaTitle,
        status: job.status,
        progressPct: job.progressPct,
        preset: job.preset,
        aspectRatio: job.aspectRatio,
        githubRunId: job.githubRunId,
        attemptNumber: job.attemptNumber,
        driveArtifacts: job.driveArtifacts || [],
        qualityReport: job.qualityReport || null,
        updatedAt: job.updatedAt,
      },
    });
    if (!job.driveManifestFileId && uploaded.id) {
      await saveProductionJob(
        { ...job, driveManifestFileId: uploaded.id },
        deps?.storeDeps
      );
    }
  } catch {
    // Non-fatal: encrypted vault remains canonical even if Drive manifest sync fails transiently
  }
}

export async function prepareAndDispatchCloudJob(params: {
  job: ProductionJob;
  provider: ProductionWorkerProvider;
  storeDeps?: ProductionStoreDeps;
  getIdeaById?: (ideaId: string) => Promise<ContentIdea | null>;
  requireDrive?: boolean;
}): Promise<ProductionJob> {
  const getIdea =
    params.getIdeaById ??
    (async (id: string) => {
      const s = await readPersistedStrategy();
      return s.ideas.find((i) => i.id === id) ?? null;
    });
  const idea = await getIdea(params.job.ideaId);
  if (!idea || idea.status !== "approved") {
    throw new Error("Only approved content ideas can enter video production.");
  }

  let driveCfg: DriveConnectionConfig | null = null;
  if (params.requireDrive !== false) {
    driveCfg = await readDriveConfig();
    if (!driveCfg?.parentFolderId || !driveCfg.subfolders?.["07 - Project Data"]) {
      throw new Error(
        "Google Drive ULTRON Studio folder is not connected and verified yet."
      );
    }
  }

  // Generate script server-side on ULTRON so the public worker never needs AI API keys
  let script = params.job.script;
  let researchSummary = params.job.researchSummary;
  let soundDesignPlan = params.job.soundDesignPlan;
  let languageFields = {
    narrationLanguage: params.job.narrationLanguage,
    subtitleLanguage: params.job.subtitleLanguage,
    onScreenTextLanguage: params.job.onScreenTextLanguage,
    titleLanguage: params.job.titleLanguage,
    descriptionLanguage: params.job.descriptionLanguage,
    languageSelectionReason: params.job.languageSelectionReason,
  };
  if (!script) {
    const generated = await generateOriginalProductionScript(idea, {
      languageOverride: languageFields.narrationLanguage,
    });
    script = generated.script;
    researchSummary = generated.researchSummary;
    soundDesignPlan = soundDesignPlan ?? generated.soundDesignPlan;
    languageFields = {
      narrationLanguage:
        languageFields.narrationLanguage ??
        generated.languageStrategy.narrationLanguage,
      subtitleLanguage:
        languageFields.subtitleLanguage ??
        generated.languageStrategy.subtitleLanguage,
      onScreenTextLanguage:
        languageFields.onScreenTextLanguage ??
        generated.languageStrategy.onScreenTextLanguage,
      titleLanguage:
        languageFields.titleLanguage ?? generated.languageStrategy.titleLanguage,
      descriptionLanguage:
        languageFields.descriptionLanguage ??
        generated.languageStrategy.descriptionLanguage,
      languageSelectionReason:
        languageFields.languageSelectionReason ??
        generated.languageStrategy.languageSelectionReason,
    };
  }

  const nowIso = new Date().toISOString();
  const preparedJob: ProductionJob = {
    ...params.job,
    ...languageFields,
    soundDesignPlan,
    workerMode: "github_actions",
    attemptNumber: (params.job.attemptNumber ?? params.job.retryCount) + 1,
    script,
    researchSummary,
    dispatchedAt: nowIso,
    updatedAt: nowIso,
    currentStageLabel: "Dispatching to GitHub Actions ubuntu-latest worker",
  };
  await saveProductionJob(preparedJob, params.storeDeps);

  try {
    const dispatch = await params.provider.dispatchJob(preparedJob);
    const afterDispatch: ProductionJob = {
      ...preparedJob,
      githubRunId: dispatch.githubRunId ?? preparedJob.githubRunId,
      currentStageLabel: "Waiting for GitHub Actions worker to start",
      updatedAt: new Date().toISOString(),
    };
    await saveProductionJob(afterDispatch, params.storeDeps);
    await syncManifestToDriveBestEffort(afterDispatch, {
      storeDeps: params.storeDeps,
      driveConfig: driveCfg,
    });
    return afterDispatch;
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Cloud worker dispatch failed.";
    const failed: ProductionJob = {
      ...preparedJob,
      status: "FAILED",
      failureCategory: "dispatch_error",
      retryEligible: preparedJob.retryCount < preparedJob.maxRetries,
      currentStageLabel: "Cloud dispatch failed",
      error: msg,
      updatedAt: new Date().toISOString(),
    };
    await saveProductionJob(failed, params.storeDeps);
    throw new Error(msg);
  }
}

export async function claimCloudProductionJob(params: {
  jobId: string;
  claims: GitHubOidcClaims;
  storeDeps?: ProductionStoreDeps;
  readDrive?: () => Promise<DriveConnectionConfig | null>;
}) {
  const job = await getProductionJob(params.jobId, params.storeDeps);
  if (!job) {
    throw new Error("Production job not found.");
  }
  if (job.workerMode === "local") {
    throw new Error("Local production jobs cannot be claimed by cloud workers.");
  }
  if (
    job.status === "CANCELLED" ||
    job.status === "READY_FOR_REVIEW" ||
    job.status === "FAILED"
  ) {
    throw new Error(`Production job cannot be claimed in status ${job.status}.`);
  }

  const claimRunId = Number(params.claims.run_id);
  if (!Number.isFinite(claimRunId)) {
    throw new Error("Invalid GitHub run_id claim.");
  }

  if (
    job.githubRunId !== undefined &&
    job.githubRunId !== claimRunId &&
    job.status !== "QUEUED"
  ) {
    throw new Error(
      `Job ${job.id} is already claimed by run ${job.githubRunId}.`
    );
  }

  const nowIso = new Date().toISOString();
  const claimed: ProductionJob = {
    ...job,
    workerMode: "github_actions",
    githubRunId: claimRunId,
    workerIdentity: `${params.claims.repository}@${params.claims.ref}`,
    startedAt: job.startedAt || nowIso,
    lastHeartbeatAt: nowIso,
    status: job.status === "QUEUED" ? "ASSET_GENERATION" : job.status,
    progressPct: Math.max(job.progressPct, 15),
    currentStageLabel: "Worker claimed job",
    updatedAt: nowIso,
  };
  await saveProductionJob(claimed, params.storeDeps);

  const driveConfig = await (params.readDrive ?? readDriveConfig)();
  const narrationSettings = await getStudioNarrationSettings().catch(() => null);
  const effectiveProvider =
    claimed.narrationProviderOverride ||
    narrationSettings?.defaultProvider ||
    "elevenlabs";
  const effectiveVoiceId =
    claimed.narrationVoiceOverride ||
    narrationSettings?.voiceByProvider?.[effectiveProvider] ||
    undefined;
  const presetSpec = resolvePresetDimensions(
    claimed.preset,
    claimed.aspectRatio
  );

  return {
    job: {
      id: claimed.id,
      ideaId: claimed.ideaId,
      ideaTitle: claimed.ideaTitle,
      format: claimed.format,
      aspectRatio: claimed.aspectRatio,
      preset: claimed.preset,
      presetSpec,
      captionMode: claimed.captionMode ?? "word_by_word",
      script: claimed.script,
      soundDesignPlan: claimed.soundDesignPlan || null,
      narrationProvider: effectiveProvider,
      narrationVoiceId: effectiveVoiceId,
      languageStrategy: {
        narrationLanguage: claimed.narrationLanguage || "english",
        subtitleLanguage: claimed.subtitleLanguage || "english",
        onScreenTextLanguage: claimed.onScreenTextLanguage || "english",
      },
      attemptNumber: claimed.attemptNumber ?? 1,
    },
    driveConfig: driveConfig
      ? {
          parentFolderId: driveConfig.parentFolderId,
          parentFolderName: driveConfig.parentFolderName,
          subfolders: driveConfig.subfolders,
        }
      : null,
  };
}

export async function updateCloudJobProgress(params: {
  jobId: string;
  claims: GitHubOidcClaims;
  status: ProductionJobStatus;
  progressPct: number;
  currentStageLabel: string;
  lastSuccessfulStage?: string;
  script?: ProductionScript;
  narrationProviderUsed?: ProductionJob["narrationProviderUsed"];
  storeDeps?: ProductionStoreDeps;
}): Promise<ProductionJob> {
  const job = await getProductionJob(params.jobId, params.storeDeps);
  if (!job) throw new Error("Production job not found.");
  assertRunOwnership(job, params.claims);
  if (job.status === "CANCELLED") {
    throw new Error("Job has been cancelled.");
  }
  if (!ALLOWED_WORKER_PROGRESS_STATES.has(params.status)) {
    throw new Error(`Invalid worker progress status: ${params.status}`);
  }

  const nowIso = new Date().toISOString();
  const next: ProductionJob = {
    ...job,
    status: params.status,
    progressPct: Math.min(99, Math.max(0, Math.round(params.progressPct))),
    currentStageLabel: params.currentStageLabel.slice(0, 140),
    lastSuccessfulStage: params.lastSuccessfulStage ?? job.lastSuccessfulStage,
    script: params.script ?? job.script,
    narrationProviderUsed:
      params.narrationProviderUsed ?? job.narrationProviderUsed,
    lastHeartbeatAt: nowIso,
    updatedAt: nowIso,
  };
  await saveProductionJob(next, params.storeDeps);
  return next;
}

export async function heartbeatCloudJob(params: {
  jobId: string;
  claims: GitHubOidcClaims;
  storeDeps?: ProductionStoreDeps;
}): Promise<{ ok: true; cancelled: boolean; lastHeartbeatAt: string }> {
  const job = await getProductionJob(params.jobId, params.storeDeps);
  if (!job) throw new Error("Production job not found.");
  assertRunOwnership(job, params.claims);

  const nowIso = new Date().toISOString();
  if (job.status === "CANCELLED") {
    return { ok: true, cancelled: true, lastHeartbeatAt: nowIso };
  }
  await saveProductionJob(
    { ...job, lastHeartbeatAt: nowIso, updatedAt: nowIso },
    params.storeDeps
  );
  return { ok: true, cancelled: false, lastHeartbeatAt: nowIso };
}

export async function completeCloudJob(params: {
  jobId: string;
  claims: GitHubOidcClaims;
  videoRef: string;
  subtitleRef?: string;
  qualityReport: QualityReport;
  driveArtifacts: DriveArtifactRecord[];
  script?: ProductionScript;
  narrationProviderUsed?: ProductionJob["narrationProviderUsed"];
  storeDeps?: ProductionStoreDeps;
}): Promise<ProductionJob> {
  const job = await getProductionJob(params.jobId, params.storeDeps);
  if (!job) throw new Error("Production job not found.");
  assertRunOwnership(job, params.claims);

  // Idempotent completion if callback is delivered twice
  if (job.status === "READY_FOR_REVIEW") {
    return job;
  }
  if (!params.qualityReport.overallPassed) {
    throw new Error("Cannot mark job READY_FOR_REVIEW when qualityReport failed.");
  }

  const nowIso = new Date().toISOString();
  const baseNext: ProductionJob = {
    ...job,
    status: "READY_FOR_REVIEW",
    progressPct: 100,
    currentStageLabel: "Draft uploaded to Google Drive and ready for review",
    lastSuccessfulStage: "QUALITY_CHECK",
    videoRef: params.videoRef,
    subtitleRef: params.subtitleRef,
    qualityReport: params.qualityReport,
    driveArtifacts: params.driveArtifacts,
    script: params.script ?? job.script,
    narrationProviderUsed:
      params.narrationProviderUsed ?? job.narrationProviderUsed,
    lastHeartbeatAt: nowIso,
    completedAt: nowIso,
    updatedAt: nowIso,
    error: undefined,
  };
  const next: ProductionJob = {
    ...baseNext,
    metadataPackage:
      job.metadataPackage ?? generateYouTubeMetadataPackage({ job: baseNext }),
  };
  await saveProductionJob(next, params.storeDeps);
  await syncManifestToDriveBestEffort(next, { storeDeps: params.storeDeps });
  await notifyJobReadyForReview({ job: next }).catch(() => {});
  return next;
}

export async function failCloudJob(params: {
  jobId: string;
  claims: GitHubOidcClaims;
  error: string;
  failureCategory?: ProductionJob["failureCategory"];
  retryEligible?: boolean;
  pauseJob?: boolean;
  storeDeps?: ProductionStoreDeps;
}): Promise<ProductionJob> {
  const job = await getProductionJob(params.jobId, params.storeDeps);
  if (!job) throw new Error("Production job not found.");
  assertRunOwnership(job, params.claims);
  if (job.status === "FAILED" || job.status === "CANCELLED" || job.status === "PAUSED") {
    return job;
  }

  const nowIso = new Date().toISOString();
  const nextStatus = params.pauseJob ? "PAUSED" : "FAILED";
  const next: ProductionJob = {
    ...job,
    status: nextStatus,
    currentStageLabel: params.pauseJob
      ? "Paused: ElevenLabs narration or quality requirement pending"
      : "Cloud production failed",
    error: params.error.slice(0, 400),
    failureCategory: params.failureCategory ?? "render_error",
    retryEligible:
      params.retryEligible ?? (params.pauseJob ? true : job.retryCount < job.maxRetries),
    lastHeartbeatAt: nowIso,
    updatedAt: nowIso,
  };
  await saveProductionJob(next, params.storeDeps);
  await syncManifestToDriveBestEffort(next, { storeDeps: params.storeDeps });
  return next;
}

export async function markCloudJobCancelled(params: {
  jobId: string;
  claims: GitHubOidcClaims;
  storeDeps?: ProductionStoreDeps;
}): Promise<ProductionJob> {
  const job = await getProductionJob(params.jobId, params.storeDeps);
  if (!job) throw new Error("Production job not found.");
  assertRunOwnership(job, params.claims);
  if (job.status === "CANCELLED") return job;

  const nowIso = new Date().toISOString();
  const next: ProductionJob = {
    ...job,
    status: "CANCELLED",
    failureCategory: "cancelled",
    currentStageLabel: "Worker confirmed cancellation",
    lastHeartbeatAt: nowIso,
    updatedAt: nowIso,
  };
  await saveProductionJob(next, params.storeDeps);
  return next;
}

export async function issueWorkerDriveAccessToken(params: {
  jobId: string;
  claims: GitHubOidcClaims;
  storeDeps?: ProductionStoreDeps;
  getAuth?: typeof getValidDriveAccessToken;
}): Promise<{ accessToken: string; expiresAt: number; scope: string }> {
  const job = await getProductionJob(params.jobId, params.storeDeps);
  if (!job) throw new Error("Production job not found.");
  assertRunOwnership(job, params.claims);
  if (
    job.status === "CANCELLED" ||
    job.status === "FAILED" ||
    job.status === "READY_FOR_REVIEW"
  ) {
    throw new Error("Cannot issue Drive token for an inactive or completed job.");
  }

  const { session, accessToken } = await (
    params.getAuth ?? getValidDriveAccessToken
  )();
  if (!session || !accessToken) {
    throw new Error("Google Drive session is not connected.");
  }
  if (!session.scopes.includes(GOOGLE_DRIVE_FILE_SCOPE)) {
    throw new Error("Google Drive drive.file scope is not authorized.");
  }

  // Strictly return short-lived accessToken ONLY — NEVER refreshToken!
  return {
    accessToken,
    expiresAt: session.expiresAt,
    scope: GOOGLE_DRIVE_FILE_SCOPE,
  };
}

export async function reconcileStaleCloudJobs(params?: {
  provider?: ProductionWorkerProvider;
  storeDeps?: ProductionStoreDeps;
  nowMs?: number;
}): Promise<ProductionJob[]> {
  const nowMs = params?.nowMs ?? Date.now();
  const jobs = await listProductionJobs(params?.storeDeps);
  const provider = params?.provider;

  const updatedList: ProductionJob[] = [];
  for (const job of jobs) {
    const isActiveCloud =
      job.workerMode === "github_actions" &&
      job.status !== "READY_FOR_REVIEW" &&
      job.status !== "FAILED" &&
      job.status !== "CANCELLED" &&
      job.status !== "PAUSED";

    if (!isActiveCloud) {
      updatedList.push(job);
      continue;
    }

    const refTime = new Date(
      job.lastHeartbeatAt || job.dispatchedAt || job.updatedAt
    ).getTime();
    if (!Number.isFinite(refTime) || nowMs - refTime < HEARTBEAT_STALE_MS) {
      updatedList.push(job);
      continue;
    }

    let reconciled = job;
    if (provider && job.githubRunId) {
      const run = await provider.getRunStatus(job).catch(() => ({
        status: "unknown" as const,
      }));
      if (run.status === "cancelled") {
        reconciled = {
          ...job,
          status: "CANCELLED",
          failureCategory: "cancelled",
          currentStageLabel: "Reconciled: GitHub run was cancelled",
          updatedAt: new Date(nowMs).toISOString(),
        };
      } else if (run.status === "completed") {
        reconciled = {
          ...job,
          status: "FAILED",
          failureCategory: "worker_timeout",
          retryEligible: job.retryCount < job.maxRetries,
          currentStageLabel: "Reconciled: GitHub run ended without completion callback",
          error: `GitHub run ${job.githubRunId} finished (${
            run.conclusion || "unknown"
          }) without reporting completion.`,
          updatedAt: new Date(nowMs).toISOString(),
        };
      }
    } else if (!job.githubRunId) {
      reconciled = {
        ...job,
        status: "FAILED",
        failureCategory: "worker_timeout",
        retryEligible: job.retryCount < job.maxRetries,
        currentStageLabel: "Worker failed to claim dispatched job",
        error: "Dispatched job was not claimed within heartbeat window.",
        updatedAt: new Date(nowMs).toISOString(),
      };
    }

    if (reconciled !== job) {
      await saveProductionJob(reconciled, params?.storeDeps);
    }
    updatedList.push(reconciled);
  }
  return updatedList;
}

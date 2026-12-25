import crypto from "node:crypto";
import {
  prepareAndDispatchCloudJob,
} from "../cloud/worker-jobs";
import {
  GitHubActionsProductionWorkerProvider,
  selectProductionWorkerProvider,
} from "../cloud/worker-provider";
import { notifyJobReadyForReview } from "../notifications";
import type { ContentLanguage } from "../language";
import { generateYouTubeMetadataPackage } from "../publishing/metadata";
import { readPersistedStrategy } from "../strategy/store";
import type { ContentIdea } from "../strategy/types";
import {
  generateProceduralSceneAssets,
  type AssetManagerDeps,
} from "./asset-manager";
import { generateSceneNarrations, type NarrationDeps } from "./narration";
import {
  inspectRenderedVideoQuality,
  type QualityControlDeps,
} from "./quality-control";
import { renderProductionDraft, type RendererDeps } from "./renderer";
import { validateProductionScript } from "./scene-planner";
import {
  generateOriginalProductionScript,
  type ScriptGeneratorDeps,
} from "./script-generator";
import {
  assertSufficientDiskSpace,
  cleanupJobArtifacts,
  ensureJobDir,
  getStudioArtifactsRoot,
} from "./storage";
import {
  getProductionJob,
  listProductionJobs,
  saveProductionJob,
  type ProductionStoreDeps,
} from "./store";
import { writeJobSubtitles } from "./subtitles";
import {
  resolvePresetDimensions,
  type CaptionMode,
  type ProductionJob,
  type ProductionScript,
  type RenderPresetId,
} from "./types";

const ACTIVE_STATUSES = new Set<ProductionJob["status"]>([
  "QUEUED",
  "RESEARCHING",
  "SCRIPTING",
  "STORYBOARDING",
  "ASSET_GENERATION",
  "NARRATION",
  "RENDERING",
  "QUALITY_CHECK",
]);

const NON_DUPLICATE_EXISTING_STATUSES = new Set<ProductionJob["status"]>([
  ...ACTIVE_STATUSES,
  "READY_FOR_REVIEW",
  "AWAITING_PUBLISH_APPROVAL",
  "APPROVED",
  "UPLOADING_TO_YOUTUBE",
  "PUBLISHED",
]);

const activeAbortControllers = new Map<string, AbortController>();

export interface ProductionServiceDeps {
  storeDeps?: ProductionStoreDeps;
  getIdeaById?: (ideaId: string) => Promise<ContentIdea | null>;
  scriptDeps?: ScriptGeneratorDeps;
  assetDeps?: AssetManagerDeps;
  narrationDeps?: NarrationDeps;
  rendererDeps?: RendererDeps;
  qcDeps?: QualityControlDeps;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  skipDiskCheck?: boolean;
  onRunLocal?: (jobId: string) => void;
}

async function defaultGetIdeaById(ideaId: string): Promise<ContentIdea | null> {
  const persisted = await readPersistedStrategy();
  return persisted.ideas.find((i) => i.id === ideaId) ?? null;
}

export async function runProductionPipeline(
  jobId: string,
  deps: ProductionServiceDeps = {}
): Promise<ProductionJob> {
  const env = deps.env ?? process.env;
  const nowFn = deps.now ?? (() => new Date());
  const storeDeps = deps.storeDeps ?? {};
  const controller = new AbortController();
  activeAbortControllers.set(jobId, controller);

  const persistStage = async (
    patch: Partial<ProductionJob>
  ): Promise<ProductionJob> => {
    const current = await getProductionJob(jobId, storeDeps);
    if (!current) {
      throw new Error("Production job disappeared during execution.");
    }
    const next: ProductionJob = {
      ...current,
      ...patch,
      updatedAt: nowFn().toISOString(),
    };
    await saveProductionJob(next, storeDeps);
    return next;
  };

  try {
    let job = await getProductionJob(jobId, storeDeps);
    if (!job) throw new Error("Production job not found.");

    const getIdea = deps.getIdeaById ?? defaultGetIdeaById;
    const idea = await getIdea(job.ideaId);
    if (!idea || idea.status !== "approved") {
      throw new Error(
        "Production is restricted to approved content ideas only."
      );
    }

    if (!deps.skipDiskCheck) {
      await assertSufficientDiskSpace(getStudioArtifactsRoot(env));
    }
    await ensureJobDir(jobId, env);

    const presetSpec = resolvePresetDimensions(job.preset, job.aspectRatio);

    // 1. RESEARCHING & SCRIPTING
    if (!job.script || !job.script.editedByUser) {
      job = await persistStage({
        status: "RESEARCHING",
        progressPct: 12,
        currentStageLabel: "Grounding topic & brief requirements",
        error: undefined,
      });
      const { script, researchSummary, languageStrategy, soundDesignPlan } =
        await generateOriginalProductionScript(idea, {
          ...deps.scriptDeps,
          languageOverride:
            deps.scriptDeps?.languageOverride ?? job.narrationLanguage,
        });
      job = await persistStage({
        status: "SCRIPTING",
        progressPct: 25,
        currentStageLabel: "Generating original script",
        researchSummary,
        script,
        narrationLanguage: languageStrategy.narrationLanguage,
        subtitleLanguage: languageStrategy.subtitleLanguage,
        onScreenTextLanguage: languageStrategy.onScreenTextLanguage,
        titleLanguage: languageStrategy.titleLanguage,
        descriptionLanguage: languageStrategy.descriptionLanguage,
        languageSelectionReason: languageStrategy.languageSelectionReason,
        soundDesignPlan,
      });
    }

    // 2. STORYBOARDING
    job = await persistStage({
      status: "STORYBOARDING",
      progressPct: 35,
      currentStageLabel: "Validating scene storyboard & camera cues",
    });
    const validatedScript = validateProductionScript(job.script!);

    // 3. ASSET_GENERATION (sequential procedural scenes)
    job = await persistStage({
      status: "ASSET_GENERATION",
      progressPct: 50,
      currentStageLabel: "Rendering procedural 3D/HUD scene assets sequentially",
    });
    const scenesWithVisuals = await generateProceduralSceneAssets({
      jobId,
      scenes: validatedScript.scenes,
      preset: presetSpec,
      signal: controller.signal,
      deps: { ...deps.assetDeps, env },
    });

    // 4. NARRATION (Kokoro am_michael -> Piper fallback, sequential per scene)
    job = await persistStage({
      status: "NARRATION",
      progressPct: 68,
      currentStageLabel: "Synthesizing scene-aligned narration",
      script: { ...validatedScript, scenes: scenesWithVisuals },
    });
    const { scenes: scenesWithAudio, providerUsed } =
      await generateSceneNarrations({
        jobId,
        scenes: scenesWithVisuals,
        signal: controller.signal,
        deps: { ...deps.narrationDeps, env },
      });

    // 5. SUBTITLES & RENDERING
    const { subtitleRef } = await writeJobSubtitles({
      jobId,
      scenes: scenesWithAudio,
      env,
    });
    const totalEstimatedSeconds = scenesWithAudio.reduce(
      (s, sc) => s + sc.durationSeconds,
      0
    );
    const completedScript: ProductionScript = {
      ...validatedScript,
      scenes: scenesWithAudio,
      totalEstimatedSeconds,
    };

    job = await persistStage({
      status: "RENDERING",
      progressPct: 82,
      currentStageLabel: `Encoding ${presetSpec.label} via FFmpeg`,
      script: completedScript,
      subtitleRef,
      narrationProviderUsed: providerUsed,
    });

    const { videoRef } = await renderProductionDraft({
      jobId,
      scenes: scenesWithAudio,
      preset: presetSpec,
      subtitleRef,
      signal: controller.signal,
      deps: { ...deps.rendererDeps, env },
    });

    // 6. QUALITY_CHECK
    job = await persistStage({
      status: "QUALITY_CHECK",
      progressPct: 94,
      currentStageLabel: "Inspecting rendered MP4 via FFprobe & FFmpeg",
      videoRef,
    });

    const qualityReport = await inspectRenderedVideoQuality({
      jobId,
      videoRef,
      subtitleRef,
      scenes: scenesWithAudio,
      preset: presetSpec,
      deps: { ...deps.qcDeps, env },
    });

    if (!qualityReport.overallPassed) {
      const failedDetail = qualityReport.checks
        .filter((c) => c.status === "fail")
        .map((c) => c.detail)
        .join("; ");
      return await persistStage({
        status: "FAILED",
        progressPct: 94,
        currentStageLabel: "Quality control failed",
        qualityReport,
        error: failedDetail || "Rendered draft failed quality control checks.",
      });
    }

    const completedAt = nowFn().toISOString();
    const readyJob = await persistStage({
      status: "READY_FOR_REVIEW",
      progressPct: 100,
      currentStageLabel: "Draft verified and ready for review",
      qualityReport,
      completedAt,
      error: undefined,
    });
    const metadataPackage =
      readyJob.metadataPackage ??
      generateYouTubeMetadataPackage({ job: readyJob, now: nowFn });
    const finalJob = await persistStage({ metadataPackage });
    await notifyJobReadyForReview({ job: finalJob }).catch(() => {});
    return finalJob;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      return await persistStage({
        status: "CANCELLED",
        currentStageLabel: "Production cancelled",
        error: "Cancelled by operator.",
      });
    }
    const msg = err instanceof Error ? err.message : "Video production failed.";
    return await persistStage({
      status: "FAILED",
      currentStageLabel: "Production failed",
      error: msg,
    });
  } finally {
    activeAbortControllers.delete(jobId);
  }
}

export async function startProductionForIdea(
  params: {
    ideaId: string;
    preset?: RenderPresetId;
    captionMode?: CaptionMode;
    languageOverride?: ContentLanguage;
    runSynchronously?: boolean;
    narrationProviderOverride?:
      | "elevenlabs"
      | "kokoro_cloud"
      | "piper_cloud"
      | "kokoro_local"
      | "piper_local";
    narrationVoiceOverride?: string;
  },
  deps: ProductionServiceDeps = {}
): Promise<ProductionJob> {
  const storeDeps = deps.storeDeps ?? {};
  const nowFn = deps.now ?? (() => new Date());
  const getIdea = deps.getIdeaById ?? defaultGetIdeaById;
  const idea = await getIdea(params.ideaId);

  if (!idea) {
    throw new Error("Content idea not found.");
  }
  if (idea.status !== "approved") {
    throw new Error(
      "Only approved content ideas can enter video production."
    );
  }

  const existingJobs = await listProductionJobs(storeDeps);
  const duplicateActive = existingJobs.find(
    (j) => j.ideaId === idea.id && ACTIVE_STATUSES.has(j.status)
  );
  if (duplicateActive) {
    throw new Error(
      `Production job ${duplicateActive.id} is already active for this idea.`
    );
  }

  // Phase 7 portrait invariant: new Shorts ALWAYS use 9:16 1080x1920 30 FPS
  const aspectRatio: "9:16" | "16:9" =
    idea.format === "3d_animated_short" ||
    idea.productionBrief.targetAspectRatio === "9:16"
      ? "9:16"
      : idea.productionBrief.targetAspectRatio;
  const defaultPreset: RenderPresetId =
    aspectRatio === "9:16"
      ? "final_shorts_1080x1920"
      : params.preset ?? "final_landscape_1920x1080";
  const captionMode: CaptionMode =
    params.captionMode === "none" ? "none" : "word_by_word";
  const nowIso = nowFn().toISOString();
  const langStrategy = params.languageOverride
    ? {
        narrationLanguage: params.languageOverride,
        subtitleLanguage: params.languageOverride,
        onScreenTextLanguage: params.languageOverride,
        titleLanguage: params.languageOverride,
        descriptionLanguage: params.languageOverride,
        languageSelectionReason: `Explicitly set by user (${params.languageOverride}).`,
      }
    : idea.productionBrief.languageStrategy;
  const job: ProductionJob = {
    id: `prod-${crypto.randomUUID().slice(0, 8)}`,
    ideaId: idea.id,
    ideaTitle: idea.title,
    format: idea.format,
    aspectRatio,
    preset: defaultPreset,
    captionMode,
    status: "QUEUED",
    progressPct: 5,
    currentStageLabel: "Queued for local production",
    retryCount: 0,
    maxRetries: 2,
    narrationLanguage: langStrategy?.narrationLanguage,
    subtitleLanguage: langStrategy?.subtitleLanguage,
    onScreenTextLanguage: langStrategy?.onScreenTextLanguage,
    titleLanguage: langStrategy?.titleLanguage,
    descriptionLanguage: langStrategy?.descriptionLanguage,
    languageSelectionReason: langStrategy?.languageSelectionReason,
    narrationProviderOverride: params.narrationProviderOverride,
    narrationVoiceOverride: params.narrationVoiceOverride,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await saveProductionJob(job, storeDeps);

  if (params.runSynchronously) {
    if (envOrVercel()) {
      throw new Error(
        "CLOUD_WORKER_NOT_CONFIGURED: Local synchronous rendering is unsupported on Vercel."
      );
    }
    return runProductionPipeline(job.id, deps);
  }

  const provider = selectProductionWorkerProvider({
    onRunLocal:
      deps.onRunLocal ??
      ((id) => {
        void runProductionPipeline(id, deps);
      }),
  });

  if (provider.mode === "github_actions") {
    const cfg = provider.isConfigured();
    if (!cfg.available) {
      const errMsg = `CLOUD_WORKER_NOT_CONFIGURED: ${
        cfg.reason ||
        "Configure ULTRON_WORKER_GITHUB_OWNER, ULTRON_WORKER_GITHUB_REPOSITORY, and ULTRON_WORKER_GITHUB_TOKEN on Vercel."
      }`;
      await saveProductionJob(
        {
          ...job,
          workerMode: "github_actions",
          status: "FAILED",
          failureCategory: "dispatch_error",
          retryEligible: true,
          currentStageLabel: "Cloud worker not configured",
          error: errMsg,
          updatedAt: nowFn().toISOString(),
        },
        storeDeps
      );
      throw new Error(errMsg);
    }
    return prepareAndDispatchCloudJob({
      job,
      provider,
      storeDeps,
      getIdeaById: deps.getIdeaById,
    });
  }

  await provider.dispatchJob(job);
  return { ...job, workerMode: "local" };
}

function envOrVercel(): boolean {
  return process.env.VERCEL === "1";
}

export async function cancelProductionJob(
  jobId: string,
  deps: ProductionServiceDeps = {}
): Promise<ProductionJob> {
  const storeDeps = deps.storeDeps ?? {};
  const controller = activeAbortControllers.get(jobId);
  if (controller) {
    controller.abort();
  }
  const job = await getProductionJob(jobId, storeDeps);
  if (!job) throw new Error("Production job not found.");

  if (job.workerMode === "github_actions" && job.githubRunId) {
    const cloudProvider = new GitHubActionsProductionWorkerProvider();
    await cloudProvider.cancelRun(job).catch(() => {});
  }

  const next: ProductionJob = {
    ...job,
    status: "CANCELLED",
    failureCategory: "cancelled",
    currentStageLabel: "Cancelled by operator",
    updatedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };
  await saveProductionJob(next, storeDeps);
  await cleanupJobArtifacts(jobId, deps.env);
  return next;
}

export async function retryProductionJob(
  jobId: string,
  params?: { runSynchronously?: boolean },
  deps: ProductionServiceDeps = {}
): Promise<ProductionJob> {
  const storeDeps = deps.storeDeps ?? {};
  const job = await getProductionJob(jobId, storeDeps);
  if (!job) throw new Error("Production job not found.");
  if (ACTIVE_STATUSES.has(job.status)) {
    throw new Error("Cannot retry an active production job.");
  }
  if (job.retryCount >= job.maxRetries) {
    throw new Error(
      `Retry limit reached (${job.retryCount}/${job.maxRetries}).`
    );
  }

  const next: ProductionJob = {
    ...job,
    status: "QUEUED",
    progressPct: 5,
    currentStageLabel: "Retrying production job",
    retryCount: job.retryCount + 1,
    error: undefined,
    updatedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };
  await saveProductionJob(next, storeDeps);

  if (params?.runSynchronously) {
    return runProductionPipeline(job.id, deps);
  }

  const provider = selectProductionWorkerProvider({
    onRunLocal:
      deps.onRunLocal ??
      ((id) => {
        void runProductionPipeline(id, deps);
      }),
  });
  if (provider.mode === "github_actions") {
    const cfg = provider.isConfigured();
    if (!cfg.available) {
      const errMsg = `CLOUD_WORKER_NOT_CONFIGURED: ${
        cfg.reason || "Cloud worker is not configured."
      }`;
      await saveProductionJob(
        {
          ...next,
          workerMode: "github_actions",
          status: "FAILED",
          failureCategory: "dispatch_error",
          currentStageLabel: "Cloud worker not configured",
          error: errMsg,
          updatedAt: (deps.now ?? (() => new Date()))().toISOString(),
        },
        storeDeps
      );
      throw new Error(errMsg);
    }
    return prepareAndDispatchCloudJob({
      job: next,
      provider,
      storeDeps,
      getIdeaById: deps.getIdeaById,
    });
  }

  await provider.dispatchJob(next);
  return next;
}

export async function ensureProductionStartedForApprovedIdea(
  params: {
    ideaId: string;
    preset?: RenderPresetId;
  },
  deps: ProductionServiceDeps = {}
): Promise<{ job: ProductionJob | null; alreadyExisted: boolean; error?: string }> {
  const storeDeps = deps.storeDeps ?? {};
  const existingJobs = await listProductionJobs(storeDeps);
  const existing = existingJobs.find(
    (j) => j.ideaId === params.ideaId && NON_DUPLICATE_EXISTING_STATUSES.has(j.status)
  );
  if (existing) {
    return { job: existing, alreadyExisted: true };
  }

  try {
    const job = await startProductionForIdea(
      {
        ideaId: params.ideaId,
        preset: params.preset ?? "final_shorts_1080x1920",
      },
      deps
    );
    return { job, alreadyExisted: false };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : "Failed to start production job.";
    const updatedJobs = await listProductionJobs(storeDeps).catch(() => []);
    const failedJob =
      updatedJobs.find((j) => j.ideaId === params.ideaId && j.status === "FAILED") ??
      null;
    return { job: failedJob, alreadyExisted: false, error: message };
  }
}

export async function updateProductionJobScript(
  params: {
    jobId: string;
    script: ProductionScript;
  },
  deps: ProductionServiceDeps = {}
): Promise<ProductionJob> {
  const storeDeps = deps.storeDeps ?? {};
  const job = await getProductionJob(params.jobId, storeDeps);
  if (!job) throw new Error("Production job not found.");
  if (ACTIVE_STATUSES.has(job.status)) {
    throw new Error("Cannot edit script while production is running.");
  }

  const validated = validateProductionScript({
    ...params.script,
    editedByUser: true,
  });

  const next: ProductionJob = {
    ...job,
    script: validated,
    updatedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };
  await saveProductionJob(next, storeDeps);
  return next;
}

import type { StrategyFormatId } from "../strategy/types";

export type ProductionJobStatus =
  | "QUEUED"
  | "RESEARCHING"
  | "SCRIPTING"
  | "STORYBOARDING"
  | "ASSET_GENERATION"
  | "NARRATION"
  | "RENDERING"
  | "QUALITY_CHECK"
  | "READY_FOR_REVIEW"
  | "FAILED"
  | "CANCELLED"
  | "PAUSED";

export type RenderPresetId =
  | "preview_480p"
  | "low_mem_720p"
  | "final_shorts_1080x1920"
  | "final_landscape_1920x1080";

export interface RenderPresetSpec {
  id: RenderPresetId;
  label: string;
  width: number;
  height: number;
  fps: number;
  crf: number;
  maxThreads: number;
}

export type ProceduralAssetType =
  | "procedural_3d_grid"
  | "procedural_orbital"
  | "procedural_waveform"
  | "procedural_hud_card";

export interface ProductionScene {
  index: number;
  title: string;
  durationSeconds: number;
  narrationText: string;
  subtitleText: string;
  cameraDirection:
    | "slow_push_in"
    | "slow_pull_out"
    | "pan_right"
    | "static_focus";
  visualDescription: string;
  lightingDirection: string;
  animationDirection: string;
  sfxRequirement: string;
  assetType: ProceduralAssetType;
  visualAssetRef?: string;
  audioAssetRef?: string;
  actualAudioDurationSeconds?: number;
}

export interface ProductionScript {
  title: string;
  hook: string;
  scenes: ProductionScene[];
  totalEstimatedSeconds: number;
  factualNotes: string[];
  editedByUser?: boolean;
}

export interface QualityCheckItem {
  name: string;
  status: "pass" | "fail" | "warn" | "unavailable";
  detail: string;
}

export interface QualityReport {
  overallPassed: boolean;
  checkedAt: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudioStream: boolean;
  blackFrameDetected: boolean | null;
  clippingDetected: boolean | null;
  checks: QualityCheckItem[];
  warnings: string[];
  suggestedCorrections: string[];
}

export interface DriveArtifactRecord {
  filename: string;
  driveFileId: string;
  subfolder: string;
  sha256?: string;
  sizeBytes?: number;
}

export interface ProductionJob {
  id: string;
  ideaId: string;
  ideaTitle: string;
  format: StrategyFormatId;
  aspectRatio: "9:16" | "16:9";
  preset: RenderPresetId;
  status: ProductionJobStatus;
  progressPct: number;
  currentStageLabel: string;
  retryCount: number;
  maxRetries: number;
  error?: string;
  researchSummary?: string;
  script?: ProductionScript;
  subtitleRef?: string;
  videoRef?: string;
  qualityReport?: QualityReport;
  narrationProviderUsed?: "kokoro_local" | "piper_local";
  // Cloud worker & Drive metadata (Phase 3 Web-First Cloud Upgrade)
  workerMode?: "local" | "github_actions";
  githubRunId?: number;
  workerIdentity?: string;
  attemptNumber?: number;
  lastHeartbeatAt?: string;
  startedAt?: string;
  dispatchedAt?: string;
  lastSuccessfulStage?: string;
  failureCategory?:
    | "dispatch_error"
    | "worker_timeout"
    | "narration_error"
    | "render_error"
    | "drive_upload_error"
    | "qc_failed"
    | "cancelled";
  retryEligible?: boolean;
  driveManifestFileId?: string;
  driveArtifacts?: DriveArtifactRecord[];
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface ExternalVisualAdapterConfig {
  enabled: false;
  provider: string;
  estimatedCostPerUnitUsd: number;
  requiresExplicitUserApproval: true;
}

export const RENDER_PRESETS: Record<RenderPresetId, RenderPresetSpec> = {
  preview_480p: {
    id: "preview_480p",
    label: "Preview (480p CPU-Friendly)",
    width: 854,
    height: 480,
    fps: 24,
    crf: 26,
    maxThreads: 2,
  },
  low_mem_720p: {
    id: "low_mem_720p",
    label: "Low-Memory HD (720p)",
    width: 1280,
    height: 720,
    fps: 24,
    crf: 24,
    maxThreads: 2,
  },
  final_shorts_1080x1920: {
    id: "final_shorts_1080x1920",
    label: "Final Shorts (1080x1920, 30 FPS)",
    width: 1080,
    height: 1920,
    fps: 30,
    crf: 22,
    maxThreads: 2,
  },
  final_landscape_1920x1080: {
    id: "final_landscape_1920x1080",
    label: "Final Landscape (1920x1080, 30 FPS)",
    width: 1920,
    height: 1080,
    fps: 30,
    crf: 22,
    maxThreads: 2,
  },
};

export function resolvePresetDimensions(
  presetId: RenderPresetId,
  aspectRatio: "9:16" | "16:9"
): RenderPresetSpec {
  const base = RENDER_PRESETS[presetId];
  if (presetId === "preview_480p") {
    return aspectRatio === "9:16"
      ? { ...base, width: 480, height: 854 }
      : { ...base, width: 854, height: 480 };
  }
  if (presetId === "low_mem_720p") {
    return aspectRatio === "9:16"
      ? { ...base, width: 720, height: 1280 }
      : { ...base, width: 1280, height: 720 };
  }
  return base;
}

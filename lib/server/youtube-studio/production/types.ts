import type { ContentLanguage } from "../language";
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
  | "AWAITING_PUBLISH_APPROVAL"
  | "APPROVED"
  | "UPLOADING_TO_YOUTUBE"
  | "PUBLISHED"
  | "PUBLISH_FAILED"
  | "FAILED"
  | "CANCELLED"
  | "PAUSED";

export type CaptionMode = "word_by_word" | "none";

export type VisualSubjectCategory =
  | "space"
  | "ai_tech"
  | "science"
  | "history"
  | "business"
  | "storytelling"
  | "abstract";

export type VisualStyle =
  | "cinematic_environment"
  | "technical_diagram"
  | "historical_scene"
  | "data_visualization"
  | "presenter_callout";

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

export type AnimationTemplateId =
  | "cinematic_3d_env"
  | "animated_diagram"
  | "moving_timeline"
  | "particle_energy"
  | "camera_parallax"
  | "animated_stats"
  | "scene_transition"
  | "object_reveal"
  | "story_sequence";

export type SoundEffectType =
  | "whoosh"
  | "impact"
  | "riser"
  | "transition"
  | "reveal"
  | "chime"
  | "footstep"
  | "heartbeat"
  | "data_blip"
  | "thunder"
  | "none";

export type SceneTransitionType =
  | "cut"
  | "crossfade"
  | "whip_pan"
  | "iris_reveal"
  | "dip_to_black";

export interface CharacterPosition {
  x: number;
  y: number;
  scale?: number;
  facing?: "left" | "right";
}

export interface SoundDesignSceneCue {
  sceneIndex: number;
  effectType: SoundEffectType;
  timing: "start" | "mid" | "end";
  optional: boolean;
}

export interface SoundDesignPlan {
  enabled: boolean;
  ambientBed: "dark_cyber_pad" | "warm_documentary_pad" | "none";
  musicStyle: string;
  duckingDb: number;
  normalizeLufs: number;
  sceneCues: SoundDesignSceneCue[];
}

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
  visualPurpose?: string;
  visualSubject?: VisualSubjectCategory;
  visualStyle?: VisualStyle;
  showPresenter?: boolean;
  assetIds?: string[];
  onScreenText?: string;
  animationTemplate?: AnimationTemplateId;
  characterId?: string;
  characterPosition?: CharacterPosition;
  characterAction?: string;
  characterExpression?: string;
  environmentSetting?: string;
  environmentProps?: string[];
  cameraMovement?: string;
  transitionType?: SceneTransitionType;
  continuityTag?: string;
  lightingDirection: string;
  animationDirection: string;
  sfxRequirement: string;
  sfxCue?: SoundEffectType;
  sfxTiming?: "start" | "mid" | "end";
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
  storyboardSummary?: string;
  assetContinuityMap?: Record<string, string[]>;
  languageValidation?: {
    valid: boolean;
    targetLanguage: ContentLanguage;
    issues: string[];
  };
}

export interface QualityCheckItem {
  name: string;
  status: "pass" | "fail" | "warn" | "unavailable";
  detail: string;
}

export interface QualityReport {
  overallPassed: boolean;
  status?: "PASSED" | "PASSED_WITH_WARNINGS" | "FAILED";
  captionMode?: CaptionMode;
  qualityScore?: number; // 0-100
  scoreReasons?: string[];
  checkedAt: string;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  hasAudioStream: boolean;
  blackFrameDetected: boolean | null;
  frozenFrameDetected?: boolean | null;
  captionClippingDetected?: boolean | null;
  assetIntegrityValid?: boolean | null;
  clippingDetected: boolean | null;
  unexpectedSilenceDetected?: boolean | null;
  subtitleTimingValid?: boolean | null;
  unicodeSubtitleValid?: boolean | null;
  subtitleSafeZoneValid?: boolean | null;
  motionDetected?: boolean | null;
  characterConsistencyValid?: boolean | null;
  sceneContinuityValid?: boolean | null;
  languageConsistent?: boolean | null;
  checks: QualityCheckItem[];
  warnings: string[];
  suggestedCorrections: string[];
}

export interface YouTubeMetadataPackage {
  version: number;
  title: string;
  alternativeTitles: string[];
  description: string;
  hashtags: string[];
  tags: string[];
  categoryId: string;
  language: ContentLanguage;
  defaultLanguage: string;
  defaultAudioLanguage: string;
  suggestedPlaylist: string | null;
  suggestedPublishTimeIso: string | null;
  publishTimeReason: string;
  thumbnailRef: string | null;
  thumbnailApproved: boolean;
  updatedAt: string;
}

export interface PublishingRecord {
  privacyStatus: "private" | "unlisted" | "public";
  scheduledPublishAt?: string | null;
  approvedAt?: string;
  approvedMetadataVersion?: number;
  uploadIdempotencyKey?: string;
  youtubeVideoId?: string;
  youtubeUrl?: string;
  publishedAt?: string;
  approvedMetadataSnapshot?: YouTubeMetadataPackage;
  lastError?: string;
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
  narrationProviderUsed?:
    | "elevenlabs"
    | "kokoro_cloud"
    | "piper_cloud"
    | "kokoro_local"
    | "piper_local";
  narrationProviderOverride?:
    | "elevenlabs"
    | "kokoro_cloud"
    | "piper_cloud"
    | "kokoro_local"
    | "piper_local";
  narrationVoiceOverride?: string;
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
  // Phase 5 Multilingual, Sound Design, Metadata & Publishing
  narrationLanguage?: ContentLanguage;
  subtitleLanguage?: ContentLanguage;
  onScreenTextLanguage?: ContentLanguage;
  titleLanguage?: ContentLanguage;
  descriptionLanguage?: ContentLanguage;
  languageSelectionReason?: string;
  captionMode?: CaptionMode;
  soundDesignPlan?: SoundDesignPlan;
  metadataPackage?: YouTubeMetadataPackage;
  publishing?: PublishingRecord;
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
    label: "Preview (480p, 30 FPS CPU-Friendly)",
    width: 854,
    height: 480,
    fps: 30,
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
  // Phase 7 invariant: ALL 9:16 Shorts MUST render at strict 1080x1920, 30 FPS.
  // Never downgrade Shorts to 480x854 or 720x1280.
  if (aspectRatio === "9:16") {
    return RENDER_PRESETS.final_shorts_1080x1920;
  }
  if (presetId === "preview_480p") {
    return { ...base, width: 854, height: 480, fps: 30 };
  }
  if (presetId === "low_mem_720p") {
    return { ...base, width: 1280, height: 720, fps: 30 };
  }
  return RENDER_PRESETS.final_landscape_1920x1080;
}

export function assertShortsPortraitSpec(spec: {
  width: number;
  height: number;
  fps: number;
}): void {
  if (spec.width !== 1080 || spec.height !== 1920) {
    throw new Error(
      `Shorts output must be 1080x1920 portrait; got ${spec.width}x${spec.height}.`
    );
  }
  if (spec.fps < 30) {
    throw new Error(`Shorts output must be at least 30 FPS; got ${spec.fps}.`);
  }
}

export type HeavyOperationKind =
  | "none"
  | "multi_step_orchestration"
  | "video_rendering"
  | "media_processing"
  | "document_ocr";

export interface HeavyOperationMetadata {
  isHeavy: boolean;
  kind: HeavyOperationKind;
  label: string | null;
}

const VIDEO_RENDER_RE =
  /\b(render(?:ing)? video|produce (?:a )?(?:video|short)|generate (?:a )?(?:video|short)|video production|youtube short)\b/i;
const MEDIA_HEAVY_RE =
  /\b(ffmpeg|transcod|audio mix|synthesize video|batch process|deep audit)\b/i;
const MULTI_STEP_RE =
  /\b(and then|after that|check .* and .*(?:summarize|reply|schedule|draft)|audit .* and )\b/i;

/**
 * Classifies whether an operation is genuinely heavy based on explicit task metadata
 * (never arbitrary elapsed-time thresholds alone).
 */
export function classifyHeavyOperation(params: {
  message?: string;
  isScanningDoc?: boolean;
  docMimeType?: string;
  stepsExecuted?: number;
  activeVideoJobs?: number;
}): HeavyOperationMetadata {
  if ((params.activeVideoJobs ?? 0) > 0) {
    return {
      isHeavy: true,
      kind: "video_rendering",
      label: "VIDEO RENDERING // CLOUD PIPELINE",
    };
  }
  if (params.isScanningDoc) {
    const isImageOrPdf =
      Boolean(params.docMimeType?.startsWith("image/")) ||
      params.docMimeType === "application/pdf";
    if (isImageOrPdf) {
      return {
        isHeavy: true,
        kind: "document_ocr",
        label: "DOCUMENT OCR // EXTRACTION",
      };
    }
  }
  if ((params.stepsExecuted ?? 0) > 1) {
    return {
      isHeavy: true,
      kind: "multi_step_orchestration",
      label: `MULTI-STEP ORCHESTRATION // ${params.stepsExecuted} STEPS`,
    };
  }
  const msg = (params.message || "").trim();
  if (msg) {
    if (VIDEO_RENDER_RE.test(msg)) {
      return {
        isHeavy: true,
        kind: "video_rendering",
        label: "VIDEO PRODUCTION // HEAVY COMPUTE",
      };
    }
    if (MEDIA_HEAVY_RE.test(msg)) {
      return {
        isHeavy: true,
        kind: "media_processing",
        label: "MEDIA PROCESSING // HEAVY COMPUTE",
      };
    }
    if (MULTI_STEP_RE.test(msg)) {
      return {
        isHeavy: true,
        kind: "multi_step_orchestration",
        label: "MULTI-STEP TOOL ORCHESTRATION",
      };
    }
  }
  return {
    isHeavy: false,
    kind: "none",
    label: null,
  };
}

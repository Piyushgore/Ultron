export interface VideoProviderAssessment {
  providerId: "animated_storytelling" | "external_video_api";
  available: boolean;
  requiresPaidCredits: boolean;
  supportsPortrait1080x1920: boolean;
  reason: string;
}

/**
 * Assesses available video-generation providers for GitHub Actions hosted runners.
 * Official external AI video-diffusion APIs (fal.ai, Runway, Kling, Replicate, Luma)
 * require paid credits after one-time signup trials, so ULTRON never pretends a
 * recurring ₹0/month external diffusion API exists.
 */
export function assessVideoGenerationProvider(
  env: Record<string, string | undefined> = process.env
): VideoProviderAssessment {
  const requireExternal = env.ULTRON_REQUIRE_EXTERNAL_VIDEO_API === "1";
  const externalKey = env.ULTRON_EXTERNAL_VIDEO_API_KEY?.trim();

  if (requireExternal && !externalKey) {
    return {
      providerId: "external_video_api",
      available: false,
      requiresPaidCredits: true,
      supportsPortrait1080x1920: true,
      reason:
        "No recurring ₹0/month external AI video-diffusion API is available without paid credits. Job paused rather than reverting to static slides.",
    };
  }

  return {
    providerId: "animated_storytelling",
    available: true,
    requiresPaidCredits: false,
    supportsPortrait1080x1920: true,
    reason:
      "Using ULTRON ₹0/month procedural animated character & environment storytelling engine (1080x1920, 30 FPS).",
  };
}

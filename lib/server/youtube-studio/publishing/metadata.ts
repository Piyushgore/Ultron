import type { ContentLanguage } from "../language";
import type {
  ProductionJob,
  YouTubeMetadataPackage,
} from "../production/types";

function languageToBcp47(lang: ContentLanguage): string {
  if (lang === "hindi") return "hi";
  if (lang === "hinglish") return "hi-Latn";
  return "en";
}

function cleanHashtag(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9\u0900-\u097F]/g, "");
  return cleaned ? `#${cleaned}` : "";
}

export function generateYouTubeMetadataPackage(params: {
  job: ProductionJob;
  suggestedPublishTimeIso?: string | null;
  publishTimeReason?: string;
  now?: () => Date;
}): YouTubeMetadataPackage {
  const { job } = params;
  const nowIso = (params.now ?? (() => new Date()))().toISOString();
  const lang: ContentLanguage = job.titleLanguage || job.narrationLanguage || "english";
  const audioLang: ContentLanguage = job.narrationLanguage || "english";
  const baseTitle = (job.script?.title || job.ideaTitle || "ULTRON Studio Video")
    .trim()
    .slice(0, 95);

  const isShort = job.aspectRatio === "9:16";
  const sceneSummary = (job.script?.scenes || [])
    .slice(0, 4)
    .map((s) => `• ${s.title}`)
    .join("\n");

  const elevenLabsAttribution =
    job.narrationProviderUsed === "elevenlabs"
      ? "Voice narration powered by ElevenLabs (Free-tier non-commercial use)."
      : "";

  const description = [
    job.script?.hook || job.ideaTitle,
    "",
    sceneSummary ? `Sections:\n${sceneSummary}` : "",
    "",
    job.researchSummary ? `Context: ${job.researchSummary}` : "",
    elevenLabsAttribution ? `\n${elevenLabsAttribution}` : "",
  ]
    .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
    .join("\n")
    .trim()
    .slice(0, 4800);

  const baseHashtags = [
    isShort ? "#Shorts" : "#Explainer",
    cleanHashtag(job.format.replace(/_/g, "")),
    "#ULTRONStudio",
  ].filter(Boolean);

  const tags = Array.from(
    new Set(
      [
        job.ideaTitle,
        job.format.replace(/_/g, " "),
        audioLang,
        isShort ? "YouTube Shorts" : "Deep Dive",
      ]
        .map((t) => t.trim())
        .filter((t) => t.length > 0 && t.length <= 40)
    )
  ).slice(0, 12);

  const thumbArtifact = (job.driveArtifacts || []).find((a) =>
    a.filename.endsWith("-thumb.png")
  );

  return {
    version: (job.metadataPackage?.version ?? 0) + 1,
    title: baseTitle,
    alternativeTitles: [
      `${baseTitle} — Breakdown`,
      `How ${baseTitle} Works`,
      `${baseTitle} (${isShort ? "60s Visual" : "Full Analysis"})`,
    ].map((t) => t.slice(0, 100)),
    description,
    hashtags: baseHashtags,
    tags,
    categoryId: "28", // Science & Technology
    language: lang,
    defaultLanguage: languageToBcp47(lang),
    defaultAudioLanguage: languageToBcp47(audioLang),
    suggestedPlaylist:
      job.format === "3d_animated_short"
        ? "ULTRON 3D Shorts"
        : "ULTRON Deep Dives",
    suggestedPublishTimeIso: params.suggestedPublishTimeIso ?? null,
    publishTimeReason:
      params.publishTimeReason ||
      "Awaiting channel audience active-hour analytics; schedule manually or publish immediately.",
    thumbnailRef: thumbArtifact?.filename || null,
    thumbnailApproved: false,
    updatedAt: nowIso,
  };
}

export function validateYouTubeMetadata(pkg: YouTubeMetadataPackage): {
  valid: boolean;
  errors: string[];
} {
  const errors: string[] = [];
  const title = pkg.title.trim();
  if (!title) {
    errors.push("Title cannot be empty.");
  } else if (title.length > 100) {
    errors.push("Title must be 100 characters or fewer.");
  }

  if (pkg.description.length > 5000) {
    errors.push("Description must be 5000 characters or fewer.");
  }

  if (pkg.hashtags.length > 15) {
    errors.push("Maximum 15 hashtags allowed to avoid keyword stuffing.");
  }

  const totalTagsChars = pkg.tags.join(",").length;
  if (totalTagsChars > 500) {
    errors.push("Combined YouTube tags length must be 500 characters or fewer.");
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

import type { StrategyFormatId } from "./strategy/types";
import type { YouTubeStudioIntelligenceReport } from "./types";

export type ContentLanguage = "english" | "hindi" | "hinglish";

export interface LanguageStrategy {
  narrationLanguage: ContentLanguage;
  subtitleLanguage: ContentLanguage;
  onScreenTextLanguage: ContentLanguage;
  titleLanguage: ContentLanguage;
  descriptionLanguage: ContentLanguage;
  languageSelectionReason: string;
}

export interface LanguagePerformanceSample {
  language: ContentLanguage;
  videoCount: number;
  avgViews: number;
  avgEngagementRatePct: number;
  avgRetentionPct: number | null;
}

const DEVANAGARI_RE = /[\u0900-\u097F]/;
const HINGLISH_HINT_RE =
  /\b(kaise|kyu|kyon|kya|hai|hain|nahi|karo|samjho|seekho|dekho|bhai|dosto|yaar|aaj|hum|aap|mein|ke liye|hindi me)\b/i;

export function inferVideoLanguageFromText(text: string): ContentLanguage {
  if (DEVANAGARI_RE.test(text)) {
    return "hindi";
  }
  if (HINGLISH_HINT_RE.test(text)) {
    return "hinglish";
  }
  return "english";
}

export function summarizeLanguagePerformance(
  report: YouTubeStudioIntelligenceReport
): LanguagePerformanceSample[] {
  const buckets = new Map<
    ContentLanguage,
    {
      count: number;
      viewsSum: number;
      engSum: number;
      retSum: number;
      retCount: number;
    }
  >();

  for (const item of report.videos || []) {
    const lang = inferVideoLanguageFromText(
      `${item.video.title} ${(item.video.tags || []).join(" ")}`
    );
    const entry = buckets.get(lang) ?? {
      count: 0,
      viewsSum: 0,
      engSum: 0,
      retSum: 0,
      retCount: 0,
    };
    entry.count += 1;
    entry.viewsSum += item.video.views;
    entry.engSum += item.engagementRatePct;
    if (
      item.video.averageViewPercentage !== null &&
      item.video.averageViewPercentage !== undefined
    ) {
      entry.retSum += item.video.averageViewPercentage;
      entry.retCount += 1;
    }
    buckets.set(lang, entry);
  }

  return Array.from(buckets.entries()).map(([language, agg]) => ({
    language,
    videoCount: agg.count,
    avgViews: agg.count > 0 ? Math.round(agg.viewsSum / agg.count) : 0,
    avgEngagementRatePct:
      agg.count > 0 ? Number((agg.engSum / agg.count).toFixed(2)) : 0,
    avgRetentionPct:
      agg.retCount > 0
        ? Number((agg.retSum / agg.retCount).toFixed(2))
        : null,
  }));
}

export function selectOptimalLanguage(params: {
  topic: string;
  format: StrategyFormatId;
  report?: YouTubeStudioIntelligenceReport | null;
  audienceCountryHints?: string[];
  isExperiment?: boolean;
  historicalLanguageStats?: LanguagePerformanceSample[];
}): LanguageStrategy {
  const stats =
    params.historicalLanguageStats ??
    (params.report ? summarizeLanguagePerformance(params.report) : []);

  const totalSamples = stats.reduce((sum, s) => sum + s.videoCount, 0);
  const countryHints = (params.audienceCountryHints || []).map((c) =>
    c.toUpperCase()
  );
  const hasIndianAudienceSignal = countryHints.includes("IN");
  const topicLower = params.topic.toLowerCase();
  const isTechnicalOrGlobal =
    /\b(ai|architecture|system|code|software|engineering|science|physics|space|doc|history)\b/i.test(
      topicLower
    );

  // Score each language strictly from observed performance without assuming Indian viewers always prefer Hindi
  let chosen: ContentLanguage = "english";
  let reason = "";

  if (totalSamples >= 3) {
    const scored = stats
      .filter((s) => s.videoCount > 0)
      .map((s) => {
        const retBonus = s.avgRetentionPct !== null ? s.avgRetentionPct * 0.6 : 0;
        const score =
          Math.log10(Math.max(10, s.avgViews)) * 20 +
          s.avgEngagementRatePct * 4 +
          retBonus;
        return { ...s, score };
      })
      .sort((a, b) => b.score - a.score);

    const best = scored[0];
    if (best) {
      chosen = best.language;
      reason = `Selected ${best.language} from ${best.videoCount} channel video(s) averaging ${best.avgViews} views and ${best.avgEngagementRatePct}% engagement.`;
    }
  }

  // Controlled multilingual exploration when channel data is sparse or experiment slot is active
  if (totalSamples < 3) {
    if (params.isExperiment && params.format === "3d_animated_short") {
      chosen = "hinglish";
      reason =
        "Low language sample size (<3 videos); testing conversational Hinglish on a 3D Short to measure retention vs English baseline without assuming regional preference.";
    } else if (params.isExperiment && params.format === "animated_story") {
      chosen = "hindi";
      reason =
        "Low language sample size (<3 videos); testing natural Devanagari Hindi storytelling in an experiment slot to gather retention evidence.";
    } else {
      chosen = "english";
      reason = hasIndianAudienceSignal && !isTechnicalOrGlobal
        ? "Insufficient historical language split (<3 videos); defaulting to English with clear subtitles while awaiting per-language retention data."
        : "Insufficient historical language split (<3 videos); defaulting to English for broad technical/global clarity.";
    }
  } else if (params.isExperiment) {
    // Explore an untested or underrepresented language on experimental ideas
    const tested = new Set(stats.map((s) => s.language));
    const untested = (["hinglish", "hindi", "english"] as ContentLanguage[]).find(
      (l) => !tested.has(l)
    );
    if (untested) {
      chosen = untested;
      reason = `Exploration experiment: testing ${untested} (0 prior channel videos) against existing ${stats[0]?.language || "english"} baseline.`;
    }
  }

  // For Hindi narration, keep technical/title discoverability clear; Hinglish uses Romanized Hindi+English
  return {
    narrationLanguage: chosen,
    subtitleLanguage: chosen,
    onScreenTextLanguage: chosen === "hindi" ? "hindi" : "english",
    titleLanguage: chosen === "hindi" ? "hinglish" : chosen,
    descriptionLanguage: chosen === "hindi" ? "hinglish" : chosen,
    languageSelectionReason: reason,
  };
}

import type { YouTubeChannelStats } from "@/lib/types";
import type {
  YouTubeAnalyticsConnectionStatus,
  YouTubeChannelBaseline,
  YouTubeChannelSnapshot,
  YouTubeDurationBucket,
  YouTubeFormatCategory,
  YouTubeGroupSummary,
  YouTubePerformanceTier,
  YouTubeShortsSummary,
  YouTubeStrategistSignals,
  YouTubeStudioIntelligenceReport,
  YouTubeVideoComparison,
  YouTubeVideoRecord,
} from "./types";

export function parseIso8601Duration(iso?: string | null): number {
  if (!iso || typeof iso !== "string") return 0;
  const match = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/i);
  if (!match) return 0;
  const hours = Number(match[1] || 0);
  const minutes = Number(match[2] || 0);
  const seconds = Number(match[3] || 0);
  return hours * 3600 + minutes * 60 + seconds;
}

export function classifyDurationBucket(
  durationSeconds: number
): YouTubeDurationBucket {
  if (durationSeconds > 0 && durationSeconds <= 60) {
    return "shorts_under_60s";
  }
  if (durationSeconds <= 180) {
    return "short_form_1_to_3m";
  }
  if (durationSeconds <= 600) {
    return "mid_form_3_to_10m";
  }
  return "long_form_over_10m";
}

export function classifyVideoFormat(params: {
  title: string;
  description?: string;
  tags?: string[];
  durationSeconds: number;
}): { format: YouTubeFormatCategory; isShort: boolean } {
  const combined = `${params.title} ${params.description || ""} ${(params.tags || []).join(" ")}`.toLowerCase();
  const isShort =
    (params.durationSeconds > 0 && params.durationSeconds <= 60) ||
    /#shorts?\b/.test(combined);

  if (isShort) {
    return { format: "shorts", isShort: true };
  }
  if (
    /\b(documentary|history|explained|mystery|universe|science|biography|deep\s*dive|investigation)\b/.test(
      combined
    )
  ) {
    return { format: "documentary", isShort: false };
  }
  if (
    /\b(story|storytime|tale|animated\s+story|lore|narrative|episode|part\s+\d+)\b/.test(
      combined
    )
  ) {
    return { format: "story", isShort: false };
  }
  if (
    /\b(experiment|prototype|ai\s+test|3d\s+test|challenge|test|demo|showcase)\b/.test(
      combined
    )
  ) {
    return { format: "experimental", isShort: false };
  }
  return { format: "standard", isShort: false };
}

export function classifyVideoTopic(params: {
  title: string;
  tags?: string[];
  categoryId?: string;
}): string {
  const text = `${params.title} ${(params.tags || []).join(" ")}`.toLowerCase();
  if (/\b(ai|ultron|robot|tech|software|coding|llm|automation)\b/.test(text)) {
    return "AI & Technology";
  }
  if (/\b(3d|blender|animation|animated|cgi|render|vfx)\b/.test(text)) {
    return "3D & Animation";
  }
  if (/\b(space|cosmos|physics|science|biology|quantum)\b/.test(text)) {
    return "Science & Space";
  }
  if (/\b(history|ancient|war|civilization|myth|empire)\b/.test(text)) {
    return "History & Lore";
  }
  if (/\b(story|horror|thriller|mystery|fiction|tale)\b/.test(text)) {
    return "Storytelling";
  }
  if (/\b(game|gaming|gameplay|minecraft|gta)\b/.test(text)) {
    return "Gaming";
  }
  if (params.categoryId === "28") return "Science & Technology";
  if (params.categoryId === "27") return "Education";
  if (params.categoryId === "24") return "Entertainment";
  return "General";
}

function computeMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return Number(((sorted[mid - 1] + sorted[mid]) / 2).toFixed(1));
}

function computeNullableMean(values: Array<number | null>): number | null {
  const valid = values.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v)
  );
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, v) => acc + v, 0);
  return Number((sum / valid.length).toFixed(2));
}

export function computeEngagementRatePct(video: YouTubeVideoRecord): number {
  if (video.views <= 0) return 0;
  return Number(
    (((video.likes + video.comments) / video.views) * 100).toFixed(2)
  );
}

const FORMAT_LABELS: Record<YouTubeFormatCategory, string> = {
  shorts: "Shorts (≤60s)",
  documentary: "Documentaries",
  story: "Animated / Narrative Stories",
  experimental: "Experimental",
  standard: "Standard Long-Form",
};

const DURATION_LABELS: Record<YouTubeDurationBucket, string> = {
  shorts_under_60s: "Shorts (≤60s)",
  short_form_1_to_3m: "Short-Form (1–3m)",
  mid_form_3_to_10m: "Mid-Form (3–10m)",
  long_form_over_10m: "Long-Form (>10m)",
};

function buildGroupSummaries(
  videos: YouTubeVideoRecord[],
  baselineMedianViews: number,
  getKey: (v: YouTubeVideoRecord) => string,
  getLabel: (key: string) => string
): YouTubeGroupSummary[] {
  const buckets = new Map<string, YouTubeVideoRecord[]>();
  for (const video of videos) {
    const key = getKey(video);
    const list = buckets.get(key) || [];
    list.push(video);
    buckets.set(key, list);
  }

  const summaries: YouTubeGroupSummary[] = [];
  for (const [key, items] of buckets.entries()) {
    const totalViews = items.reduce((s, v) => s + v.views, 0);
    const avgViews = Math.round(totalViews / items.length);
    const avgEngagementRatePct = Number(
      (
        items.reduce((s, v) => s + computeEngagementRatePct(v), 0) /
        items.length
      ).toFixed(2)
    );
    const avgWatchTimeMinutes = computeNullableMean(
      items.map((v) => v.watchTimeMinutes)
    );
    const avgRetentionPct = computeNullableMean(
      items.map((v) => v.averageViewPercentage)
    );
    const performanceVsBaselinePct =
      baselineMedianViews > 0
        ? Number(
            (((avgViews - baselineMedianViews) / baselineMedianViews) * 100).toFixed(
              1
            )
          )
        : null;

    summaries.push({
      key,
      label: getLabel(key),
      videoCount: items.length,
      lowSampleWarning: items.length < 3,
      totalViews,
      avgViews,
      avgEngagementRatePct,
      avgWatchTimeMinutes,
      avgRetentionPct,
      performanceVsBaselinePct,
    });
  }

  return summaries.sort((a, b) => b.avgViews - a.avgViews);
}

export function buildChannelIntelligenceReport(params: {
  generatedAt?: string;
  connection: YouTubeAnalyticsConnectionStatus;
  channel: YouTubeChannelStats | null;
  videos: YouTubeVideoRecord[];
  snapshots: YouTubeChannelSnapshot[];
  quotaNote?: string;
}): YouTubeStudioIntelligenceReport {
  const generatedAt = params.generatedAt || new Date().toISOString();
  const videos = params.videos;
  const sampleSize = videos.length;
  const lowSampleWarning = sampleSize < 5;

  const viewsList = videos.map((v) => v.views);
  const medianViews = computeMedian(viewsList);
  const meanViews =
    sampleSize > 0
      ? Math.round(viewsList.reduce((s, v) => s + v, 0) / sampleSize)
      : 0;
  const meanEngagementRatePct =
    sampleSize > 0
      ? Number(
          (
            videos.reduce((s, v) => s + computeEngagementRatePct(v), 0) /
            sampleSize
          ).toFixed(2)
        )
      : 0;
  const meanWatchTimeMinutes = computeNullableMean(
    videos.map((v) => v.watchTimeMinutes)
  );
  const meanRetentionPct = computeNullableMean(
    videos.map((v) => v.averageViewPercentage)
  );

  const baseline: YouTubeChannelBaseline = {
    sampleSize,
    medianViews,
    meanViews,
    meanEngagementRatePct,
    meanWatchTimeMinutes,
    meanRetentionPct,
    lowSampleWarning,
  };

  const comparisons: YouTubeVideoComparison[] = videos.map((video) => {
    const engagementRatePct = computeEngagementRatePct(video);
    const viewsVsBaselinePct =
      medianViews > 0
        ? Number((((video.views - medianViews) / medianViews) * 100).toFixed(1))
        : null;

    let tier: YouTubePerformanceTier = "baseline";
    if (sampleSize < 3 || viewsVsBaselinePct === null) {
      tier = "insufficient_data";
    } else if (viewsVsBaselinePct >= 25 && video.views >= 10) {
      tier = "outperformer";
    } else if (viewsVsBaselinePct <= -30) {
      tier = "underperformer";
    }

    return {
      video,
      viewsVsBaselinePct,
      engagementRatePct,
      tier,
    };
  });

  const sortedByViews = [...comparisons].sort(
    (a, b) => b.video.views - a.video.views
  );
  const topVideos = sortedByViews.slice(0, 5);
  const underperformingVideos = [...comparisons]
    .filter((c) => c.tier === "underperformer")
    .sort((a, b) => a.video.views - b.video.views)
    .slice(0, 5);

  const byFormat = buildGroupSummaries(
    videos,
    medianViews,
    (v) => v.format,
    (k) => FORMAT_LABELS[k as YouTubeFormatCategory] || k
  );
  const byTopic = buildGroupSummaries(
    videos,
    medianViews,
    (v) => v.topic,
    (k) => k
  );
  const byDuration = buildGroupSummaries(
    videos,
    medianViews,
    (v) => v.durationBucket,
    (k) => DURATION_LABELS[k as YouTubeDurationBucket] || k
  );

  const shortsVideos = videos.filter((v) => v.isShort);
  const totalRecentViews = viewsList.reduce((s, v) => s + v, 0);
  const shortsViews = shortsVideos.reduce((s, v) => s + v.views, 0);
  const shortsSummary: YouTubeShortsSummary | null =
    shortsVideos.length > 0
      ? {
          count: shortsVideos.length,
          totalViews: shortsViews,
          avgViews: Math.round(shortsViews / shortsVideos.length),
          avgRetentionPct: computeNullableMean(
            shortsVideos.map((v) => v.averageViewPercentage)
          ),
          shareOfRecentViewsPct:
            totalRecentViews > 0
              ? Number(((shortsViews / totalRecentViews) * 100).toFixed(1))
              : 0,
        }
      : null;

  const dataGaps: string[] = [];
  if (!params.connection.googleConnected) {
    dataGaps.push("Google/YouTube account is not connected.");
  }
  if (!params.connection.analyticsScopeGranted) {
    dataGaps.push(
      "YouTube Analytics API scope (yt-analytics.readonly) is not granted; watch time, retention, subscribers gained, and shares are unavailable."
    );
  }
  if (sampleSize < 5) {
    dataGaps.push(
      `Only ${sampleSize} recent video(s) found; format/topic conclusions have low statistical confidence.`
    );
  }
  if (params.snapshots.length < 3) {
    dataGaps.push(
      "Fewer than 3 daily historical snapshots recorded; multi-day trend velocity is still building."
    );
  }

  const recommendedFormats = byFormat
    .filter((f) => !f.lowSampleWarning && (f.performanceVsBaselinePct ?? 0) >= 0)
    .map((f) => f.key);

  const confidence: YouTubeStrategistSignals["confidence"] =
    sampleSize >= 10 && params.connection.analyticsApiReachable
      ? "high"
      : sampleSize >= 5
        ? "medium"
        : "low";

  return {
    generatedAt,
    connection: params.connection,
    channel: params.channel,
    baseline,
    videos: comparisons,
    topVideos,
    underperformingVideos,
    byFormat,
    byTopic,
    byDuration,
    shortsSummary,
    snapshots: params.snapshots,
    quotaNote:
      params.quotaNote ||
      "Bounded to 3 Data API units per refresh (channels + up to 25 playlistItems + batched videos) with daily snapshot deduplication.",
    strategistSignals: {
      confidence,
      recommendedFormats,
      dataGaps,
    },
  };
}

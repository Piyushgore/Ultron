import type { ProductionJob } from "../production/types";
import { classifyVideoPillar, PILLAR_META } from "../strategy/scoring";
import type {
  ConfidenceLevel,
  ContentIdea,
  ContentPillarId,
  StorySeries,
} from "../strategy/types";
import type {
  YouTubeStudioIntelligenceReport,
  YouTubeVideoComparison,
} from "../types";
import type {
  EpisodeComparisonRow,
  LearningConfig,
  LearningRecommendation,
  PerformanceFeedbackReport,
  PublishedStoryRecord,
  SeriesPerformanceReport,
  StorytellingDimensionInsight,
  VideoAgeBucket,
  VideoPerformanceSnapshot,
} from "./types";

export function computeVideoAgeBucket(
  publishedAtIso: string,
  now: Date
): { ageHours: number; ageDays: number; ageBucket: VideoAgeBucket } {
  const pubMs = new Date(publishedAtIso).getTime();
  const ageMs = Number.isFinite(pubMs) ? Math.max(0, now.getTime() - pubMs) : 0;
  const ageHours = Number((ageMs / (1000 * 60 * 60)).toFixed(2));
  const ageDays = Number((ageHours / 24).toFixed(2));
  const ageBucket: VideoAgeBucket =
    ageHours < 24
      ? "under_24h"
      : ageHours < 72
        ? "days_1_to_3"
        : ageHours < 24 * 7
          ? "days_3_to_7"
          : ageHours < 24 * 30
            ? "days_7_to_30"
            : "over_30d";
  return { ageHours, ageDays, ageBucket };
}

export function normalizeViewsPerDay(
  views: number,
  ageHours: number
): number | null {
  if (!Number.isFinite(views) || ageHours < 6) {
    // Too young (<6h) for meaningful daily rate extrapolation
    return null;
  }
  const days = Math.max(1, ageHours / 24);
  return Number((views / days).toFixed(1));
}

function nullableMean(values: Array<number | null>): number | null {
  const valid = values.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v)
  );
  if (valid.length === 0) return null;
  return Number((valid.reduce((s, v) => s + v, 0) / valid.length).toFixed(2));
}

function medianNullable(values: Array<number | null>): number | null {
  const valid = values
    .filter((v): v is number => typeof v === "number" && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (valid.length === 0) return null;
  const mid = Math.floor(valid.length / 2);
  return valid.length % 2 === 0
    ? Number(((valid[mid - 1] + valid[mid]) / 2).toFixed(2))
    : valid[mid];
}

function confidenceFromSample(
  sampleCount: number,
  minSample: number,
  hasRetention: boolean
): ConfidenceLevel {
  if (sampleCount >= Math.max(5, minSample + 2) && hasRetention) return "high";
  if (sampleCount >= minSample) return "medium";
  return "low";
}

function classifyHookStyle(idea?: ContentIdea): string {
  const hook = (idea?.openingHook || idea?.title || "").toLowerCase();
  if (!hook) return "unclassified";
  if (/\?|क्यों|क्या|कैसे|how|why|what/.test(hook)) return "curiosity_question";
  if (/\d+|am|pm|बजे|सेकंड|second|minute/.test(hook)) return "timestamp_urgency";
  if (/paradox|secret|hidden|नहीं|never/.test(hook)) return "paradox_reveal";
  return "narrative_cold_open";
}

function classifyNarrativeStructure(idea?: ContentIdea): string {
  if (!idea?.storyOutline || idea.storyOutline.length === 0) {
    return "untagged_legacy";
  }
  const beats = idea.storyOutline.map((s) => s.beat).join(" -> ");
  return beats;
}

export function joinPublishedVideos(params: {
  report: YouTubeStudioIntelligenceReport;
  ideas: ContentIdea[];
  jobs: ProductionJob[];
  storedSnapshots: VideoPerformanceSnapshot[];
  now: Date;
}): {
  records: PublishedStoryRecord[];
  newSnapshots: VideoPerformanceSnapshot[];
} {
  const nowIso = params.now.toISOString();
  const snapshotDate = nowIso.slice(0, 10);
  const jobByVideoId = new Map<string, ProductionJob>();
  for (const job of params.jobs) {
    const vid = job.publishing?.youtubeVideoId;
    if (vid) jobByVideoId.set(vid, job);
  }
  const ideaById = new Map(params.ideas.map((i) => [i.id, i]));

  const newSnapshots: VideoPerformanceSnapshot[] = [];
  const records: PublishedStoryRecord[] = params.report.videos.map(
    (item: YouTubeVideoComparison) => {
      const v = item.video;
      const { ageHours, ageDays, ageBucket } = computeVideoAgeBucket(
        v.publishedAt,
        params.now
      );
      const matchedJob = jobByVideoId.get(v.id);
      const matchedIdea = matchedJob
        ? ideaById.get(matchedJob.ideaId)
        : params.ideas.find(
            (i) => i.title.toLowerCase() === v.title.toLowerCase()
          );

      const snapshot: VideoPerformanceSnapshot = {
        videoId: v.id,
        capturedAt: nowIso,
        snapshotDate,
        ageHours,
        ageBucket,
        views: v.views,
        watchTimeMinutes: v.watchTimeMinutes ?? null,
        averageViewDurationSeconds: v.averageViewDurationSeconds ?? null,
        averageViewPercentage: v.averageViewPercentage ?? null,
        likes: v.likes,
        comments: v.comments,
        shares: v.shares ?? null,
        subscribersGained: v.subscribersGained ?? null,
        impressions: null,
        ctrPct: null,
      };
      newSnapshots.push(snapshot);

      const history = params.storedSnapshots
        .filter((s) => s.videoId === v.id)
        .concat(snapshot);

      return {
        videoId: v.id,
        title: v.title,
        publishedAt: v.publishedAt,
        ageHours,
        ageDays,
        ageBucket,
        viewsPerDay: normalizeViewsPerDay(v.views, ageHours),
        engagementRatePct: item.engagementRatePct,
        pillar: matchedIdea?.pillar || classifyVideoPillar(item),
        hookStyle: classifyHookStyle(matchedIdea),
        narrativeStructure: classifyNarrativeStructure(matchedIdea),
        emotionalProgression: matchedIdea?.emotionalProgression ?? [],
        language: matchedJob?.narrationLanguage || "unknown",
        durationSeconds: v.durationSeconds,
        characterId:
          matchedJob?.script?.scenes?.[0]?.characterId ||
          matchedIdea?.storyOutline?.[0]?.characterId ||
          null,
        ideaId: matchedIdea?.id ?? null,
        jobId: matchedJob?.id ?? null,
        seriesId: matchedIdea?.seriesId ?? null,
        episodeNumber: matchedIdea?.episodeNumber ?? null,
        latestMetrics: snapshot,
        snapshots: history,
      };
    }
  );

  return { records, newSnapshots };
}

function summarizeDimension(params: {
  dimension: StorytellingDimensionInsight["dimension"];
  records: PublishedStoryRecord[];
  keyFn: (r: PublishedStoryRecord) => string;
  labelFn: (key: string) => string;
  minSample: number;
}): StorytellingDimensionInsight[] {
  const groups = new Map<string, PublishedStoryRecord[]>();
  for (const r of params.records) {
    const key = params.keyFn(r);
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  }

  return Array.from(groups.entries())
    .map(([key, items]) => {
      const avgViewsPerDay = nullableMean(items.map((i) => i.viewsPerDay));
      const avgEngagementRatePct = nullableMean(
        items.map((i) => i.engagementRatePct)
      );
      const avgRetentionPct = nullableMean(
        items.map((i) => i.latestMetrics.averageViewPercentage)
      );
      const avgViewDurationSeconds = nullableMean(
        items.map((i) => i.latestMetrics.averageViewDurationSeconds)
      );
      const confidence = confidenceFromSample(
        items.length,
        params.minSample,
        avgRetentionPct !== null
      );
      return {
        dimension: params.dimension,
        key,
        label: params.labelFn(key),
        sampleCount: items.length,
        avgViewsPerDay,
        avgEngagementRatePct,
        avgRetentionPct,
        avgViewDurationSeconds,
        confidence,
        isObserved: true,
        note: `Observed across ${items.length} video(s) (${confidence} confidence). Correlation does not establish causation.`,
      };
    })
    .sort(
      (a, b) =>
        (b.avgRetentionPct ?? b.avgViewsPerDay ?? 0) -
        (a.avgRetentionPct ?? a.avgViewsPerDay ?? 0)
    );
}

export function analyzeSeriesPerformance(params: {
  seriesList: StorySeries[];
  records: PublishedStoryRecord[];
  medianViewsPerDay: number | null;
}): SeriesPerformanceReport[] {
  const bySeries = new Map<string, PublishedStoryRecord[]>();
  for (const r of params.records) {
    if (!r.seriesId) continue;
    const list = bySeries.get(r.seriesId) ?? [];
    list.push(r);
    bySeries.set(r.seriesId, list);
  }

  return params.seriesList.map((series) => {
    const matchedRecords = (bySeries.get(series.id) ?? []).sort(
      (a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0)
    );
    const recordByEp = new Map(
      matchedRecords
        .filter((r) => r.episodeNumber !== null)
        .map((r) => [r.episodeNumber!, r])
    );

    const episodeComparisons: EpisodeComparisonRow[] = series.episodes.map(
      (ep) => {
        const rec = recordByEp.get(ep.episodeNumber);
        return {
          episodeNumber: ep.episodeNumber,
          title: ep.title,
          videoId: rec?.videoId ?? null,
          status: ep.status,
          ageDays: rec?.ageDays ?? null,
          ageBucket: rec?.ageBucket ?? null,
          views: rec ? rec.latestMetrics.views : null,
          viewsPerDay: rec?.viewsPerDay ?? null,
          engagementRatePct: rec?.engagementRatePct ?? null,
          retentionPct: rec?.latestMetrics.averageViewPercentage ?? null,
          subscribersGained: rec?.latestMetrics.subscribersGained ?? null,
        };
      }
    );

    const totalViews = matchedRecords.reduce(
      (s, r) => s + r.latestMetrics.views,
      0
    );
    const avgEngagementRatePct = nullableMean(
      matchedRecords.map((r) => r.engagementRatePct)
    );
    const avgRetentionPct = nullableMean(
      matchedRecords.map((r) => r.latestMetrics.averageViewPercentage)
    );
    const subsValues = matchedRecords
      .map((r) => r.latestMetrics.subscribersGained)
      .filter((v): v is number => typeof v === "number");
    const subscribersGained =
      subsValues.length > 0 ? subsValues.reduce((s, v) => s + v, 0) : null;

    const retPoints = matchedRecords
      .map((r) => r.latestMetrics.averageViewPercentage)
      .filter((v): v is number => typeof v === "number");
    let retentionTrend: SeriesPerformanceReport["retentionTrend"] = "unavailable";
    if (retPoints.length >= 2) {
      const delta = retPoints[retPoints.length - 1] - retPoints[0];
      retentionTrend =
        delta >= 3 ? "improving" : delta <= -3 ? "declining" : "stable";
    }

    const avgSeriesVpd = nullableMean(matchedRecords.map((r) => r.viewsPerDay));
    const comparableBaselineDeltaPct =
      avgSeriesVpd !== null &&
      params.medianViewsPerDay !== null &&
      params.medianViewsPerDay > 0
        ? Number(
            (
              ((avgSeriesVpd - params.medianViewsPerDay) /
                params.medianViewsPerDay) *
              100
            ).toFixed(1)
          )
        : null;

    let recommendation: SeriesPerformanceReport["recommendation"] = "continue";
    let recommendationReason =
      "Series has open narrative threads and room to gather episode-to-episode data.";

    if (
      series.plannedEpisodeCount !== null &&
      series.episodes.filter((e) => e.status !== "rejected").length >=
        series.plannedEpisodeCount
    ) {
      recommendation = "conclude";
      recommendationReason = `Reached planned ${series.plannedEpisodeCount}-episode arc; conclude cleanly rather than stretching artificially.`;
    } else if (
      matchedRecords.length >= 2 &&
      retentionTrend === "declining" &&
      (comparableBaselineDeltaPct ?? 0) < -25
    ) {
      recommendation = "pause";
      recommendationReason =
        "Multi-episode retention is declining and views/day trail channel median by >25%; pause to tighten hook and pacing.";
    } else if (matchedRecords.length === 1 && (comparableBaselineDeltaPct ?? 0) < -20) {
      recommendation = "experiment";
      recommendationReason =
        "Only 1 episode published; do not abandon on a single data point—adjust opening hook in the next episode.";
    }

    return {
      seriesId: series.id,
      seriesTitle: series.title,
      pillar: series.pillar,
      episodeCount: series.episodes.length,
      publishedCount: matchedRecords.length,
      totalViews,
      avgEngagementRatePct,
      avgRetentionPct,
      retentionTrend,
      subscribersGained,
      comparableBaselineDeltaPct,
      recommendation,
      recommendationReason,
      episodeComparisons,
    };
  });
}

export function generateLearningRecommendations(params: {
  records: PublishedStoryRecord[];
  pillarInsights: StorytellingDimensionInsight[];
  hookInsights: StorytellingDimensionInsight[];
  seriesReports: SeriesPerformanceReport[];
  config: LearningConfig;
}): LearningRecommendation[] {
  const recs: LearningRecommendation[] = [];
  const total = params.records.length;

  const retValues = params.records
    .map((r) => r.latestMetrics.averageViewPercentage)
    .filter((v): v is number => typeof v === "number");

  if (retValues.length >= params.config.minSampleForLearning) {
    const avgRet = retValues.reduce((s, v) => s + v, 0) / retValues.length;
    if (avgRet < 55) {
      recs.push({
        id: "rec-hook-retention",
        targetArea: "hook",
        title: "Strengthen 1–3s visual & narrative hook",
        action:
          "Open Scene 1 with an immediate visual mystery and remove exposition before the curiosity gap.",
        evidence: `Observed average percentage viewed is ${avgRet.toFixed(1)}% across ${retValues.length} video(s).`,
        sampleSize: retValues.length,
        confidence: confidenceFromSample(
          retValues.length,
          params.config.minSampleForLearning,
          true
        ),
        expectedImprovement: "+5% to +10% early retention",
        isExperiment: retValues.length < params.config.minSampleForLearning + 2,
      });
    }
  } else {
    recs.push({
      id: "rec-gather-retention",
      targetArea: "pacing",
      title: "Run controlled multi-pillar Shorts experiments",
      action: `Maintain at least ${params.config.explorationFloorPct}% exploration across pillars until ${params.config.minSampleForLearning}+ videos have retention metrics.`,
      evidence: `Only ${retValues.length} video(s) currently have retention telemetry (total analyzed: ${total}).`,
      sampleSize: total,
      confidence: "low",
      expectedImprovement: "Reliable baseline for hook & pacing optimization",
      isExperiment: true,
    });
  }

  const topPillar = params.pillarInsights[0];
  if (topPillar && topPillar.sampleCount >= params.config.minSampleForLearning) {
    recs.push({
      id: "rec-pillar-expand",
      targetArea: "pillar_allocation",
      title: `Expand ${topPillar.label} while keeping ${params.config.explorationFloorPct}% exploration`,
      action: `Prioritize ${topPillar.label} slots in upcoming plans without eliminating competing pillars.`,
      evidence: `Sample size ${topPillar.sampleCount}, avg ${topPillar.avgViewsPerDay ?? "N/A"} views/day, engagement ${topPillar.avgEngagementRatePct ?? "N/A"}%.`,
      sampleSize: topPillar.sampleCount,
      confidence: topPillar.confidence,
      expectedImprovement: "Higher consistent baseline views/day",
      isExperiment: false,
    });
  }

  const topHook = params.hookInsights[0];
  if (topHook && topHook.sampleCount >= 2) {
    recs.push({
      id: "rec-hook-style",
      targetArea: "hook",
      title: `Test '${topHook.label}' hooks in upcoming scripts`,
      action: `Prefer '${topHook.label}' openings when structuring Scene 1.`,
      evidence: `${topHook.sampleCount} video(s) averaged ${topHook.avgViewsPerDay ?? "N/A"} views/day.`,
      sampleSize: topHook.sampleCount,
      confidence: topHook.confidence,
      expectedImprovement: "Improved 3-second hold rate",
      isExperiment: topHook.sampleCount < params.config.minSampleForLearning,
    });
  }

  for (const sr of params.seriesReports) {
    if (sr.recommendation === "pause" || sr.recommendation === "experiment") {
      recs.push({
        id: `rec-series-${sr.seriesId}`,
        targetArea: "series",
        title: `Series "${sr.seriesTitle}": ${sr.recommendation.toUpperCase()}`,
        action: sr.recommendationReason,
        evidence: `${sr.publishedCount} published episode(s), retention trend: ${sr.retentionTrend}.`,
        sampleSize: sr.publishedCount,
        confidence: sr.publishedCount >= params.config.minSampleForLearning ? "medium" : "low",
        expectedImprovement: "Better episode-to-episode viewer return",
        isExperiment: sr.recommendation === "experiment",
      });
    }
  }

  return recs;
}

export function buildPerformanceFeedbackReport(params: {
  report: YouTubeStudioIntelligenceReport;
  ideas: ContentIdea[];
  jobs: ProductionJob[];
  seriesList: StorySeries[];
  storedSnapshots: VideoPerformanceSnapshot[];
  config: LearningConfig;
  now: Date;
}): {
  feedback: PerformanceFeedbackReport;
  newSnapshots: VideoPerformanceSnapshot[];
} {
  const { records, newSnapshots } = joinPublishedVideos({
    report: params.report,
    ideas: params.ideas,
    jobs: params.jobs,
    storedSnapshots: params.storedSnapshots,
    now: params.now,
  });

  const medianViewsPerDay = medianNullable(records.map((r) => r.viewsPerDay));
  const avgEngagementRatePct = nullableMean(
    records.map((r) => r.engagementRatePct)
  );
  const avgRetentionPct = nullableMean(
    records.map((r) => r.latestMetrics.averageViewPercentage)
  );

  const pillarInsights = summarizeDimension({
    dimension: "pillar",
    records,
    keyFn: (r) => r.pillar,
    labelFn: (k) => PILLAR_META[k as ContentPillarId]?.label || k,
    minSample: params.config.minSampleForLearning,
  });

  const hookInsights = summarizeDimension({
    dimension: "hook_style",
    records,
    keyFn: (r) => r.hookStyle,
    labelFn: (k) => k.replace(/_/g, " "),
    minSample: params.config.minSampleForLearning,
  });

  const structureInsights = summarizeDimension({
    dimension: "narrative_structure",
    records,
    keyFn: (r) => r.narrativeStructure,
    labelFn: (k) => k,
    minSample: params.config.minSampleForLearning,
  });

  const durationInsights = summarizeDimension({
    dimension: "duration_bucket",
    records,
    keyFn: (r) =>
      r.durationSeconds <= 35
        ? "short_under_35s"
        : r.durationSeconds <= 60
          ? "short_35_to_60s"
          : "long_over_60s",
    labelFn: (k) =>
      k === "short_under_35s"
        ? "Under 35s"
        : k === "short_35_to_60s"
          ? "35s–60s Shorts"
          : "Over 60s",
    minSample: params.config.minSampleForLearning,
  });

  const seriesReports = analyzeSeriesPerformance({
    seriesList: params.seriesList,
    records,
    medianViewsPerDay,
  });

  const recommendations = generateLearningRecommendations({
    records,
    pillarInsights,
    hookInsights,
    seriesReports,
    config: params.config,
  });

  const retentionInsights: string[] = [];
  if (avgRetentionPct !== null) {
    retentionInsights.push(
      `Observed mean audience percentage viewed: ${avgRetentionPct}% across ${records.filter((r) => r.latestMetrics.averageViewPercentage !== null).length} video(s).`
    );
  } else {
    retentionInsights.push(
      "Audience retention curves & drop-off timestamps are currently unavailable (YouTube Analytics API scope/data missing; not estimated or treated as zero)."
    );
  }

  const experimentHistory = params.ideas
    .filter((i) => i.isExperiment)
    .slice(0, 12)
    .map((i) => ({
      ideaId: i.id,
      title: i.title,
      pillar: i.pillar || "unknown_facts",
      status: i.status,
      outcomeNote: i.whySelected,
    }));

  return {
    feedback: {
      generatedAt: params.now.toISOString(),
      config: params.config,
      channelOverview: {
        channelId: params.report.channel?.id ?? null,
        channelTitle: params.report.channel?.title ?? null,
        analyzedVideos: records.length,
        analyticsApiReachable: params.report.connection.analyticsApiReachable,
        medianViewsPerDay,
        avgEngagementRatePct,
        avgRetentionPct,
      },
      ageNormalizationNote:
        "Videos are bucketed by age since publication and compared via views/day (videos under 6 hours old return null views/day to avoid premature extrapolation).",
      videos: records,
      pillarInsights,
      hookInsights,
      structureInsights,
      durationInsights,
      retentionInsights,
      seriesReports,
      recommendations,
      experimentHistory,
      dataGaps: params.report.strategistSignals.dataGaps,
    },
    newSnapshots,
  };
}

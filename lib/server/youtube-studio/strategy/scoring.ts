import type {
  YouTubeStudioIntelligenceReport,
  YouTubeVideoComparison,
} from "../types";
import type {
  ConfidenceLevel,
  FormatScore,
  StrategyConfig,
  StrategyFormatId,
  TopicOpportunity,
} from "./types";

export const STRATEGY_FORMAT_META: Record<
  StrategyFormatId,
  {
    label: string;
    mappedPhase1Categories: string[];
    defaultDurationSeconds: number;
    aspectRatio: "9:16" | "16:9";
    difficulty: "low" | "medium" | "high";
  }
> = {
  "3d_animated_short": {
    label: "3D Animated Shorts",
    mappedPhase1Categories: ["shorts"],
    defaultDurationSeconds: 45,
    aspectRatio: "9:16",
    difficulty: "medium",
  },
  cinematic_documentary: {
    label: "Cinematic Documentaries",
    mappedPhase1Categories: ["documentary"],
    defaultDurationSeconds: 540,
    aspectRatio: "16:9",
    difficulty: "high",
  },
  animated_story: {
    label: "Animated Stories",
    mappedPhase1Categories: ["story"],
    defaultDurationSeconds: 360,
    aspectRatio: "16:9",
    difficulty: "high",
  },
  explainer: {
    label: "Explainers & Deep Dives",
    mappedPhase1Categories: ["standard"],
    defaultDurationSeconds: 420,
    aspectRatio: "16:9",
    difficulty: "medium",
  },
  experimental: {
    label: "Experimental Formats",
    mappedPhase1Categories: ["experimental"],
    defaultDurationSeconds: 180,
    aspectRatio: "16:9",
    difficulty: "medium",
  },
};

export function mapVideoToStrategyFormat(
  item: YouTubeVideoComparison
): StrategyFormatId {
  const titleLower = item.video.title.toLowerCase();
  switch (item.video.format) {
    case "shorts":
      return "3d_animated_short";
    case "documentary":
      return "cinematic_documentary";
    case "story":
      return "animated_story";
    case "experimental":
      return "experimental";
    default:
      if (/\b(how|why|explained|guide|breakdown|tutorial)\b/.test(titleLower)) {
        return "explainer";
      }
      return "explainer";
  }
}

function toConfidenceLabel(score: number): ConfidenceLevel {
  if (score >= 0.72) return "high";
  if (score >= 0.42) return "medium";
  return "low";
}

function nullableMean(values: Array<number | null>): number | null {
  const valid = values.filter(
    (v): v is number => typeof v === "number" && Number.isFinite(v)
  );
  if (valid.length === 0) return null;
  return Number((valid.reduce((s, v) => s + v, 0) / valid.length).toFixed(2));
}

export function scoreFormats(
  report: YouTubeStudioIntelligenceReport,
  config: StrategyConfig
): FormatScore[] {
  const medianViews = report.baseline.medianViews;
  const analyticsReachable = report.connection.analyticsApiReachable;
  const grouped = new Map<StrategyFormatId, YouTubeVideoComparison[]>();

  for (const formatId of config.enabledFormats) {
    grouped.set(formatId, []);
  }
  for (const item of report.videos) {
    const fmt = mapVideoToStrategyFormat(item);
    const list = grouped.get(fmt);
    if (list) {
      list.push(item);
    }
  }

  const rawScores: FormatScore[] = config.enabledFormats.map((format) => {
    const meta = STRATEGY_FORMAT_META[format];
    const items = grouped.get(format) || [];
    const sampleCount = items.length;

    const missingMetrics: string[] = [];
    if (!analyticsReachable) {
      missingMetrics.push(
        "watch_time",
        "average_view_duration",
        "audience_retention",
        "subscribers_gained",
        "shares"
      );
    }
    if (format === "3d_animated_short") {
      missingMetrics.push("shorts_viewed_vs_swiped_away");
    }

    if (sampleCount === 0) {
      return {
        format,
        label: meta.label,
        mappedPhase1Categories: meta.mappedPhase1Categories,
        sampleCount: 0,
        score: 50, // Neutral prior when untested
        confidence: 0.15,
        confidenceLabel: "low",
        allocationRole: "explore",
        baselineDeltaPct: null,
        avgEngagementRatePct: null,
        avgRetentionPct: null,
        explanation:
          "No recent videos in this format yet. Assigned neutral exploration prior rather than assuming poor or strong performance.",
        missingMetrics,
      };
    }

    // Dampen single-video viral outliers (winsorize ratio to [0.2, 2.5])
    const ratios = items.map((item) => {
      if (medianViews <= 0) return 1;
      const rawRatio = item.video.views / medianViews;
      return Math.min(2.5, Math.max(0.2, rawRatio));
    });
    const avgRatio = ratios.reduce((s, r) => s + r, 0) / ratios.length;
    const baselineDeltaPct =
      medianViews > 0
        ? Number((((avgRatio - 1) * 100)).toFixed(1))
        : null;

    const avgEngagementRatePct = Number(
      (
        items.reduce((s, i) => s + i.engagementRatePct, 0) / sampleCount
      ).toFixed(2)
    );
    const avgRetentionPct = nullableMean(
      items.map((i) => i.video.averageViewPercentage)
    );
    const avgSubsGained = nullableMean(
      items.map((i) => i.video.subscribersGained)
    );

    // Weighted score components (only include Analytics components when non-null!)
    let weightedSum = 0;
    let totalWeight = 0;

    // 1. Dampened views vs baseline (50-85 scale around 1.0 ratio)
    const viewsScore = Math.min(100, Math.max(10, 50 + (avgRatio - 1) * 35));
    weightedSum += viewsScore * 0.45;
    totalWeight += 0.45;

    // 2. Engagement rate relative to channel mean
    const baseEng = Math.max(0.5, report.baseline.meanEngagementRatePct || 2);
    const engScore = Math.min(
      100,
      Math.max(15, 50 + ((avgEngagementRatePct - baseEng) / baseEng) * 30)
    );
    weightedSum += engScore * 0.25;
    totalWeight += 0.25;

    // 3. Retention (only when non-null)
    if (avgRetentionPct !== null) {
      const retentionScore = Math.min(100, Math.max(10, avgRetentionPct * 1.1));
      weightedSum += retentionScore * 0.2;
      totalWeight += 0.2;
    }

    // 4. Subscribers gained (only when non-null)
    if (avgSubsGained !== null) {
      const subsScore = Math.min(100, 45 + avgSubsGained * 3);
      weightedSum += subsScore * 0.1;
      totalWeight += 0.1;
    }

    const rawComposite = totalWeight > 0 ? weightedSum / totalWeight : 50;

    // Sample-size shrinkage toward neutral 50 to avoid overreacting to 1-2 videos
    const sampleFactor = Math.min(1, sampleCount / 5);
    const finalScore = Number(
      (50 + (rawComposite - 50) * sampleFactor).toFixed(1)
    );

    // Confidence calculation
    const sampleConfidence = Math.min(
      1,
      sampleCount / Math.max(3, config.minSampleForHighConfidence)
    );
    const analyticsFactor = analyticsReachable ? 1 : 0.6;
    const confidence = Number(
      Math.min(0.95, Math.max(0.15, sampleConfidence * analyticsFactor)).toFixed(
        2
      )
    );
    const confidenceLabel = toConfidenceLabel(confidence);

    const reasons: string[] = [
      `${sampleCount} video(s) analyzed`,
      baselineDeltaPct !== null
        ? `dampened views ${baselineDeltaPct >= 0 ? "+" : ""}${baselineDeltaPct}% vs channel median`
        : "no channel median baseline yet",
      `avg engagement ${avgEngagementRatePct}%`,
    ];
    if (avgRetentionPct !== null) {
      reasons.push(`avg retention ${avgRetentionPct}%`);
    } else {
      reasons.push("retention unknown (Analytics scope missing)");
    }
    if (sampleCount < 3) {
      reasons.push("small sample size dampens score toward neutral");
    }

    return {
      format,
      label: meta.label,
      mappedPhase1Categories: meta.mappedPhase1Categories,
      sampleCount,
      score: finalScore,
      confidence,
      confidenceLabel,
      allocationRole:
        sampleCount >= 2 && finalScore >= 52 ? "exploit" : "explore",
      baselineDeltaPct,
      avgEngagementRatePct,
      avgRetentionPct,
      explanation: reasons.join("; ") + ".",
      missingMetrics,
    };
  });

  return rawScores.sort((a, b) => b.score - a.score);
}

export function rankTopicOpportunities(
  report: YouTubeStudioIntelligenceReport
): TopicOpportunity[] {
  if (report.byTopic.length === 0) {
    return [
      {
        topic: "AI & Technology",
        videoCount: 0,
        avgViews: 0,
        performanceVsBaselinePct: null,
        opportunityScore: 55,
        confidence: "low",
        rationale:
          "Channel has no categorized uploads yet; starting with core AI & Technology exploration.",
      },
      {
        topic: "3D & Animation",
        videoCount: 0,
        avgViews: 0,
        performanceVsBaselinePct: null,
        opportunityScore: 52,
        confidence: "low",
        rationale:
          "Untested topic candidate for 3D animated Shorts or visual storytelling exploration.",
      },
    ];
  }

  return report.byTopic
    .map((group) => {
      const delta = group.performanceVsBaselinePct ?? 0;
      const sampleFactor = Math.min(1, group.videoCount / 4);
      const rawScore = Math.min(100, Math.max(15, 50 + delta * 0.4));
      const opportunityScore = Number(
        (50 + (rawScore - 50) * sampleFactor).toFixed(1)
      );
      const confidence: ConfidenceLevel =
        group.videoCount >= 6 && report.connection.analyticsApiReachable
          ? "high"
          : group.videoCount >= 3
            ? "medium"
            : "low";

      return {
        topic: group.label,
        videoCount: group.videoCount,
        avgViews: group.avgViews,
        performanceVsBaselinePct: group.performanceVsBaselinePct,
        opportunityScore,
        confidence,
        rationale: `${group.videoCount} video(s), avg ${group.avgViews.toLocaleString()} views (${delta >= 0 ? "+" : ""}${delta}% vs median), engagement ${group.avgEngagementRatePct}%.`,
      };
    })
    .sort((a, b) => b.opportunityScore - a.opportunityScore);
}

export function buildRecommendedDirectionSummary(params: {
  formatScores: FormatScore[];
  topicOpportunities: TopicOpportunity[];
  report: YouTubeStudioIntelligenceReport;
}): string {
  const topFormat = params.formatScores[0];
  const topTopic = params.topicOpportunities[0];
  const sampleSize = params.report.baseline.sampleSize;

  if (sampleSize < 3) {
    return `Early-stage exploration mode (${sampleSize} recent videos): allocate balanced tests across ${topFormat?.label || "3D Animated Shorts"} and untapped formats around ${topTopic?.topic || "core topics"} while gathering baseline retention data.`;
  }

  if (!params.report.connection.analyticsApiReachable) {
    return `Focus primary output on ${topFormat?.label || "top-performing formats"} (${topTopic?.topic || "core topic"}) using Data API view/engagement signals, while reserving exploration slots until YouTube Analytics retention data is authorized.`;
  }

  return `Prioritize ${topFormat?.label || "proven formats"} in ${topTopic?.topic || "top topics"} (score ${topFormat?.score ?? 50}/100, ${topFormat?.confidenceLabel ?? "low"} confidence), balanced with controlled format experiments.`;
}

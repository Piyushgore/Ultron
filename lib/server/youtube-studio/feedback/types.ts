import type { ContentPillarId, ConfidenceLevel } from "../strategy/types";

export type VideoAgeBucket =
  | "under_24h"
  | "days_1_to_3"
  | "days_3_to_7"
  | "days_7_to_30"
  | "over_30d";

export interface VideoPerformanceSnapshot {
  videoId: string;
  capturedAt: string;
  snapshotDate: string; // YYYY-MM-DD UTC
  ageHours: number;
  ageBucket: VideoAgeBucket;
  views: number;
  watchTimeMinutes: number | null;
  averageViewDurationSeconds: number | null;
  averageViewPercentage: number | null;
  likes: number;
  comments: number;
  shares: number | null;
  subscribersGained: number | null;
  impressions: number | null;
  ctrPct: number | null;
}

export interface PublishedStoryRecord {
  videoId: string;
  title: string;
  publishedAt: string;
  ageHours: number;
  ageDays: number;
  ageBucket: VideoAgeBucket;
  viewsPerDay: number | null;
  engagementRatePct: number;
  pillar: ContentPillarId;
  hookStyle: string;
  narrativeStructure: string;
  emotionalProgression: string[];
  language: string;
  durationSeconds: number;
  characterId: string | null;
  ideaId: string | null;
  jobId: string | null;
  seriesId: string | null;
  episodeNumber: number | null;
  latestMetrics: VideoPerformanceSnapshot;
  snapshots: VideoPerformanceSnapshot[];
}

export interface StorytellingDimensionInsight {
  dimension:
    | "pillar"
    | "hook_style"
    | "narrative_structure"
    | "emotional_progression"
    | "duration_bucket"
    | "language"
    | "character_rig";
  key: string;
  label: string;
  sampleCount: number;
  avgViewsPerDay: number | null;
  avgEngagementRatePct: number | null;
  avgRetentionPct: number | null;
  avgViewDurationSeconds: number | null;
  confidence: ConfidenceLevel;
  isObserved: boolean;
  note: string;
}

export interface EpisodeComparisonRow {
  episodeNumber: number;
  title: string;
  videoId: string | null;
  status: string;
  ageDays: number | null;
  ageBucket: VideoAgeBucket | null;
  views: number | null;
  viewsPerDay: number | null;
  engagementRatePct: number | null;
  retentionPct: number | null;
  subscribersGained: number | null;
}

export interface SeriesPerformanceReport {
  seriesId: string;
  seriesTitle: string;
  pillar: ContentPillarId;
  episodeCount: number;
  publishedCount: number;
  totalViews: number;
  avgEngagementRatePct: number | null;
  avgRetentionPct: number | null;
  retentionTrend: "improving" | "declining" | "stable" | "unavailable";
  subscribersGained: number | null;
  comparableBaselineDeltaPct: number | null;
  recommendation: "continue" | "experiment" | "pause" | "conclude";
  recommendationReason: string;
  episodeComparisons: EpisodeComparisonRow[];
}

export interface LearningRecommendation {
  id: string;
  targetArea:
    | "hook"
    | "exposition"
    | "pacing"
    | "ending"
    | "pillar_allocation"
    | "series";
  title: string;
  action: string;
  evidence: string;
  sampleSize: number;
  confidence: ConfidenceLevel;
  expectedImprovement: string;
  isExperiment: boolean;
}

export interface LearningConfig {
  minSampleForLearning: number;
  explorationFloorPct: number;
}

export const DEFAULT_LEARNING_CONFIG: LearningConfig = {
  minSampleForLearning: 3,
  explorationFloorPct: 25,
};

export interface PerformanceFeedbackReport {
  generatedAt: string;
  config: LearningConfig;
  channelOverview: {
    channelId: string | null;
    channelTitle: string | null;
    analyzedVideos: number;
    analyticsApiReachable: boolean;
    medianViewsPerDay: number | null;
    avgEngagementRatePct: number | null;
    avgRetentionPct: number | null;
  };
  ageNormalizationNote: string;
  videos: PublishedStoryRecord[];
  pillarInsights: StorytellingDimensionInsight[];
  hookInsights: StorytellingDimensionInsight[];
  structureInsights: StorytellingDimensionInsight[];
  durationInsights: StorytellingDimensionInsight[];
  retentionInsights: string[];
  seriesReports: SeriesPerformanceReport[];
  recommendations: LearningRecommendation[];
  experimentHistory: Array<{
    ideaId: string;
    title: string;
    pillar: ContentPillarId;
    status: string;
    outcomeNote: string;
  }>;
  dataGaps: string[];
}

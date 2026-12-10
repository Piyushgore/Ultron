import type { YouTubeChannelStats } from "@/lib/types";

export type YouTubeFormatCategory =
  | "shorts"
  | "documentary"
  | "story"
  | "experimental"
  | "standard";

export type YouTubeDurationBucket =
  | "shorts_under_60s"
  | "short_form_1_to_3m"
  | "mid_form_3_to_10m"
  | "long_form_over_10m";

export type YouTubePerformanceTier =
  | "outperformer"
  | "baseline"
  | "underperformer"
  | "insufficient_data";

export interface YouTubeVideoRecord {
  id: string;
  title: string;
  publishedAt: string;
  durationSeconds: number;
  isShort: boolean;
  format: YouTubeFormatCategory;
  durationBucket: YouTubeDurationBucket;
  topic: string;
  views: number;
  likes: number;
  comments: number;
  thumbnail?: string;
  tags: string[];
  // Analytics API v2 metrics (null when scope/data is unavailable)
  watchTimeMinutes: number | null;
  averageViewDurationSeconds: number | null;
  averageViewPercentage: number | null;
  subscribersGained: number | null;
  shares: number | null;
}

export interface YouTubeAnalyticsConnectionStatus {
  googleConnected: boolean;
  youtubeDataAvailable: boolean;
  analyticsScopeGranted: boolean;
  analyticsApiReachable: boolean;
  requiredScope: string;
  authorizeUrl: string;
  status: "connected" | "scope_missing" | "api_error" | "disconnected";
  message: string;
}

export interface YouTubeVideoComparison {
  video: YouTubeVideoRecord;
  viewsVsBaselinePct: number | null;
  engagementRatePct: number;
  tier: YouTubePerformanceTier;
}

export interface YouTubeGroupSummary {
  key: string;
  label: string;
  videoCount: number;
  lowSampleWarning: boolean;
  totalViews: number;
  avgViews: number;
  avgEngagementRatePct: number;
  avgWatchTimeMinutes: number | null;
  avgRetentionPct: number | null;
  performanceVsBaselinePct: number | null;
}

export interface YouTubeChannelBaseline {
  sampleSize: number;
  medianViews: number;
  meanViews: number;
  meanEngagementRatePct: number;
  meanWatchTimeMinutes: number | null;
  meanRetentionPct: number | null;
  lowSampleWarning: boolean;
}

export interface YouTubeShortsSummary {
  count: number;
  totalViews: number;
  avgViews: number;
  avgRetentionPct: number | null;
  shareOfRecentViewsPct: number;
}

export interface YouTubeChannelSnapshot {
  snapshotDate: string; // YYYY-MM-DD (UTC)
  capturedAt: string; // ISO timestamp
  channelId: string;
  channelTitle: string;
  subscribers: number;
  totalViews: number;
  videoCount: number;
  avgViewsRecent: number | null;
  avgEngagementRatePct: number | null;
  shortsSharePct: number | null;
  analyticsAvailable: boolean;
  windowWatchTimeMinutes: number | null;
  windowSubscribersGained: number | null;
}

export interface YouTubeStrategistSignals {
  confidence: "high" | "medium" | "low";
  recommendedFormats: string[];
  dataGaps: string[];
}

export interface YouTubeStudioIntelligenceReport {
  generatedAt: string;
  connection: YouTubeAnalyticsConnectionStatus;
  channel: YouTubeChannelStats | null;
  baseline: YouTubeChannelBaseline;
  videos: YouTubeVideoComparison[];
  topVideos: YouTubeVideoComparison[];
  underperformingVideos: YouTubeVideoComparison[];
  byFormat: YouTubeGroupSummary[];
  byTopic: YouTubeGroupSummary[];
  byDuration: YouTubeGroupSummary[];
  shortsSummary: YouTubeShortsSummary | null;
  snapshots: YouTubeChannelSnapshot[];
  quotaNote: string;
  strategistSignals: YouTubeStrategistSignals;
}

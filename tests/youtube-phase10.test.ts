import assert from "node:assert/strict";
import test from "node:test";
import {
  buildPerformanceFeedbackReport,
  computeVideoAgeBucket,
  normalizeViewsPerDay,
} from "@/lib/server/youtube-studio/feedback/analyzer";
import { getPerformanceFeedbackReport } from "@/lib/server/youtube-studio/feedback/service";
import {
  mergeVideoSnapshots,
  readPersistedFeedback,
} from "@/lib/server/youtube-studio/feedback/store";
import { DEFAULT_LEARNING_CONFIG } from "@/lib/server/youtube-studio/feedback/types";
import { generateContentPlanIdeas } from "@/lib/server/youtube-studio/strategy/generator";
import { scoreFormats } from "@/lib/server/youtube-studio/strategy/scoring";
import { createStarterSeries } from "@/lib/server/youtube-studio/strategy/series";
import { generateContentPlan } from "@/lib/server/youtube-studio/strategy/service";
import { DEFAULT_STRATEGY_CONFIG } from "@/lib/server/youtube-studio/strategy/types";
import type { YouTubeStudioIntelligenceReport } from "@/lib/server/youtube-studio/types";

function makeIntelligence(
  videos: YouTubeStudioIntelligenceReport["videos"],
  analyticsReachable = true
): YouTubeStudioIntelligenceReport {
  return {
    generatedAt: "2026-12-25T12:00:00.000Z",
    connection: {
      googleConnected: true,
      youtubeDataAvailable: true,
      analyticsScopeGranted: analyticsReachable,
      analyticsApiReachable: analyticsReachable,
      requiredScope: "https://www.googleapis.com/auth/yt-analytics.readonly",
      authorizeUrl: "/api/auth/google",
      status: analyticsReachable ? "connected" : "scope_missing",
      message: analyticsReachable ? "Connected" : "Scope missing",
    },
    channel: {
      id: "ch-10",
      title: "ULTRON Story Lab",
      subscribers: "2500",
      views: "120000",
      videos: String(videos.length),
    },
    baseline: {
      sampleSize: videos.length,
      medianViews: 1000,
      meanViews: 1000,
      meanEngagementRatePct: 5,
      meanWatchTimeMinutes: null,
      meanRetentionPct: null,
      lowSampleWarning: videos.length < 5,
    },
    videos,
    topVideos: [],
    underperformingVideos: [],
    byFormat: [],
    byTopic: [],
    byDuration: [],
    shortsSummary: null,
    snapshots: [],
    quotaNote: "Mocked",
    strategistSignals: {
      confidence: videos.length >= 5 ? "medium" : "low",
      recommendedFormats: ["3d_animated_short"],
      dataGaps: analyticsReachable ? [] : ["Retention unavailable"],
    },
  };
}

test("Phase 10: age normalization and unavailable metrics remain null (never zero)", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");
  const young = computeVideoAgeBucket("2026-12-25T10:00:00.000Z", now);
  assert.equal(young.ageBucket, "under_24h");
  assert.equal(normalizeViewsPerDay(500, young.ageHours), null);

  const dayOld = computeVideoAgeBucket("2026-12-24T12:00:00.000Z", now);
  const monthOld = computeVideoAgeBucket("2026-11-25T12:00:00.000Z", now);
  assert.equal(dayOld.ageBucket, "days_1_to_3");
  assert.equal(monthOld.ageBucket, "over_30d");
  assert.equal(normalizeViewsPerDay(1000, dayOld.ageHours), 1000);
  assert.equal(normalizeViewsPerDay(3000, monthOld.ageHours), 100);

  const intel = makeIntelligence(
    [
      {
        video: {
          id: "v-young",
          title: "Mahabharata Vidura",
          publishedAt: "2026-12-25T10:00:00.000Z",
          durationSeconds: 45,
          isShort: true,
          format: "story",
          durationBucket: "shorts_under_60s",
          topic: "Mahabharata",
          views: 400,
          likes: 20,
          comments: 3,
          tags: [],
          watchTimeMinutes: null,
          averageViewDurationSeconds: null,
          averageViewPercentage: null,
          subscribersGained: null,
          shares: null,
        },
        viewsVsBaselinePct: null,
        engagementRatePct: 5.75,
        tier: "baseline",
      },
    ],
    false
  );

  const { feedback } = buildPerformanceFeedbackReport({
    report: intel,
    ideas: [],
    jobs: [],
    seriesList: [],
    storedSnapshots: [],
    config: DEFAULT_LEARNING_CONFIG,
    now,
  });

  assert.equal(feedback.channelOverview.avgRetentionPct, null);
  assert.equal(feedback.videos[0].latestMetrics.averageViewPercentage, null);
  assert.equal(feedback.videos[0].viewsPerDay, null);
});

test("Phase 10: prevents overreaction to 1 video, analyzes series & feeds into future ideas", () => {
  const now = new Date("2026-12-25T12:00:00.000Z");
  const series = createStarterSeries(now);
  series.episodes = [
    {
      episodeNumber: 1,
      ideaId: "idea-ep1",
      title: "Ep 1: The 3:00 AM Dead Tower",
      summary: "Signal detected",
      status: "published",
      createdAt: "2026-12-20T00:00:00.000Z",
    },
  ];

  const intel = makeIntelligence([
    {
      video: {
        id: "vid-ep1",
        title: "Ep 1: The 3:00 AM Dead Tower",
        publishedAt: "2026-12-20T12:00:00.000Z",
        durationSeconds: 45,
        isShort: true,
        format: "shorts",
        durationBucket: "shorts_under_60s",
        topic: "Signal Zero",
        views: 200,
        likes: 10,
        comments: 2,
        tags: [],
        watchTimeMinutes: 120,
        averageViewDurationSeconds: 20,
        averageViewPercentage: 44,
        subscribersGained: 1,
        shares: 1,
      },
      viewsVsBaselinePct: -80,
      engagementRatePct: 6,
      tier: "underperformer",
    },
    {
      video: {
        id: "vid-baseline",
        title: "Space Voyager 1 Signal",
        publishedAt: "2026-12-20T12:00:00.000Z",
        durationSeconds: 45,
        isShort: true,
        format: "shorts",
        durationBucket: "shorts_under_60s",
        topic: "Space",
        views: 5000,
        likes: 250,
        comments: 20,
        tags: [],
        watchTimeMinutes: 3000,
        averageViewDurationSeconds: 36,
        averageViewPercentage: 80,
        subscribersGained: 25,
        shares: 10,
      },
      viewsVsBaselinePct: 100,
      engagementRatePct: 5.4,
      tier: "outperformer",
    },
  ]);

  const { feedback } = buildPerformanceFeedbackReport({
    report: intel,
    ideas: [
      {
        id: "idea-ep1",
        title: "Ep 1: The 3:00 AM Dead Tower",
        concept: "Signal detected",
        topic: "Signal Zero",
        targetAudience: "General",
        format: "3d_animated_short",
        pillar: "serialized_fiction",
        seriesId: series.id,
        episodeNumber: 1,
        openingHook: "At 3:00 AM, why did an offline tower transmit?",
        suggestedDurationSeconds: 45,
        creativeDirection: "Suspense",
        whySelected: "Ep 1",
        supportingEvidence: [],
        expectedDifficulty: "medium",
        confidenceScore: 0.7,
        potentialRisks: [],
        priorityRank: 1,
        isExperiment: false,
        status: "completed",
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
        productionBrief: {
          originalConcept: "Signal",
          scriptRequirements: "Hook",
          sceneShotPlanRequirements: "3 scenes",
          visualStyleDirection: "2.5D",
          narrationRequirements: "Hindi",
          targetAspectRatio: "9:16",
          targetDurationSeconds: 45,
          subtitleRequirements: "SRT",
          assetRequirements: [],
          qualityCriteria: [],
        },
      },
    ],
    jobs: [
      {
        id: "job-1",
        ideaId: "idea-ep1",
        ideaTitle: "Ep 1",
        format: "3d_animated_short",
        aspectRatio: "9:16",
        preset: "final_shorts_1080x1920",
        status: "PUBLISHED",
        progressPct: 100,
        currentStageLabel: "Published",
        retryCount: 0,
        maxRetries: 2,
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
        publishing: {
          privacyStatus: "public",
          youtubeVideoId: "vid-ep1",
        },
      },
    ],
    seriesList: [series],
    storedSnapshots: [],
    config: { minSampleForLearning: 3, explorationFloorPct: 25 },
    now,
  });

  // Single episode underperformance recommends 'experiment', not abandoning the series
  assert.equal(feedback.seriesReports[0].recommendation, "experiment");
  assert.ok(feedback.recommendations.every((r) => r.isExperiment));

  const formatScores = scoreFormats(intel, DEFAULT_STRATEGY_CONFIG);
  const nextIdeas = generateContentPlanIdeas({
    report: intel,
    formatScores,
    topicOpportunities: [],
    config: DEFAULT_STRATEGY_CONFIG,
    existingIdeas: [],
    seriesList: [series],
    feedback,
    now,
  });
  assert.ok(
    nextIdeas.some((i) =>
      i.supportingEvidence.some((e) => e.includes("Learning insight"))
    )
  );
});

test("Phase 10: snapshot deduplication, store migration, and graceful failure isolation", async () => {
  const merged = mergeVideoSnapshots(
    [
      {
        videoId: "v1",
        capturedAt: "2026-12-25T01:00:00.000Z",
        snapshotDate: "2026-12-25",
        ageHours: 12,
        ageBucket: "under_24h",
        views: 100,
        watchTimeMinutes: null,
        averageViewDurationSeconds: null,
        averageViewPercentage: null,
        likes: 5,
        comments: 1,
        shares: null,
        subscribersGained: null,
        impressions: null,
        ctrPct: null,
      },
    ],
    [
      {
        videoId: "v1",
        capturedAt: "2026-12-25T09:00:00.000Z",
        snapshotDate: "2026-12-25",
        ageHours: 20,
        ageBucket: "under_24h",
        views: 250,
        watchTimeMinutes: null,
        averageViewDurationSeconds: null,
        averageViewPercentage: null,
        likes: 12,
        comments: 2,
        shares: null,
        subscribersGained: null,
        impressions: null,
        ctrPct: null,
      },
    ]
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].views, 250);

  const migrated = await readPersistedFeedback({ read: async () => null });
  assert.equal(migrated.config.minSampleForLearning, 3);

  // Even if feedback store fails, generateContentPlan still succeeds
  let savedPlan: unknown = null;
  const plan = await generateContentPlan(
    { replacePlanned: true },
    {
      bypassCooldown: true,
      getIntelligence: async () => makeIntelligence([], false),
      storeDeps: {
        read: async () => null,
        write: async (r) => {
          savedPlan = r;
          return;
        },
      },
    }
  );
  assert.ok(savedPlan);
  assert.ok(plan.ideas.length > 0);
  await getPerformanceFeedbackReport({
    getIntelligence: async () => makeIntelligence([], false),
    readStrategy: async () => ({
      config: DEFAULT_STRATEGY_CONFIG,
      generatedAt: null,
      channelId: null,
      ideas: [],
      decisions: [],
      series: [],
      lastGenerationAt: null,
    }),
    listJobs: async () => [],
    storeDeps: { read: async () => null, write: async () => {} },
  });
});

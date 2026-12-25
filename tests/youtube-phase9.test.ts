import assert from "node:assert/strict";
import test from "node:test";
import { generateOriginalProductionScript } from "@/lib/server/youtube-studio/production/script-generator";
import { generateContentPlanIdeas } from "@/lib/server/youtube-studio/strategy/generator";
import {
  scoreFormats,
  scorePillars,
} from "@/lib/server/youtube-studio/strategy/scoring";
import {
  buildNextEpisodeIdea,
  createStarterSeries,
  syncSeriesEpisodeStatus,
} from "@/lib/server/youtube-studio/strategy/series";
import {
  readPersistedStrategy,
  type StrategyPersistedRecord,
} from "@/lib/server/youtube-studio/strategy/store";
import {
  ALL_CONTENT_PILLARS,
  DEFAULT_STRATEGY_CONFIG,
  type ContentIdea,
} from "@/lib/server/youtube-studio/strategy/types";
import { verifyStoryResearch } from "@/lib/server/youtube-studio/strategy/verification";
import type { YouTubeStudioIntelligenceReport } from "@/lib/server/youtube-studio/types";

function makeMockReport(): YouTubeStudioIntelligenceReport {
  return {
    generatedAt: "2026-12-25T00:00:00.000Z",
    connection: {
      googleConnected: true,
      youtubeDataAvailable: true,
      analyticsScopeGranted: false,
      analyticsApiReachable: false,
      requiredScope: "https://www.googleapis.com/auth/yt-analytics.readonly",
      authorizeUrl: "/api/auth/google",
      status: "scope_missing",
      message: "Unavailable in mock",
    },
    channel: {
      id: "ch-1",
      title: "ULTRON Story Lab",
      subscribers: "1200",
      views: "50000",
      videos: "4",
    },
    baseline: {
      sampleSize: 2,
      medianViews: 1000,
      meanViews: 1000,
      meanEngagementRatePct: 4.5,
      meanWatchTimeMinutes: null,
      meanRetentionPct: null,
      lowSampleWarning: true,
    },
    videos: [
      {
        video: {
          id: "v1",
          title: "Mahabharata Vidura Dharma Dilemma",
          publishedAt: "2026-12-01T00:00:00.000Z",
          durationSeconds: 45,
          isShort: true,
          format: "story",
          durationBucket: "shorts_under_60s",
          topic: "Mahabharata",
          views: 1800,
          likes: 90,
          comments: 12,
          tags: ["mahabharata"],
          watchTimeMinutes: null,
          averageViewDurationSeconds: null,
          averageViewPercentage: null,
          subscribersGained: null,
          shares: null,
        },
        viewsVsBaselinePct: 80,
        engagementRatePct: 5.67,
        tier: "outperformer",
      },
      {
        video: {
          id: "v2",
          title: "Space Voyager 1 Signal Fact",
          publishedAt: "2026-12-02T00:00:00.000Z",
          durationSeconds: 42,
          isShort: true,
          format: "shorts",
          durationBucket: "shorts_under_60s",
          topic: "Space",
          views: 900,
          likes: 40,
          comments: 4,
          tags: ["space"],
          watchTimeMinutes: null,
          averageViewDurationSeconds: null,
          averageViewPercentage: null,
          subscribersGained: null,
          shares: null,
        },
        viewsVsBaselinePct: -10,
        engagementRatePct: 4.89,
        tier: "baseline",
      },
    ],
    topVideos: [],
    underperformingVideos: [],
    byFormat: [],
    byTopic: [],
    byDuration: [],
    shortsSummary: null,
    snapshots: [],
    quotaNote: "Mocked",
    strategistSignals: {
      confidence: "low",
      recommendedFormats: ["3d_animated_short"],
      dataGaps: ["YouTube Analytics retention unavailable"],
    },
  };
}

test("Phase 9: pillar scoring never treats unavailable retention as zero and generates story-first verified ideas", () => {
  const report = makeMockReport();
  const pillarScores = scorePillars(report, DEFAULT_STRATEGY_CONFIG);
  assert.equal(pillarScores.length, ALL_CONTENT_PILLARS.length);
  const myth = pillarScores.find((p) => p.pillar === "indian_mythology");
  assert.ok(myth);
  assert.equal(myth.avgRetentionPct, null);
  assert.ok(myth.missingMetrics.includes("audienceRetentionPct"));

  const formatScores = scoreFormats(report, DEFAULT_STRATEGY_CONFIG);
  const now = new Date("2026-12-25T06:00:00.000Z");
  const ideas = generateContentPlanIdeas({
    report,
    formatScores,
    topicOpportunities: [],
    config: DEFAULT_STRATEGY_CONFIG,
    existingIdeas: [],
    pillarScores,
    seriesList: [createStarterSeries(now)],
    now,
  });

  assert.equal(ideas.length, DEFAULT_STRATEGY_CONFIG.planSize);
  const storyIdeas = ideas.filter((i) => i.storyOutline && i.storyOutline.length >= 3);
  assert.ok(storyIdeas.length >= 4);
  for (const si of storyIdeas) {
    assert.ok(si.openingHook);
    assert.ok(si.curiosityGap);
    assert.ok(si.narrativeArc?.beginning && si.narrativeArc?.payoff);
    assert.notEqual(si.verification?.status, "rejected_insufficient_evidence");
  }
});

test("Phase 9: source verification rejects unsupported facts and false horror claims", () => {
  const badFact = verifyStoryResearch({
    pillar: "unknown_facts",
    title: "95% of humans never notice this",
    concept: "Unsupported stat with no source",
    references: [],
  });
  assert.equal(badFact.status, "rejected_insufficient_evidence");

  const badHorror = verifyStoryResearch({
    pillar: "horror_mystery",
    title: "100% real incident caught on tape",
    concept: "Fake real-footage claim",
    references: [],
  });
  assert.equal(badHorror.status, "rejected_insufficient_evidence");

  const goodMyth = verifyStoryResearch({
    pillar: "indian_mythology",
    title: "Vidura's Counsel",
    concept: "Udyoga Parva moral dilemma",
    references: [
      {
        title: "Udyoga Parva",
        url: "https://sacred-texts.com/hin/m05/index.htm",
        sourceName: "Mahabharata Tradition",
        verified: true,
        claimSummary: "Vidura abstains from war.",
        evidenceStrength: "traditional_text",
      },
    ],
  });
  assert.equal(goodMyth.status, "tradition_noted");
});

test("Phase 9: series intelligence enforces Part 1 context, prevents duplicates, and syncs production script", async () => {
  const now = new Date("2026-12-25T06:00:00.000Z");
  const report = makeMockReport();
  let series = createStarterSeries(now);

  // Episode 1
  const ep1Res = buildNextEpisodeIdea({
    series,
    report,
    existingIdeas: [],
    now,
  });
  assert.equal(ep1Res.idea.episodeNumber, 1);
  assert.equal(ep1Res.idea.isCliffhanger, true);
  series = ep1Res.updatedSeries;

  // Duplicate Ep 1 must be blocked
  assert.throws(
    () =>
      buildNextEpisodeIdea({
        series,
        report,
        existingIdeas: [ep1Res.idea],
        now,
      }),
    /already exists|before Episode 1/
  );

  // Approve Ep 1 -> records previousEpisodeSummary -> unlocks Ep 2
  const synced = syncSeriesEpisodeStatus([series], ep1Res.idea, "approved", now);
  series = synced[0];
  assert.ok(series.previousEpisodeSummary);

  const ep2Res = buildNextEpisodeIdea({
    series,
    report,
    existingIdeas: [ep1Res.idea],
    now,
  });
  assert.equal(ep2Res.idea.episodeNumber, 2);
  assert.ok(ep2Res.idea.openingHook?.includes(series.previousEpisodeSummary!));

  // Production integration preserves Phase 7 character rig & continuityTag
  const prod = await generateOriginalProductionScript(ep2Res.idea, {
    generateWithAi: async () => null,
  });
  assert.equal(prod.script.scenes.length, 3);
  assert.equal(prod.script.scenes[0].characterId, "arav_investigator");
  assert.equal(
    prod.script.scenes[0].continuityTag,
    prod.script.scenes[2].continuityTag
  );
});

test("Phase 9: legacy strategy store migrates older Phase 2 ideas cleanly", async () => {
  const legacyIdea: ContentIdea = {
    id: "legacy-1",
    title: "Mahabharata Karna Insight",
    concept: "Legacy concept",
    topic: "Mahabharata",
    targetAudience: "General",
    format: "animated_story",
    suggestedDurationSeconds: 45,
    creativeDirection: "Story",
    whySelected: "Legacy",
    supportingEvidence: [],
    expectedDifficulty: "medium",
    confidenceScore: 0.5,
    potentialRisks: [],
    priorityRank: 1,
    isExperiment: false,
    status: "planned",
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
    productionBrief: {
      originalConcept: "Legacy",
      scriptRequirements: "Legacy",
      sceneShotPlanRequirements: "Legacy",
      visualStyleDirection: "Legacy",
      narrationRequirements: "Legacy",
      targetAspectRatio: "9:16",
      targetDurationSeconds: 45,
      subtitleRequirements: "Legacy",
      assetRequirements: [],
      qualityCriteria: [],
    },
  };

  const migrated = await readPersistedStrategy({
    read: async (): Promise<StrategyPersistedRecord> => ({
      config: DEFAULT_STRATEGY_CONFIG,
      generatedAt: null,
      channelId: null,
      ideas: [legacyIdea],
      decisions: [],
      lastGenerationAt: null,
    }),
  });
  assert.equal(migrated.ideas[0].pillar, "indian_mythology");
  assert.ok(Array.isArray(migrated.series));
});

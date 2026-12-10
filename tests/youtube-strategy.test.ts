import assert from "node:assert/strict";
import test from "node:test";
import { YOUTUBE_ANALYTICS_SCOPE } from "@/lib/server/google-oauth";
import { buildChannelIntelligenceReport } from "@/lib/server/youtube-studio/analytics";
import {
  generateContentPlanIdeas,
  isNearDuplicateConcept,
} from "@/lib/server/youtube-studio/strategy/generator";
import {
  rankTopicOpportunities,
  scoreFormats,
} from "@/lib/server/youtube-studio/strategy/scoring";
import {
  generateContentPlan,
  updateContentIdea,
  updateStrategyConfiguration,
} from "@/lib/server/youtube-studio/strategy/service";
import type { StrategyPersistedRecord } from "@/lib/server/youtube-studio/strategy/store";
import {
  DEFAULT_STRATEGY_CONFIG,
  type ContentIdea,
} from "@/lib/server/youtube-studio/strategy/types";
import type {
  YouTubeStudioIntelligenceReport,
  YouTubeVideoRecord,
} from "@/lib/server/youtube-studio/types";

function makeReport(params?: {
  analyticsReachable?: boolean;
  videos?: YouTubeVideoRecord[];
}): YouTubeStudioIntelligenceReport {
  const analyticsReachable = params?.analyticsReachable ?? true;
  const videos: YouTubeVideoRecord[] = params?.videos ?? [
    {
      id: "v1",
      title: "3D AI Short #shorts",
      publishedAt: "2026-12-01T00:00:00Z",
      durationSeconds: 42,
      isShort: true,
      format: "shorts",
      durationBucket: "shorts_under_60s",
      topic: "AI & Technology",
      views: 50000, // Viral outlier
      likes: 4000,
      comments: 300,
      tags: [],
      watchTimeMinutes: analyticsReachable ? 25000 : null,
      averageViewDurationSeconds: analyticsReachable ? 34 : null,
      averageViewPercentage: analyticsReachable ? 82 : null,
      subscribersGained: analyticsReachable ? 200 : null,
      shares: analyticsReachable ? 90 : null,
    },
    {
      id: "v2",
      title: "AI Short 2 #shorts",
      publishedAt: "2026-12-02T00:00:00Z",
      durationSeconds: 45,
      isShort: true,
      format: "shorts",
      durationBucket: "shorts_under_60s",
      topic: "AI & Technology",
      views: 1500,
      likes: 120,
      comments: 10,
      tags: [],
      watchTimeMinutes: analyticsReachable ? 800 : null,
      averageViewDurationSeconds: analyticsReachable ? 32 : null,
      averageViewPercentage: analyticsReachable ? 74 : null,
      subscribersGained: analyticsReachable ? 10 : null,
      shares: analyticsReachable ? 5 : null,
    },
    {
      id: "v3",
      title: "Space Documentary",
      publishedAt: "2026-12-03T00:00:00Z",
      durationSeconds: 600,
      isShort: false,
      format: "documentary",
      durationBucket: "mid_form_3_to_10m",
      topic: "Science & Space",
      views: 1400,
      likes: 90,
      comments: 14,
      tags: [],
      watchTimeMinutes: analyticsReachable ? 4200 : null,
      averageViewDurationSeconds: analyticsReachable ? 240 : null,
      averageViewPercentage: analyticsReachable ? 42 : null,
      subscribersGained: analyticsReachable ? 15 : null,
      shares: analyticsReachable ? 4 : null,
    },
  ];

  return buildChannelIntelligenceReport({
    connection: {
      googleConnected: true,
      youtubeDataAvailable: true,
      analyticsScopeGranted: analyticsReachable,
      analyticsApiReachable: analyticsReachable,
      requiredScope: YOUTUBE_ANALYTICS_SCOPE,
      authorizeUrl: "/api/auth/google?analytics=1&next=/studio",
      status: analyticsReachable ? "connected" : "scope_missing",
      message: analyticsReachable ? "Connected" : "Scope missing",
    },
    channel: {
      id: "ch-1",
      title: "ULTRON Studio",
      subscribers: "1500",
      views: "52900",
      videos: String(videos.length),
    },
    videos,
    snapshots: [],
  });
}

test("Strategy scoring: dampens viral outliers, treats missing analytics as unknown, and lowers low-sample confidence", () => {
  const withAnalytics = makeReport({ analyticsReachable: true });
  const withoutAnalytics = makeReport({ analyticsReachable: false });

  const scoresWith = scoreFormats(withAnalytics, DEFAULT_STRATEGY_CONFIG);
  const scoresWithout = scoreFormats(withoutAnalytics, DEFAULT_STRATEGY_CONFIG);

  const shortsWith = scoresWith.find((s) => s.format === "3d_animated_short")!;
  const shortsWithout = scoresWithout.find(
    (s) => s.format === "3d_animated_short"
  )!;

  // Missing analytics must stay null (never 0) and reduce confidence
  assert.equal(shortsWithout.avgRetentionPct, null);
  assert.ok(shortsWithout.missingMetrics.includes("audience_retention"));
  assert.ok(shortsWithout.confidence < shortsWith.confidence);

  // Sample size = 2 cannot reach high confidence
  assert.notEqual(shortsWith.confidenceLabel, "high");

  // Outlier dampening: baselineDeltaPct is bounded to <= 150% (winsorized ratio <= 2.5)
  assert.ok((shortsWith.baselineDeltaPct ?? 0) <= 150);

  // Untested formats get neutral prior 50 and explore role
  const untested = scoresWith.find((s) => s.format === "animated_story")!;
  assert.equal(untested.score, 50);
  assert.equal(untested.allocationRole, "explore");
});

test("Topic prioritization & idea generation: allocates exploration budget and prevents duplicate concepts", () => {
  const report = makeReport();
  const formatScores = scoreFormats(report, DEFAULT_STRATEGY_CONFIG);
  const topics = rankTopicOpportunities(report);
  assert.ok(topics.length >= 2);

  const ideas = generateContentPlanIdeas({
    report,
    formatScores,
    topicOpportunities: topics,
    config: { ...DEFAULT_STRATEGY_CONFIG, planSize: 6, experimentRatio: 0.33 },
    existingIdeas: [],
  });

  assert.equal(ideas.length, 6);
  const experiments = ideas.filter((i) => i.isExperiment);
  assert.equal(experiments.length, 2); // 33% of 6 = 2

  // Every idea has a Phase 3-ready ProductionBrief
  for (const idea of ideas) {
    assert.ok(idea.productionBrief.originalConcept.length > 10);
    assert.ok(
      idea.productionBrief.targetAspectRatio === "9:16" ||
        idea.productionBrief.targetAspectRatio === "16:9"
    );
  }

  // Near-duplicate check blocks identical/overlapping concept
  const first: ContentIdea = ideas[0];
  assert.equal(
    isNearDuplicateConcept(`${first.title} ${first.concept}`, [first]),
    true
  );
  assert.equal(
    isNearDuplicateConcept(
      "Completely Different Cooking Recipe Video",
      [first]
    ),
    false
  );
});

test("Strategy persistence, approvals, rejections, config updates, and cooldown/errors", async () => {
  let db: StrategyPersistedRecord | null = null;
  const storeDeps = {
    read: async () => db,
    write: async (next: StrategyPersistedRecord) => {
      db = next;
    },
  };

  const report = makeReport();
  const baseDeps = {
    getIntelligence: async () => report,
    storeDeps,
    now: () => new Date("2026-12-10T15:00:00Z"),
  };

  // 1. Update config (clamps values safely)
  const configured = await updateStrategyConfiguration(
    { planSize: 4, experimentRatio: 0.5 },
    baseDeps
  );
  assert.equal(configured.config.planSize, 4);
  assert.equal(configured.config.experimentRatio, 0.5);

  // 2. Generate plan
  const generated = await generateContentPlan({}, baseDeps);
  assert.equal(generated.ideas.length, 4);
  assert.ok(generated.decisions.length >= 1);

  // 3. Approve first idea & reject second idea
  const firstId = generated.ideas[0]!.id;
  const secondId = generated.ideas[1]!.id;
  const afterApprove = await updateContentIdea(
    { ideaId: firstId, status: "approved", format: "cinematic_documentary" },
    baseDeps
  );
  const approvedIdea = afterApprove.ideas.find((i) => i.id === firstId)!;
  assert.equal(approvedIdea.status, "approved");
  assert.equal(approvedIdea.format, "cinematic_documentary");
  assert.equal(approvedIdea.productionBrief.targetAspectRatio, "16:9");

  const afterReject = await updateContentIdea(
    { ideaId: secondId, status: "rejected" },
    baseDeps
  );
  assert.equal(
    afterReject.ideas.find((i) => i.id === secondId)?.status,
    "rejected"
  );

  // 4. Cooldown blocks immediate loop regeneration
  await assert.rejects(
    () => generateContentPlan({}, baseDeps),
    /cooldown active/i
  );

  // 5. Invalid idea ID throws cleanly
  await assert.rejects(
    () => updateContentIdea({ ideaId: "nonexistent", status: "approved" }, baseDeps),
    /not found/i
  );
});

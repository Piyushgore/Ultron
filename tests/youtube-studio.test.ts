import assert from "node:assert/strict";
import test from "node:test";
import {
  GOOGLE_DEFAULT_SCOPES,
  YOUTUBE_ANALYTICS_SCOPE,
  buildGoogleAuthUrl,
} from "@/lib/server/google-oauth";
import {
  buildChannelIntelligenceReport,
  classifyDurationBucket,
  classifyVideoFormat,
  classifyVideoTopic,
  parseIso8601Duration,
} from "@/lib/server/youtube-studio/analytics";
import { getYouTubeChannelIntelligence } from "@/lib/server/youtube-studio/intelligence";
import { recordChannelSnapshot } from "@/lib/server/youtube-studio/snapshots";
import type {
  YouTubeChannelSnapshot,
  YouTubeVideoRecord,
} from "@/lib/server/youtube-studio/types";

test("YouTube OAuth scopes: keeps default scopes unchanged and adds yt-analytics.readonly only on explicit opt-in", () => {
  assert.equal(GOOGLE_DEFAULT_SCOPES.includes(YOUTUBE_ANALYTICS_SCOPE), false);
  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "test-client-id";
  try {
    const defaultUrl = buildGoogleAuthUrl({
      baseUrl: "http://localhost:3000",
      state: "s1",
    });
    assert.ok(defaultUrl);
    assert.equal(defaultUrl.includes("yt-analytics.readonly"), false);

    const optInUrl = buildGoogleAuthUrl({
      baseUrl: "http://localhost:3000",
      state: "s2",
      includeYouTubeAnalytics: true,
    });
    assert.ok(optInUrl);
    assert.equal(optInUrl.includes("yt-analytics.readonly"), true);
  } finally {
    if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevClientId;
  }
});

test("YouTube Analytics classification & baseline calculations handle formats, topics, durations, and low sample sizes", () => {
  assert.equal(parseIso8601Duration("PT45S"), 45);
  assert.equal(parseIso8601Duration("PT12M30S"), 750);
  assert.equal(classifyDurationBucket(45), "shorts_under_60s");
  assert.equal(classifyDurationBucket(750), "long_form_over_10m");

  assert.deepEqual(
    classifyVideoFormat({ title: "3D AI Robot #shorts", durationSeconds: 38 }),
    { format: "shorts", isShort: true }
  );
  assert.deepEqual(
    classifyVideoFormat({
      title: "The History of Quantum Computing Documentary",
      durationSeconds: 720,
    }),
    { format: "documentary", isShort: false }
  );
  assert.equal(
    classifyVideoTopic({ title: "3D Blender Sci-Fi Render" }),
    "3D & Animation"
  );

  const sampleVideos: YouTubeVideoRecord[] = [
    {
      id: "v1",
      title: "AI Short #shorts",
      publishedAt: "2026-12-01T00:00:00Z",
      durationSeconds: 40,
      isShort: true,
      format: "shorts",
      durationBucket: "shorts_under_60s",
      topic: "AI & Technology",
      views: 5000,
      likes: 400,
      comments: 30,
      tags: [],
      watchTimeMinutes: 2800,
      averageViewDurationSeconds: 34,
      averageViewPercentage: 85,
      subscribersGained: 45,
      shares: 20,
    },
    {
      id: "v2",
      title: "Space Documentary",
      publishedAt: "2026-12-02T00:00:00Z",
      durationSeconds: 600,
      isShort: false,
      format: "documentary",
      durationBucket: "mid_form_3_to_10m",
      topic: "Science & Space",
      views: 1000,
      likes: 60,
      comments: 10,
      tags: [],
      watchTimeMinutes: 4000,
      averageViewDurationSeconds: 240,
      averageViewPercentage: 40,
      subscribersGained: 12,
      shares: 5,
    },
    {
      id: "v3",
      title: "Weak Experimental Test",
      publishedAt: "2026-12-03T00:00:00Z",
      durationSeconds: 150,
      isShort: false,
      format: "experimental",
      durationBucket: "short_form_1_to_3m",
      topic: "General",
      views: 200,
      likes: 5,
      comments: 1,
      tags: [],
      watchTimeMinutes: 100,
      averageViewDurationSeconds: 30,
      averageViewPercentage: 20,
      subscribersGained: 0,
      shares: 0,
    },
  ];

  const report = buildChannelIntelligenceReport({
    connection: {
      googleConnected: true,
      youtubeDataAvailable: true,
      analyticsScopeGranted: true,
      analyticsApiReachable: true,
      requiredScope: YOUTUBE_ANALYTICS_SCOPE,
      authorizeUrl: "/api/auth/google?analytics=1&next=/studio",
      status: "connected",
      message: "Connected",
    },
    channel: {
      id: "ch-1",
      title: "ULTRON Test Studio",
      subscribers: "1200",
      views: "6200",
      videos: "3",
    },
    videos: sampleVideos,
    snapshots: [],
  });

  assert.equal(report.baseline.medianViews, 1000);
  assert.equal(report.baseline.lowSampleWarning, true);
  assert.equal(report.topVideos[0]?.video.id, "v1");
  assert.equal(report.topVideos[0]?.tier, "outperformer");
  assert.equal(report.underperformingVideos[0]?.video.id, "v3");
  assert.equal(report.shortsSummary?.count, 1);
  assert.equal(report.shortsSummary?.avgRetentionPct, 85);
});

test("Snapshots: deduplicates same-day channel snapshots and preserves historical days", async () => {
  let stored: YouTubeChannelSnapshot[] = [
    {
      snapshotDate: "2026-12-09",
      capturedAt: "2026-12-09T10:00:00Z",
      channelId: "ch-1",
      channelTitle: "ULTRON Test Studio",
      subscribers: 100,
      totalViews: 1000,
      videoCount: 2,
      avgViewsRecent: 500,
      avgEngagementRatePct: 4.5,
      shortsSharePct: 50,
      analyticsAvailable: false,
      windowWatchTimeMinutes: null,
      windowSubscribersGained: null,
    },
  ];

  const deps = {
    read: async () => stored,
    write: async (next: YouTubeChannelSnapshot[]) => {
      stored = next;
    },
  };

  await recordChannelSnapshot(
    {
      ...stored[0],
      snapshotDate: "2026-12-10",
      subscribers: 110,
      totalViews: 1500,
    },
    deps
  );
  const afterDup = await recordChannelSnapshot(
    {
      ...stored[0],
      snapshotDate: "2026-12-10",
      subscribers: 115,
      totalViews: 1700,
    },
    deps
  );

  assert.equal(afterDup.length, 2);
  assert.equal(afterDup[1]?.snapshotDate, "2026-12-10");
  assert.equal(afterDup[1]?.subscribers, 115);
  assert.equal(afterDup[1]?.totalViews, 1700);
});

test("Channel Intelligence Service: handles missing Analytics scope and Data API failures honestly", async () => {
  let savedSnapshots: YouTubeChannelSnapshot[] = [];
  const noScopeReport = await getYouTubeChannelIntelligence({
    getAuth: async () => ({
      accessToken: "mock-token",
      session: {
        accessToken: "mock-token",
        expiresAt: Date.now() + 60_000,
        scopes: ["https://www.googleapis.com/auth/youtube.readonly"],
      },
    }),
    snapshotDeps: {
      read: async () => savedSnapshots,
      write: async (next) => {
        savedSnapshots = next;
      },
    },
    fetchFn: async (input) => {
      const url = String(input);
      if (url.includes("/youtube/v3/channels")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "ch-1",
                snippet: { title: "ULTRON Channel" },
                statistics: {
                  subscriberCount: "500",
                  viewCount: "25000",
                  videoCount: "4",
                },
                contentDetails: { relatedPlaylists: { uploads: "UU1" } },
              },
            ],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/youtube/v3/playlistItems")) {
        return new Response(
          JSON.stringify({
            items: [{ contentDetails: { videoId: "vid-1" } }],
          }),
          { status: 200 }
        );
      }
      if (url.includes("/youtube/v3/videos")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: "vid-1",
                snippet: {
                  title: "ULTRON Story #shorts",
                  publishedAt: "2026-12-08T00:00:00Z",
                },
                contentDetails: { duration: "PT50S" },
                statistics: {
                  viewCount: "1200",
                  likeCount: "80",
                  commentCount: "5",
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  });

  assert.equal(noScopeReport.connection.status, "scope_missing");
  assert.equal(noScopeReport.connection.analyticsScopeGranted, false);
  assert.equal(noScopeReport.videos[0]?.video.watchTimeMinutes, null);
  assert.equal(noScopeReport.videos[0]?.video.averageViewPercentage, null);
  assert.equal(noScopeReport.snapshots.length, 1);

  const apiFailReport = await getYouTubeChannelIntelligence({
    getAuth: async () => ({
      accessToken: "mock-token",
      session: {
        accessToken: "mock-token",
        expiresAt: Date.now() + 60_000,
        scopes: ["https://www.googleapis.com/auth/youtube.readonly"],
      },
    }),
    snapshotDeps: {
      read: async () => savedSnapshots,
      write: async (next) => {
        savedSnapshots = next;
      },
    },
    fetchFn: async () =>
      new Response(
        JSON.stringify({ error: { message: "Quota exceeded" } }),
        { status: 403 }
      ),
  });
  assert.equal(apiFailReport.connection.status, "api_error");
  assert.match(apiFailReport.connection.message, /Quota exceeded/);
});

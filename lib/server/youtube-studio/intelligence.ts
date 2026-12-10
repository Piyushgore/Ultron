import {
  YOUTUBE_ANALYTICS_SCOPE,
  getValidGoogleAccessToken,
} from "@/lib/server/google-oauth";
import type { YouTubeChannelStats } from "@/lib/types";
import {
  buildChannelIntelligenceReport,
  classifyDurationBucket,
  classifyVideoFormat,
  classifyVideoTopic,
  parseIso8601Duration,
} from "./analytics";
import {
  listChannelSnapshots,
  recordChannelSnapshot,
  toUtcSnapshotDate,
  type SnapshotStoreDeps,
} from "./snapshots";
import type {
  YouTubeAnalyticsConnectionStatus,
  YouTubeChannelSnapshot,
  YouTubeStudioIntelligenceReport,
  YouTubeVideoRecord,
} from "./types";

const AUTHORIZE_ANALYTICS_URL = "/api/auth/google?analytics=1&next=/studio";

interface AnalyticsVideoMetricsRow {
  views?: number;
  estimatedMinutesWatched?: number;
  averageViewDuration?: number;
  averageViewPercentage?: number;
  subscribersGained?: number;
  likes?: number;
  comments?: number;
  shares?: number;
}

export interface ChannelIntelligenceDeps {
  fetchFn?: typeof fetch;
  snapshotDeps?: SnapshotStoreDeps;
  getAuth?: typeof getValidGoogleAccessToken;
  now?: () => Date;
}

function buildDisconnectedReport(
  snapshots: YouTubeChannelSnapshot[],
  message = "Google / YouTube account is not connected. Connect Google in Hub to inspect channel intelligence."
): YouTubeStudioIntelligenceReport {
  return buildChannelIntelligenceReport({
    connection: {
      googleConnected: false,
      youtubeDataAvailable: false,
      analyticsScopeGranted: false,
      analyticsApiReachable: false,
      requiredScope: YOUTUBE_ANALYTICS_SCOPE,
      authorizeUrl: AUTHORIZE_ANALYTICS_URL,
      status: "disconnected",
      message,
    },
    channel: null,
    videos: [],
    snapshots,
  });
}

async function fetchYouTubeAnalyticsByVideo(params: {
  accessToken: string;
  fetchFn: typeof fetch;
  now: Date;
}): Promise<{
  ok: boolean;
  scopeMissing?: boolean;
  errorMessage?: string;
  byVideoId: Map<string, AnalyticsVideoMetricsRow>;
}> {
  const endDate = params.now.toISOString().slice(0, 10);
  const start = new Date(params.now.getTime() - 90 * 24 * 60 * 60 * 1000);
  const startDate = start.toISOString().slice(0, 10);

  const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
  url.searchParams.set("ids", "channel==MINE");
  url.searchParams.set("startDate", startDate);
  url.searchParams.set("endDate", endDate);
  url.searchParams.set(
    "metrics",
    "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,likes,comments,shares"
  );
  url.searchParams.set("dimensions", "video");
  url.searchParams.set("sort", "-views");
  url.searchParams.set("maxResults", "25");

  const res = await params.fetchFn(url.toString(), {
    headers: { Authorization: `Bearer ${params.accessToken}` },
  });

  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    const errMsg = String(
      errJson?.error?.message || `YouTube Analytics API error (${res.status})`
    );
    const isPermissionError =
      res.status === 401 ||
      res.status === 403 ||
      /insufficient|permission|scope/i.test(errMsg);

    return {
      ok: false,
      scopeMissing: isPermissionError,
      errorMessage: errMsg,
      byVideoId: new Map(),
    };
  }

  const data = (await res.json().catch(() => ({}))) as {
    columnHeaders?: Array<{ name: string }>;
    rows?: Array<Array<string | number>>;
  };

  const headers = (data.columnHeaders || []).map((h) => h.name);
  const byVideoId = new Map<string, AnalyticsVideoMetricsRow>();
  for (const row of data.rows || []) {
    const idxVideo = headers.indexOf("video");
    if (idxVideo === -1) continue;
    const videoId = String(row[idxVideo] || "");
    if (!videoId) continue;

    const getNum = (col: string): number | undefined => {
      const idx = headers.indexOf(col);
      if (idx === -1) return undefined;
      const val = Number(row[idx]);
      return Number.isFinite(val) ? val : undefined;
    };

    byVideoId.set(videoId, {
      views: getNum("views"),
      estimatedMinutesWatched: getNum("estimatedMinutesWatched"),
      averageViewDuration: getNum("averageViewDuration"),
      averageViewPercentage: getNum("averageViewPercentage"),
      subscribersGained: getNum("subscribersGained"),
      likes: getNum("likes"),
      comments: getNum("comments"),
      shares: getNum("shares"),
    });
  }

  return { ok: true, byVideoId };
}

export async function getYouTubeChannelIntelligence(
  deps: ChannelIntelligenceDeps = {}
): Promise<YouTubeStudioIntelligenceReport> {
  const fetchFn = deps.fetchFn ?? fetch;
  const snapshotDeps = deps.snapshotDeps ?? {};
  const getAuth = deps.getAuth ?? getValidGoogleAccessToken;
  const now = (deps.now ?? (() => new Date()))();

  const { session, accessToken } = await getAuth();
  if (!accessToken || !session) {
    const existing = await listChannelSnapshots(undefined, snapshotDeps);
    return buildDisconnectedReport(existing);
  }

  // 1. Fetch Channel Info (1 Data API unit)
  const channelUrl = new URL("https://www.googleapis.com/youtube/v3/channels");
  channelUrl.searchParams.set("part", "snippet,statistics,contentDetails");
  channelUrl.searchParams.set("mine", "true");

  const channelRes = await fetchFn(channelUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!channelRes.ok) {
    const errJson = await channelRes.json().catch(() => ({}));
    const errMsg = String(
      errJson?.error?.message || `YouTube Data API error (${channelRes.status})`
    );
    const existing = await listChannelSnapshots(undefined, snapshotDeps);
    return buildChannelIntelligenceReport({
      generatedAt: now.toISOString(),
      connection: {
        googleConnected: true,
        youtubeDataAvailable: false,
        analyticsScopeGranted: session.scopes.includes(YOUTUBE_ANALYTICS_SCOPE),
        analyticsApiReachable: false,
        requiredScope: YOUTUBE_ANALYTICS_SCOPE,
        authorizeUrl: AUTHORIZE_ANALYTICS_URL,
        status: "api_error",
        message: errMsg,
      },
      channel: null,
      videos: [],
      snapshots: existing,
    });
  }

  const channelJson = await channelRes.json();
  const channelItem = channelJson.items?.[0];
  if (!channelItem) {
    const existing = await listChannelSnapshots(undefined, snapshotDeps);
    return buildDisconnectedReport(
      existing,
      "No YouTube channel found on the connected Google account."
    );
  }

  const channel: YouTubeChannelStats = {
    id: String(channelItem.id),
    title: String(channelItem.snippet?.title || "My Channel"),
    subscribers: String(channelItem.statistics?.subscriberCount || "0"),
    views: String(channelItem.statistics?.viewCount || "0"),
    videos: String(channelItem.statistics?.videoCount || "0"),
    thumbnail: channelItem.snippet?.thumbnails?.default?.url,
  };

  // 2. Fetch up to 25 recent uploads (1 playlistItems call + 1 batched videos call)
  const uploadsPlaylistId =
    channelItem.contentDetails?.relatedPlaylists?.uploads;
  const rawVideos: Array<{
    id: string;
    title: string;
    description: string;
    publishedAt: string;
    durationSeconds: number;
    tags: string[];
    categoryId?: string;
    views: number;
    likes: number;
    comments: number;
    thumbnail?: string;
  }> = [];

  if (uploadsPlaylistId) {
    const playlistUrl = new URL(
      "https://www.googleapis.com/youtube/v3/playlistItems"
    );
    playlistUrl.searchParams.set("part", "contentDetails");
    playlistUrl.searchParams.set("playlistId", uploadsPlaylistId);
    playlistUrl.searchParams.set("maxResults", "25");

    const playlistRes = await fetchFn(playlistUrl.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (playlistRes.ok) {
      const playlistJson = await playlistRes.json();
      const videoIds = (playlistJson.items || [])
        .map(
          (item: { contentDetails?: { videoId?: string } }) =>
            item.contentDetails?.videoId
        )
        .filter(Boolean) as string[];

      if (videoIds.length > 0) {
        const videosUrl = new URL(
          "https://www.googleapis.com/youtube/v3/videos"
        );
        videosUrl.searchParams.set("part", "snippet,statistics,contentDetails");
        videosUrl.searchParams.set("id", videoIds.slice(0, 25).join(","));

        const videosRes = await fetchFn(videosUrl.toString(), {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (videosRes.ok) {
          const videosJson = await videosRes.json();
          for (const item of videosJson.items || []) {
            rawVideos.push({
              id: String(item.id),
              title: String(item.snippet?.title || "Untitled Video"),
              description: String(item.snippet?.description || ""),
              publishedAt: String(item.snippet?.publishedAt || ""),
              durationSeconds: parseIso8601Duration(
                item.contentDetails?.duration
              ),
              tags: Array.isArray(item.snippet?.tags)
                ? item.snippet.tags.map(String)
                : [],
              categoryId: item.snippet?.categoryId
                ? String(item.snippet.categoryId)
                : undefined,
              views: Number(item.statistics?.viewCount || 0),
              likes: Number(item.statistics?.likeCount || 0),
              comments: Number(item.statistics?.commentCount || 0),
              thumbnail: item.snippet?.thumbnails?.medium?.url,
            });
          }
        }
      }
    }
  }

  // 3. Check & fetch YouTube Analytics API v2 metrics if scope is granted
  const hasAnalyticsScope = session.scopes.includes(YOUTUBE_ANALYTICS_SCOPE);
  let analyticsByVideo = new Map<string, AnalyticsVideoMetricsRow>();
  let connection: YouTubeAnalyticsConnectionStatus;

  if (!hasAnalyticsScope) {
    connection = {
      googleConnected: true,
      youtubeDataAvailable: true,
      analyticsScopeGranted: false,
      analyticsApiReachable: false,
      requiredScope: YOUTUBE_ANALYTICS_SCOPE,
      authorizeUrl: AUTHORIZE_ANALYTICS_URL,
      status: "scope_missing",
      message:
        "YouTube Data API v3 is connected, but YouTube Analytics API (yt-analytics.readonly) is not authorized yet. Watch time, retention, subscribers gained, and shares require explicit authorization.",
    };
  } else {
    const analyticsResult = await fetchYouTubeAnalyticsByVideo({
      accessToken,
      fetchFn,
      now,
    });
    analyticsByVideo = analyticsResult.byVideoId;

    if (analyticsResult.ok) {
      connection = {
        googleConnected: true,
        youtubeDataAvailable: true,
        analyticsScopeGranted: true,
        analyticsApiReachable: true,
        requiredScope: YOUTUBE_ANALYTICS_SCOPE,
        authorizeUrl: AUTHORIZE_ANALYTICS_URL,
        status: "connected",
        message:
          "YouTube Data API v3 and YouTube Analytics API v2 are both connected.",
      };
    } else if (analyticsResult.scopeMissing) {
      connection = {
        googleConnected: true,
        youtubeDataAvailable: true,
        analyticsScopeGranted: false,
        analyticsApiReachable: false,
        requiredScope: YOUTUBE_ANALYTICS_SCOPE,
        authorizeUrl: AUTHORIZE_ANALYTICS_URL,
        status: "scope_missing",
        message:
          analyticsResult.errorMessage ||
          "YouTube Analytics API rejected the token due to missing yt-analytics.readonly scope.",
      };
    } else {
      connection = {
        googleConnected: true,
        youtubeDataAvailable: true,
        analyticsScopeGranted: true,
        analyticsApiReachable: false,
        requiredScope: YOUTUBE_ANALYTICS_SCOPE,
        authorizeUrl: AUTHORIZE_ANALYTICS_URL,
        status: "api_error",
        message:
          analyticsResult.errorMessage ||
          "YouTube Analytics API returned an error; showing Data API metrics only.",
      };
    }
  }

  // 4. Merge Data API + Analytics API records honestly (never fake missing fields)
  const videos: YouTubeVideoRecord[] = rawVideos.map((raw) => {
    const { format, isShort } = classifyVideoFormat({
      title: raw.title,
      description: raw.description,
      tags: raw.tags,
      durationSeconds: raw.durationSeconds,
    });
    const topic = classifyVideoTopic({
      title: raw.title,
      tags: raw.tags,
      categoryId: raw.categoryId,
    });
    const analytics = analyticsByVideo.get(raw.id);

    return {
      id: raw.id,
      title: raw.title,
      publishedAt: raw.publishedAt,
      durationSeconds: raw.durationSeconds,
      isShort,
      format,
      durationBucket: classifyDurationBucket(raw.durationSeconds),
      topic,
      views: raw.views,
      likes: raw.likes,
      comments: raw.comments,
      thumbnail: raw.thumbnail,
      tags: raw.tags,
      watchTimeMinutes:
        analytics?.estimatedMinutesWatched !== undefined
          ? Number(analytics.estimatedMinutesWatched.toFixed(1))
          : null,
      averageViewDurationSeconds:
        analytics?.averageViewDuration !== undefined
          ? Math.round(analytics.averageViewDuration)
          : null,
      averageViewPercentage:
        analytics?.averageViewPercentage !== undefined
          ? Number(analytics.averageViewPercentage.toFixed(1))
          : null,
      subscribersGained:
        analytics?.subscribersGained !== undefined
          ? Math.round(analytics.subscribersGained)
          : null,
      shares:
        analytics?.shares !== undefined ? Math.round(analytics.shares) : null,
    };
  });

  // 5. Build initial report & persist deduplicated daily snapshot
  const preliminaryReport = buildChannelIntelligenceReport({
    generatedAt: now.toISOString(),
    connection,
    channel,
    videos,
    snapshots: [],
  });

  const windowWatchTime =
    connection.analyticsApiReachable && videos.some((v) => v.watchTimeMinutes !== null)
      ? Number(
          videos
            .reduce((sum, v) => sum + (v.watchTimeMinutes || 0), 0)
            .toFixed(1)
        )
      : null;
  const windowSubsGained =
    connection.analyticsApiReachable &&
    videos.some((v) => v.subscribersGained !== null)
      ? videos.reduce((sum, v) => sum + (v.subscribersGained || 0), 0)
      : null;

  const snapshot: YouTubeChannelSnapshot = {
    snapshotDate: toUtcSnapshotDate(now),
    capturedAt: now.toISOString(),
    channelId: channel.id,
    channelTitle: channel.title,
    subscribers: Number(channel.subscribers || 0),
    totalViews: Number(channel.views || 0),
    videoCount: Number(channel.videos || 0),
    avgViewsRecent:
      videos.length > 0 ? preliminaryReport.baseline.meanViews : null,
    avgEngagementRatePct:
      videos.length > 0
        ? preliminaryReport.baseline.meanEngagementRatePct
        : null,
    shortsSharePct:
      preliminaryReport.shortsSummary?.shareOfRecentViewsPct ?? null,
    analyticsAvailable: connection.analyticsApiReachable,
    windowWatchTimeMinutes: windowWatchTime,
    windowSubscribersGained: windowSubsGained,
  };

  const snapshots = await recordChannelSnapshot(snapshot, snapshotDeps);

  return buildChannelIntelligenceReport({
    generatedAt: now.toISOString(),
    connection,
    channel,
    videos,
    snapshots,
  });
}

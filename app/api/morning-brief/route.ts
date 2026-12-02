import { NextResponse } from "next/server";
import { generateMorningBriefWithSearch } from "@/lib/server/gemini";
import {
  fetchTodayCalendarEvents,
  fetchYouTubeDashboard,
} from "@/lib/server/google-apis";
import { getValidGoogleAccessToken } from "@/lib/server/google-oauth";
import { DEFAULT_SEED_MEMORIES } from "@/lib/server/memory-file";
import type {
  CalendarEventItem,
  MemoryItem,
  MorningBriefResult,
  YouTubeDashboardData,
} from "@/lib/types";

const BRIEF_DISCLAIMER = "General info, not investment advice";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const clientMemories = Array.isArray(body?.memories)
      ? (body.memories as MemoryItem[])
      : DEFAULT_SEED_MEMORIES;
    const explicitWatchlist = Array.isArray(body?.watchlist)
      ? (body.watchlist as string[]).filter(Boolean)
      : [];

    const watchlistFromMemory = clientMemories
      .filter((m) => m.category === "watchlist")
      .flatMap((m) =>
        m.content
          .replace(/^stock watchlist:\s*/i, "")
          .split(/[,;\n]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      );

    const watchlist =
      explicitWatchlist.length > 0
        ? explicitWatchlist
        : watchlistFromMemory.length > 0
          ? watchlistFromMemory
          : ["NIFTY 50", "RELIANCE", "TCS", "TATAMOTORS", "HDFCBANK"];

    const { accessToken } = await getValidGoogleAccessToken();
    let calendarEvents: CalendarEventItem[] = [];
    let youtubeData: YouTubeDashboardData | null = null;

    if (accessToken) {
      const [calResult, ytResult] = await Promise.allSettled([
        fetchTodayCalendarEvents(accessToken),
        fetchYouTubeDashboard(accessToken),
      ]);
      if (calResult.status === "fulfilled") {
        calendarEvents = calResult.value;
      }
      if (ytResult.status === "fulfilled") {
        youtubeData = ytResult.value;
      }
    }

    const aiBrief = await generateMorningBriefWithSearch({
      watchlist,
      memories: clientMemories,
      calendarEvents,
      youtubeData,
    });

    const result: MorningBriefResult = {
      generatedAt: new Date().toISOString(),
      disclaimer: BRIEF_DISCLAIMER,
      briefMarkdown: aiBrief.briefMarkdown.includes(BRIEF_DISCLAIMER)
        ? aiBrief.briefMarkdown
        : `${aiBrief.briefMarkdown}\n\n_${BRIEF_DISCLAIMER}._`,
      spokenSummary: aiBrief.spokenSummary,
      watchlist,
      calendarEvents,
      youtubeChannel: youtubeData?.channel || null,
      groundingSources: aiBrief.groundingSources,
      googleConnected: Boolean(accessToken),
    };

    return NextResponse.json(result);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to build morning brief.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

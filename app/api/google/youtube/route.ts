import { NextResponse } from "next/server";
import { generateYouTubeIdeasAndDrafts } from "@/lib/server/gemini";
import { fetchYouTubeDashboard } from "@/lib/server/google-apis";
import { getValidGoogleAccessToken } from "@/lib/server/google-oauth";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
} from "@/lib/server/memory-file";
import type { MemoryItem, YouTubeDashboardData } from "@/lib/types";

export async function GET() {
  const { accessToken } = await getValidGoogleAccessToken();
  if (!accessToken) {
    return NextResponse.json(
      { error: "Google account not connected." },
      { status: 401 }
    );
  }

  try {
    const data = await fetchYouTubeDashboard(accessToken);
    return NextResponse.json(data);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to load YouTube data.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const youtubeData = body?.youtubeData as YouTubeDashboardData | undefined;
    const clientMemories = Array.isArray(body?.memories)
      ? (body.memories as MemoryItem[])
      : [];

    if (!youtubeData) {
      return NextResponse.json(
        { error: "YouTube dashboard data is required." },
        { status: 400 }
      );
    }

    const fileMemories = await readMemoriesFromFile();
    const memories = [
      ...DEFAULT_SEED_MEMORIES,
      ...(fileMemories || []),
      ...clientMemories,
    ];

    const drafts = await generateYouTubeIdeasAndDrafts({
      youtubeData,
      memories,
    });

    return NextResponse.json(drafts);
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to generate YouTube drafts.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

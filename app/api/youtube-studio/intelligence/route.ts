import { NextResponse } from "next/server";
import { getYouTubeChannelIntelligence } from "@/lib/server/youtube-studio/intelligence";

export async function GET() {
  try {
    const report = await getYouTubeChannelIntelligence();
    return NextResponse.json(report, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to load YouTube Studio channel intelligence.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

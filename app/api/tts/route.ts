import { NextResponse } from "next/server";

export async function GET() {
  return NextResponse.json(
    {
      available: false,
      provider: "elevenlabs",
      reason:
        "ElevenLabs is reserved exclusively for YouTube Studio video narration and is disabled for Core assistant voice.",
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST() {
  return NextResponse.json(
    {
      error:
        "ElevenLabs is reserved exclusively for YouTube Studio video narration and cannot be used for Core assistant voice.",
      code: "ELEVENLABS_STUDIO_ONLY",
    },
    { status: 410 }
  );
}

import { NextResponse } from "next/server";
import {
  getLocalKokoroStatus,
  synthesizeLocalKokoroWav,
} from "@/lib/server/tts/local-kokoro";

export async function GET() {
  try {
    const status = await getLocalKokoroStatus();
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const msg =
      error instanceof Error
        ? error.message
        : "Failed to inspect local Kokoro TTS.";
    return NextResponse.json(
      {
        available: false,
        provider: "kokoro_local",
        voiceId: "am_michael",
        voiceLabel: "ULTRON Cinematic Male (am_michael)",
        reason: msg,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: Request) {
  try {
    const status = await getLocalKokoroStatus();
    if (!status.available) {
      return NextResponse.json(
        {
          error: status.reason || "Local Kokoro TTS is unavailable.",
          code: "KOKORO_UNAVAILABLE",
        },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const rawText = String(body?.text || "").trim();
    if (!rawText) {
      return NextResponse.json(
        { error: "Text is required for Kokoro speech synthesis." },
        { status: 400 }
      );
    }

    const rate = typeof body?.rate === "number" ? body.rate : undefined;
    const voice = typeof body?.voice === "string" ? body.voice : undefined;
    const { audio, voiceId } = await synthesizeLocalKokoroWav(rawText, {
      voice,
      rate,
      signal: request.signal,
    });

    return new Response(new Uint8Array(audio), {
      status: 200,
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
        "X-Ultron-Provider": "kokoro_local",
        "X-Ultron-Voice": voiceId,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return NextResponse.json(
        { error: "Kokoro speech synthesis aborted." },
        { status: 499 }
      );
    }
    const msg =
      error instanceof Error ? error.message : "Local Kokoro synthesis failed.";
    return NextResponse.json(
      { error: msg, code: "KOKORO_SYNTHESIS_ERROR" },
      { status: 500 }
    );
  }
}

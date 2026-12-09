import { NextResponse } from "next/server";
import {
  getLocalPiperStatus,
  synthesizeLocalPiperWav,
} from "@/lib/server/tts/local-piper";

export async function GET() {
  try {
    const status = await getLocalPiperStatus();
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to inspect local Piper TTS.";
    return NextResponse.json(
      {
        available: false,
        provider: "piper_local",
        voiceId: "en_GB-northern_english_male-medium",
        voiceLabel: "ULTRON Neural British Male",
        reason: msg,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: Request) {
  try {
    const status = await getLocalPiperStatus();
    if (!status.available) {
      return NextResponse.json(
        {
          error: status.reason || "Local Piper TTS is unavailable.",
          code: "PIPER_UNAVAILABLE",
        },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => ({}));
    const rawText = String(body?.text || "").trim();
    if (!rawText) {
      return NextResponse.json(
        { error: "Text is required for local speech synthesis." },
        { status: 400 }
      );
    }

    const rate = typeof body?.rate === "number" ? body.rate : undefined;
    const candidateId =
      typeof body?.candidateId === "string" ? body.candidateId : undefined;
    const mastering =
      typeof body?.mastering === "boolean" ? body.mastering : true;
    const { audio, voiceId } = await synthesizeLocalPiperWav(rawText, {
      rate,
      candidateId,
      mastering,
      signal: request.signal,
    });

    return new Response(new Uint8Array(audio), {
      status: 200,
      headers: {
        "Content-Type": "audio/wav",
        "Cache-Control": "no-store",
        "X-Ultron-Provider": "piper_local",
        "X-Ultron-Voice": voiceId,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      return NextResponse.json({ error: "Speech synthesis aborted." }, { status: 499 });
    }
    const msg =
      error instanceof Error ? error.message : "Local Piper synthesis failed.";
    return NextResponse.json(
      { error: msg, code: "PIPER_SYNTHESIS_ERROR" },
      { status: 500 }
    );
  }
}

import { NextResponse } from "next/server";
import {
  NarrationPausedError,
  designHindiNarratorPreviews,
  getStudioVoiceStatus,
  saveSelectedHindiNarrator,
  synthesizeSceneNarrationElevenLabs,
} from "@/lib/server/youtube-studio/voice/elevenlabs-studio";

export async function GET() {
  try {
    const status = await getStudioVoiceStatus();
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Failed to load Studio voice status.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "design_previews") {
      const result = await designHindiNarratorPreviews({
        text: typeof body?.text === "string" ? body.text : undefined,
        voiceDescription:
          typeof body?.voiceDescription === "string"
            ? body.voiceDescription
            : undefined,
      });
      return NextResponse.json(result, { status: 200 });
    }

    if (action === "select_voice") {
      const generatedVoiceId = String(body?.generatedVoiceId || "").trim();
      if (!generatedVoiceId) {
        return NextResponse.json(
          { error: "generatedVoiceId is required." },
          { status: 400 }
        );
      }
      const saved = await saveSelectedHindiNarrator({
        generatedVoiceId,
        voiceName:
          typeof body?.voiceName === "string" ? body.voiceName : undefined,
        voiceDescription:
          typeof body?.voiceDescription === "string"
            ? body.voiceDescription
            : undefined,
      });
      const status = await getStudioVoiceStatus();
      return NextResponse.json({ saved, status }, { status: 200 });
    }

    if (action === "test_pronunciation") {
      const text = String(
        body?.text ||
          "नमस्ते, आज हम जानेंगे कि AI सिस्टम्स 100 करोड़ डेटा पॉइंट्स को सेकंडों में कैसे समझते हैं।"
      );
      const audio = await synthesizeSceneNarrationElevenLabs({ text });
      return NextResponse.json(audio, { status: 200 });
    }

    return NextResponse.json(
      { error: "Unsupported voice action." },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof NarrationPausedError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 400 }
      );
    }
    const msg =
      err instanceof Error ? err.message : "Studio voice operation failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

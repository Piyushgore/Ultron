import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { callGeminiAudioTranscription } from "@/lib/server/ai/gemini-provider";
import { generateUltronChatReply } from "@/lib/server/gemini";
import { readMemoriesFromFile } from "@/lib/server/memory-file";
import { synthesizeLocalKokoroWav } from "@/lib/server/tts/local-kokoro";
import { synthesizeLocalPiperWav } from "@/lib/server/tts/local-piper";
import { getVoipConfig } from "@/lib/server/voip/tokens";

function verifyVoipAdminAuth(request: Request, expectedToken: string): boolean {
  const authHeader = request.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !expectedToken) return false;
  const incoming = Buffer.from(match[1].trim(), "utf8");
  const expected = Buffer.from(expectedToken.trim(), "utf8");
  if (incoming.length !== expected.length || incoming.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(incoming, expected);
}

export async function POST(request: Request) {
  const cfg = getVoipConfig();
  if (!cfg.turnConfigured || !verifyVoipAdminAuth(request, cfg.adminToken)) {
    return NextResponse.json({ error: "Unauthorized VoIP turn request." }, { status: 401 });
  }

  try {
    const body = (await request.json()) as {
      audioBase64?: string;
      mimeType?: string;
      history?: Array<{ role: "user" | "assistant"; content: string }>;
      ttsProviderPreference?: "auto" | "kokoro_local" | "piper_local";
      kokoroVoiceId?: string | null;
      piperCandidateId?: string | null;
    };

    const audioBase64 = (body.audioBase64 || "").trim();
    if (!audioBase64) {
      return NextResponse.json({ error: "audioBase64 is required." }, { status: 400 });
    }

    const transcript = await callGeminiAudioTranscription({
      audioBase64,
      mimeType: body.mimeType || "audio/wav",
      prompt:
        "Transcribe the user's spoken audio accurately in English, Hindi, or Hinglish. Return ONLY the spoken words, or an empty string if only silence/noise.",
    });

    if (!transcript.trim()) {
      return NextResponse.json(
        {
          transcript: "",
          reply: null,
          spokenReply: null,
          audioBase64: null,
          ttsProviderUsed: null,
        },
        { status: 200 }
      );
    }

    const memories = (await readMemoriesFromFile().catch(() => null)) ?? [];
    const history = Array.isArray(body.history) ? body.history.slice(-10) : [];

    const chatResult = await generateUltronChatReply({
      message: transcript,
      history,
      memories,
    });

    const spokenText = (chatResult.spokenReply || chatResult.reply || "").trim();
    let wavBase64: string | null = null;
    let ttsProviderUsed: string | null = null;

    if (spokenText) {
      const pref = body.ttsProviderPreference || "auto";
      if (pref === "auto" || pref === "kokoro_local") {
        try {
          const res = await synthesizeLocalKokoroWav(spokenText, {
            voice: body.kokoroVoiceId,
          });
          wavBase64 = res.audio.toString("base64");
          ttsProviderUsed = "kokoro_local";
        } catch {
          // Local Kokoro unavailable on cloud host; Linux VoIP host will synthesize locally
        }
      }
      if (!wavBase64 && (pref === "auto" || pref === "piper_local")) {
        try {
          const res = await synthesizeLocalPiperWav(spokenText, {
            candidateId: body.piperCandidateId,
          });
          wavBase64 = res.audio.toString("base64");
          ttsProviderUsed = "piper_local";
        } catch {
          // Local Piper unavailable on cloud host; Linux VoIP host will synthesize locally
        }
      }
    }

    return NextResponse.json(
      {
        transcript,
        reply: chatResult.reply,
        spokenReply: spokenText,
        audioBase64: wavBase64,
        audioMimeType: wavBase64 ? "audio/wav" : null,
        ttsProviderUsed,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "VoIP turn processing failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

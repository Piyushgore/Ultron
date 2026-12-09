import { NextResponse } from "next/server";
import { getElevenLabsConfig } from "@/lib/env";

const PREMADE_FALLBACK_VOICES = [
  "nPczCjzI2devNBz1zQrb",
  "onwK4e9ZLuTAKqWW03F9",
  "JBFqnCBsd6RMkjVDRZzb",
  "pNInz6obpgDQGcFmaJgB",
];

async function requestElevenLabsStream(
  apiKey: string,
  targetVoiceId: string,
  text: string
): Promise<Response> {
  return fetch(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
      targetVoiceId
    )}/stream?output_format=mp3_44100_128&optimize_streaming_latency=3`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: "eleven_flash_v2_5",
        voice_settings: {
          stability: 0.45,
          similarity_boost: 0.78,
          style: 0.25,
          use_speaker_boost: true,
        },
      }),
    }
  );
}

export async function GET() {
  try {
    const { apiKey, voiceId } = getElevenLabsConfig();
    if (!apiKey) {
      return NextResponse.json(
        {
          available: false,
          provider: "elevenlabs",
          reason: "ELEVENLABS_API_KEY is not configured.",
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const subRes = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
      headers: { "xi-api-key": apiKey },
      cache: "no-store",
    });

    if (!subRes.ok) {
      return NextResponse.json(
        {
          available: false,
          provider: "elevenlabs",
          reason:
            subRes.status === 401 || subRes.status === 403
              ? "ElevenLabs credentials lack API permissions or are invalid."
              : `ElevenLabs subscription check returned HTTP ${subRes.status}.`,
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const subData = (await subRes.json().catch(() => ({}))) as {
      tier?: string;
      character_count?: number;
      character_limit?: number;
    };
    const count = Number(subData.character_count ?? 0);
    const limit = Number(subData.character_limit ?? 0);
    if (limit > 0 && count >= limit) {
      return NextResponse.json(
        {
          available: false,
          provider: "elevenlabs",
          reason: "ElevenLabs free monthly character quota is exhausted.",
        },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (voiceId) {
      const voiceRes = await fetch(
        `https://api.elevenlabs.io/v1/voices/${encodeURIComponent(voiceId)}`,
        {
          headers: { "xi-api-key": apiKey },
          cache: "no-store",
        }
      );
      if (!voiceRes.ok) {
        return NextResponse.json(
          {
            available: false,
            provider: "elevenlabs",
            reason:
              "Configured ElevenLabs voice is unavailable on the current free entitlement.",
          },
          { status: 200, headers: { "Cache-Control": "no-store" } }
        );
      }
    }

    return NextResponse.json(
      {
        available: true,
        provider: "elevenlabs",
        voiceLabel: "ElevenLabs (Verified Free Quota)",
        tier: subData.tier || "free",
        remainingCharacters: limit > 0 ? Math.max(0, limit - count) : undefined,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      {
        available: false,
        provider: "elevenlabs",
        reason: "Unable to verify ElevenLabs entitlement.",
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: Request) {
  try {
    const { apiKey, voiceId } = getElevenLabsConfig();
    if (!apiKey) {
      return NextResponse.json(
        {
          error: "ELEVENLABS_API_KEY is not configured on the server.",
          code: "ELEVENLABS_UNCONFIGURED",
        },
        { status: 503 }
      );
    }

    const body = await request.json();
    const rawText = String(body?.text || "").trim();
    if (!rawText) {
      return NextResponse.json(
        { error: "Text is required for speech synthesis." },
        { status: 400 }
      );
    }

    const cleanText = rawText
      .replace(/```[\s\S]*?```/g, " Code block displayed on screen. ")
      .replace(/[*_`>#]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 1200);

    const candidateVoices = Array.from(
      new Set([...(voiceId ? [voiceId] : []), ...PREMADE_FALLBACK_VOICES])
    );

    let lastStatus = 502;
    let lastError = "ElevenLabs TTS failed";

    for (const candidateId of candidateVoices) {
      const upstream = await requestElevenLabsStream(apiKey, candidateId, cleanText);
      if (upstream.ok && upstream.body) {
        return new Response(upstream.body, {
          status: 200,
          headers: {
            "Content-Type": "audio/mpeg",
            "Cache-Control": "no-store",
            "X-Ultron-Voice": candidateId,
          },
        });
      }

      lastStatus = upstream.status || 502;
      lastError = await upstream.text().catch(() => "ElevenLabs TTS failed");
      const canFallbackVoice =
        upstream.status === 402 ||
        upstream.status === 404 ||
        lastError.includes("paid_plan_required") ||
        lastError.includes("library voices") ||
        lastError.includes("voice_not_found");

      if (!canFallbackVoice) {
        break;
      }
    }

    if (
      lastStatus === 402 ||
      lastError.includes("paid_plan_required") ||
      lastError.includes("library voices")
    ) {
      return NextResponse.json(
        {
          error:
            "ElevenLabs free tier cannot use Voice Library voices via API. Switch ELEVENLABS_VOICE_ID to a premade voice or upgrade ElevenLabs.",
          code: "ELEVENLABS_PAID_VOICE_REQUIRED",
        },
        { status: 402 }
      );
    }

    return NextResponse.json(
      { error: lastError, code: "ELEVENLABS_ERROR" },
      { status: lastStatus }
    );
  } catch (error) {
    const msg = error instanceof Error ? error.message : "TTS stream error";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

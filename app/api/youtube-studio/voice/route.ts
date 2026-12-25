import { NextResponse } from "next/server";
import {
  NarrationPausedError,
  designHindiNarratorPreviews,
  getStudioVoiceStatus,
  saveSelectedHindiNarrator,
  selectExistingElevenLabsVoice,
  synthesizeSceneNarrationElevenLabs,
} from "@/lib/server/youtube-studio/voice/elevenlabs-studio";
import { testElevenLabsVoice } from "@/lib/server/youtube-studio/voice/elevenlabs-eligibility";
import {
  REPRESENTATIVE_AUDITION_SCRIPTS,
  auditionStudioNarrationProvider,
  getStudioNarrationProviderStatuses,
  getStudioNarrationSettings,
  saveStudioNarrationSettings,
  type StudioNarrationProviderId,
} from "@/lib/server/youtube-studio/voice/studio-narration-settings";
import type { VoiceLanguage } from "@/lib/voice/provider-registry";

export async function GET() {
  try {
    const [status, narrationSettings, providerStatuses] = await Promise.all([
      getStudioVoiceStatus(),
      getStudioNarrationSettings(),
      getStudioNarrationProviderStatuses(),
    ]);
    return NextResponse.json(
      {
        ...status,
        narrationSettings,
        providerStatuses,
        representativeScripts: REPRESENTATIVE_AUDITION_SCRIPTS,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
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

    if (action === "test_voice") {
      const voiceId = String(body?.voiceId || "").trim();
      if (!voiceId) {
        return NextResponse.json(
          { error: "voiceId is required." },
          { status: 400 }
        );
      }
      const testResult = await testElevenLabsVoice({
        voiceId,
        sampleText:
          typeof body?.sampleText === "string" ? body.sampleText : undefined,
        modelId: typeof body?.modelId === "string" ? body.modelId : undefined,
      });
      const status = await getStudioVoiceStatus();
      return NextResponse.json({ testResult, status }, { status: 200 });
    }

    if (action === "select_existing_voice") {
      const voiceId = String(body?.voiceId || "").trim();
      if (!voiceId) {
        return NextResponse.json(
          { error: "voiceId is required." },
          { status: 400 }
        );
      }
      const saved = await selectExistingElevenLabsVoice({
        voiceId,
        voiceName:
          typeof body?.voiceName === "string" ? body.voiceName : undefined,
        requireVerified: true,
      });
      await saveStudioNarrationSettings({
        defaultProvider: "elevenlabs",
        voiceId: saved.voiceId,
      }).catch(() => undefined);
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

    if (action === "save_narration_settings") {
      const defaultProvider =
        body?.defaultProvider === "kokoro_cloud" ||
        body?.defaultProvider === "piper_cloud" ||
        body?.defaultProvider === "kokoro_local" ||
        body?.defaultProvider === "piper_local" ||
        body?.defaultProvider === "elevenlabs"
          ? (body.defaultProvider as StudioNarrationProviderId)
          : undefined;
      const preferredLanguage =
        body?.preferredLanguage === "hindi" ||
        body?.preferredLanguage === "english" ||
        body?.preferredLanguage === "hinglish"
          ? (body.preferredLanguage as VoiceLanguage)
          : undefined;
      const voiceId =
        typeof body?.voiceId === "string" ? body.voiceId.trim() : undefined;

      const narrationSettings = await saveStudioNarrationSettings({
        defaultProvider,
        preferredLanguage,
        voiceId,
      });
      const providerStatuses = await getStudioNarrationProviderStatuses();
      return NextResponse.json(
        { narrationSettings, providerStatuses },
        { status: 200 }
      );
    }

    if (action === "audition_provider") {
      const provider: StudioNarrationProviderId =
        body?.provider === "kokoro_cloud" ||
        body?.provider === "piper_cloud" ||
        body?.provider === "kokoro_local" ||
        body?.provider === "piper_local" ||
        body?.provider === "elevenlabs"
          ? body.provider
          : "elevenlabs";
      const language: VoiceLanguage =
        body?.language === "english" || body?.language === "hinglish"
          ? body.language
          : "hindi";
      const audition = await auditionStudioNarrationProvider({
        provider,
        voiceId:
          typeof body?.voiceId === "string" ? body.voiceId.trim() : undefined,
        language,
        text: typeof body?.text === "string" ? body.text : undefined,
      });
      return NextResponse.json(audition, { status: 200 });
    }

    return NextResponse.json(
      { error: "Unsupported voice action." },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof NarrationPausedError) {
      const status = await getStudioVoiceStatus().catch(() => null);
      return NextResponse.json(
        { error: err.message, code: err.code, status },
        { status: err.code === "ELEVENLABS_VOICE_DESIGN_PAID_REQUIRED" ? 403 : 400 }
      );
    }
    const msg =
      err instanceof Error ? err.message : "Studio voice operation failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

import { getElevenLabsConfig } from "@/lib/env";
import { checkElevenLabsEntitlement } from "@/lib/server/tts/elevenlabs";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";

const STUDIO_VOICE_VAULT_KEY = "yt_studio_narrator_voice_v1";
const STUDIO_VOICE_DESIGN_STATUS_KEY = "yt_studio_voice_design_status_v1";

export interface VoiceDesignStatus {
  available: boolean;
  code?: string;
  reason?: string;
  checkedAt?: string;
}

export const DEFAULT_HINDI_VOICE_DESCRIPTION =
  "An exceptionally expressive, mature Indian male Hindi narrator with a deep, rich baritone, subtle natural rasp, authoritative cinematic presence, excellent Hindi pronunciation, controlled intensity, measured pacing and dramatic pauses. Intelligent, confident and suspenseful. Natural human delivery, not robotic, not exaggerated, not a radio advertisement.";

export const DEFAULT_HINDI_AUDITION_SAMPLE =
  "रात के तीन बजे, जब पूरा शहर सो रहा था... एक छोटा सा सिस्टम, चुपचाप 100 करोड़ डेटा पॉइंट्स का विश्लेषण कर रहा था। लेकिन सवाल यह है — क्या यह इंसान से आगे निकल सकता है?";

export const DEFAULT_HINDI_VOICE_DESIGN_MODEL = "eleven_ttv_v4";

export const DEFAULT_HINDI_TTS_MODEL = "eleven_v4";

export interface StudioNarratorVoiceConfig {
  voiceId: string;
  voiceName: string;
  description: string;
  modelId: string;
  selectedAt: string;
  planTier: string;
  estimatedCharsUsed: number;
  attributionRequired: boolean;
}

export interface VoiceDesignPreview {
  generatedVoiceId: string;
  audioBase64: string;
  mediaType: string;
  durationSecs: number | null;
}

export interface StudioVoiceDeps {
  apiKey?: string | null;
  fetchFn?: typeof fetch;
  read?: () => Promise<StudioNarratorVoiceConfig | null>;
  write?: (cfg: StudioNarratorVoiceConfig | null) => Promise<void>;
  readDesignStatus?: () => Promise<VoiceDesignStatus | null>;
  writeDesignStatus?: (status: VoiceDesignStatus | null) => Promise<void>;
  now?: () => Date;
}

const defaultStore: Required<
  Pick<StudioVoiceDeps, "read" | "write" | "readDesignStatus" | "writeDesignStatus">
> = {
  read: () =>
    readEncryptedVaultKey<StudioNarratorVoiceConfig>(STUDIO_VOICE_VAULT_KEY),
  write: async (cfg) => {
    await writeEncryptedVaultKey(STUDIO_VOICE_VAULT_KEY, cfg);
  },
  readDesignStatus: () =>
    readEncryptedVaultKey<VoiceDesignStatus>(STUDIO_VOICE_DESIGN_STATUS_KEY),
  writeDesignStatus: async (status) => {
    await writeEncryptedVaultKey(STUDIO_VOICE_DESIGN_STATUS_KEY, status);
  },
};

export function classifyElevenLabsError(
  status: number,
  bodyText: string
): { code: string; message: string; isFeatureNotAvailable: boolean } {
  let detailStatus = "";
  let detailCode = "";
  let detailMsg = "";
  try {
    const parsed = JSON.parse(bodyText) as {
      detail?: { status?: string; code?: string; message?: string };
    };
    detailStatus = String(parsed?.detail?.status || "").toLowerCase();
    detailCode = String(parsed?.detail?.code || "").toLowerCase();
    detailMsg = String(parsed?.detail?.message || "");
  } catch {
    // plain text fallback
  }

  const lower = `${detailStatus} ${detailCode} ${detailMsg} ${bodyText}`.toLowerCase();

  if (
    status === 403 &&
    (detailStatus === "feature_not_available" ||
      detailCode === "feature_not_available" ||
      lower.includes("feature_not_available") ||
      lower.includes("paid plan"))
  ) {
    return {
      code: "ELEVENLABS_VOICE_DESIGN_PAID_REQUIRED",
      message:
        "Voice Design is unavailable on the ElevenLabs Free plan (403 feature_not_available). Select an existing accessible ElevenLabs voice ID instead.",
      isFeatureNotAvailable: true,
    };
  }

  if (
    detailStatus === "missing_permissions" ||
    lower.includes("missing_permissions") ||
    lower.includes("missing the permission")
  ) {
    return {
      code: "ELEVENLABS_MISSING_PERMISSIONS",
      message: `ElevenLabs API key lacks required permissions (${status}): ${detailMsg || bodyText.slice(0, 180)}`,
      isFeatureNotAvailable: false,
    };
  }

  if (
    status === 404 ||
    lower.includes("voice_not_found") ||
    lower.includes("paid_plan_required") ||
    lower.includes("library voices")
  ) {
    return {
      code: "ELEVENLABS_VOICE_INACCESSIBLE",
      message: `Selected ElevenLabs voice is inaccessible on this account (${status}): ${detailMsg || bodyText.slice(0, 180)}`,
      isFeatureNotAvailable: false,
    };
  }

  if (
    lower.includes("quota_exceeded") ||
    lower.includes("quota exceeded") ||
    lower.includes("insufficient_credits") ||
    lower.includes("character_limit") ||
    lower.includes("exceeds your quota")
  ) {
    return {
      code: "ELEVENLABS_QUOTA_EXCEEDED",
      message: `ElevenLabs credits/quota insufficient (${status}): ${detailMsg || bodyText.slice(0, 180)}`,
      isFeatureNotAvailable: false,
    };
  }

  if (status === 429 || lower.includes("rate_limit") || lower.includes("too_many_requests")) {
    return {
      code: "ELEVENLABS_RATE_LIMITED",
      message: `ElevenLabs rate limit reached (429): ${detailMsg || bodyText.slice(0, 180)}`,
      isFeatureNotAvailable: false,
    };
  }

  return {
    code: "ELEVENLABS_API_ERROR",
    message: `ElevenLabs request failed (${status}): ${detailMsg || bodyText.slice(0, 200)}`,
    isFeatureNotAvailable: false,
  };
}

export class NarrationPausedError extends Error {
  readonly code: string;
  constructor(message: string, code = "ELEVENLABS_UNAVAILABLE") {
    super(message);
    this.name = "NarrationPausedError";
    this.code = code;
  }
}

export async function getSelectedStudioVoice(
  deps: StudioVoiceDeps = {}
): Promise<StudioNarratorVoiceConfig | null> {
  return (deps.read ?? defaultStore.read)().catch(() => null);
}

export async function getStudioVoiceStatus(deps: StudioVoiceDeps = {}) {
  const apiKey = deps.apiKey ?? getElevenLabsConfig().apiKey;
  const fetchFn = deps.fetchFn ?? fetch;
  const selectedVoice = await getSelectedStudioVoice(deps);
  const storedDesignStatus = await (
    deps.readDesignStatus ?? defaultStore.readDesignStatus
  )().catch(() => null);
  const entitlement = await checkElevenLabsEntitlement(fetchFn, {
    apiKey,
    voiceId: selectedVoice?.voiceId || null,
  }).catch((err) => ({
    available: false,
    provider: "elevenlabs" as const,
    reason:
      err instanceof Error ? err.message : "Failed to verify ElevenLabs status.",
  }));

  return {
    entitlement,
    selectedVoice,
    voiceDesignStatus: storedDesignStatus ?? { available: true },
    defaultDescription: DEFAULT_HINDI_VOICE_DESCRIPTION,
    defaultSampleText: DEFAULT_HINDI_AUDITION_SAMPLE,
    modelId: selectedVoice?.modelId || DEFAULT_HINDI_TTS_MODEL,
    attributionRequired: true,
    licensingNotice:
      "ElevenLabs Free Plan: audio is restricted to non-commercial use and requires attribution (added automatically to YouTube metadata description, never inside the video).",
  };
}

export async function designHindiNarratorPreviews(params: {
  text?: string;
  voiceDescription?: string;
  deps?: StudioVoiceDeps;
}): Promise<{ previews: VoiceDesignPreview[]; sampleText: string }> {
  const deps = params.deps ?? {};
  const apiKey = deps.apiKey ?? getElevenLabsConfig().apiKey;
  if (!apiKey) {
    throw new NarrationPausedError(
      "ELEVENLABS_API_KEY is not configured on the server.",
      "ELEVENLABS_UNCONFIGURED"
    );
  }

  const existingDesignStatus = await (
    deps.readDesignStatus ?? defaultStore.readDesignStatus
  )().catch(() => null);
  if (
    existingDesignStatus &&
    existingDesignStatus.available === false &&
    existingDesignStatus.code === "ELEVENLABS_VOICE_DESIGN_PAID_REQUIRED"
  ) {
    throw new NarrationPausedError(
      existingDesignStatus.reason ||
        "Voice Design is unavailable on the ElevenLabs Free plan (403 feature_not_available). Select an existing accessible ElevenLabs voice ID instead.",
      "ELEVENLABS_VOICE_DESIGN_PAID_REQUIRED"
    );
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const sampleText = (params.text || DEFAULT_HINDI_AUDITION_SAMPLE).trim();
  const voiceDescription = (
    params.voiceDescription || DEFAULT_HINDI_VOICE_DESCRIPTION
  ).trim();

  const res = await fetchFn("https://api.elevenlabs.io/v1/text-to-voice/design", {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      voice_description: voiceDescription,
      text: sampleText,
      model_id: DEFAULT_HINDI_VOICE_DESIGN_MODEL,
    }),
  });

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    const classified = classifyElevenLabsError(res.status, bodyText);
    if (classified.isFeatureNotAvailable) {
      await (deps.writeDesignStatus ?? defaultStore.writeDesignStatus)({
        available: false,
        code: classified.code,
        reason: classified.message,
        checkedAt: (deps.now ?? (() => new Date()))().toISOString(),
      }).catch(() => {});
    }
    throw new NarrationPausedError(classified.message, classified.code);
  }

  const data = (await res.json()) as {
    previews?: Array<{
      generated_voice_id?: string;
      audio_base_64?: string;
      media_type?: string;
      duration_secs?: number;
    }>;
  };

  const previews: VoiceDesignPreview[] = (data.previews || [])
    .slice(0, 3)
    .filter((p) => p.generated_voice_id && p.audio_base_64)
    .map((p) => ({
      generatedVoiceId: String(p.generated_voice_id),
      audioBase64: String(p.audio_base_64),
      mediaType: String(p.media_type || "audio/mpeg"),
      durationSecs:
        typeof p.duration_secs === "number" ? p.duration_secs : null,
    }));

  if (previews.length === 0) {
    throw new NarrationPausedError(
      "ElevenLabs Voice Design returned zero playable preview candidates.",
      "ELEVENLABS_EMPTY_PREVIEWS"
    );
  }

  return { previews, sampleText };
}

export async function saveSelectedHindiNarrator(params: {
  generatedVoiceId: string;
  voiceName?: string;
  voiceDescription?: string;
  deps?: StudioVoiceDeps;
}): Promise<StudioNarratorVoiceConfig> {
  const deps = params.deps ?? {};
  const apiKey = deps.apiKey ?? getElevenLabsConfig().apiKey;
  if (!apiKey) {
    throw new NarrationPausedError(
      "ELEVENLABS_API_KEY is not configured on the server.",
      "ELEVENLABS_UNCONFIGURED"
    );
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const voiceName = (params.voiceName || "ULTRON Hindi Narrator").trim();
  const voiceDescription = (
    params.voiceDescription || DEFAULT_HINDI_VOICE_DESCRIPTION
  ).trim();

  const createRes = await fetchFn("https://api.elevenlabs.io/v1/text-to-voice", {
    method: "POST",
    headers: {
      "xi-api-key": apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      voice_name: voiceName,
      voice_description: voiceDescription,
      generated_voice_id: params.generatedVoiceId.trim(),
    }),
  });

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => "");
    throw new NarrationPausedError(
      `Failed to save designed voice (${createRes.status}): ${errText.slice(0, 220)}`,
      "ELEVENLABS_SAVE_VOICE_ERROR"
    );
  }

  const created = (await createRes.json()) as { voice_id?: string };
  const voiceId = String(created.voice_id || "").trim();
  if (!voiceId) {
    throw new NarrationPausedError(
      "ElevenLabs did not return a saved voice_id.",
      "ELEVENLABS_SAVE_VOICE_ERROR"
    );
  }

  // Verify the saved voice is actually usable via API on the current plan
  const entitlement = await checkElevenLabsEntitlement(fetchFn, {
    apiKey,
    voiceId,
  });
  if (!entitlement.available) {
    throw new NarrationPausedError(
      entitlement.reason || "Saved voice is not accessible on current plan.",
      "ELEVENLABS_VOICE_UNAVAILABLE"
    );
  }

  const existing = await getSelectedStudioVoice(deps);
  const saved: StudioNarratorVoiceConfig = {
    voiceId,
    voiceName,
    description: voiceDescription,
    modelId: DEFAULT_HINDI_TTS_MODEL,
    selectedAt: (deps.now ?? (() => new Date()))().toISOString(),
    planTier: "tier" in entitlement && entitlement.tier ? String(entitlement.tier) : "free",
    estimatedCharsUsed: existing?.estimatedCharsUsed ?? 0,
    attributionRequired: true,
  };

  await (deps.write ?? defaultStore.write)(saved);
  return saved;
}

export async function selectExistingElevenLabsVoice(params: {
  voiceId: string;
  voiceName?: string;
  deps?: StudioVoiceDeps;
}): Promise<StudioNarratorVoiceConfig> {
  const deps = params.deps ?? {};
  const apiKey = deps.apiKey ?? getElevenLabsConfig().apiKey;
  if (!apiKey) {
    throw new NarrationPausedError(
      "ELEVENLABS_API_KEY is not configured on the server.",
      "ELEVENLABS_UNCONFIGURED"
    );
  }

  const cleanVoiceId = params.voiceId.trim();
  if (!cleanVoiceId) {
    throw new NarrationPausedError(
      "An ElevenLabs voice ID is required.",
      "ELEVENLABS_VOICE_NOT_SELECTED"
    );
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const entitlement = await checkElevenLabsEntitlement(fetchFn, {
    apiKey,
    voiceId: cleanVoiceId,
  });
  if (!entitlement.available) {
    throw new NarrationPausedError(
      entitlement.reason ||
        `Voice '${cleanVoiceId}' is not accessible on the current ElevenLabs account.`,
      "ELEVENLABS_VOICE_INACCESSIBLE"
    );
  }

  const existing = await getSelectedStudioVoice(deps);
  const saved: StudioNarratorVoiceConfig = {
    voiceId: cleanVoiceId,
    voiceName:
      (params.voiceName || "").trim() || `ElevenLabs Voice (${cleanVoiceId})`,
    description: "Existing accessible ElevenLabs voice selected by operator.",
    modelId: existing?.modelId || DEFAULT_HINDI_TTS_MODEL,
    selectedAt: (deps.now ?? (() => new Date()))().toISOString(),
    planTier:
      "tier" in entitlement && entitlement.tier
        ? String(entitlement.tier)
        : "free",
    estimatedCharsUsed: existing?.estimatedCharsUsed ?? 0,
    attributionRequired: true,
  };

  await (deps.write ?? defaultStore.write)(saved);
  return saved;
}

export async function synthesizeSceneNarrationElevenLabs(params: {
  text: string;
  voiceIdOverride?: string;
  deps?: StudioVoiceDeps;
}): Promise<{
  audioBase64: string;
  contentType: string;
  characterCount: number;
  voiceId: string;
  modelId: string;
  providerUsed: "elevenlabs";
}> {
  const deps = params.deps ?? {};
  const apiKey = deps.apiKey ?? getElevenLabsConfig().apiKey;
  if (!apiKey) {
    throw new NarrationPausedError(
      "ELEVENLABS_API_KEY is not configured. Video narration paused (no Kokoro/Piper fallback).",
      "ELEVENLABS_UNCONFIGURED"
    );
  }

  const selected = await getSelectedStudioVoice(deps);
  const voiceId = (params.voiceIdOverride || selected?.voiceId || "").trim();
  if (!voiceId) {
    throw new NarrationPausedError(
      "No ElevenLabs narrator voice selected in Studio. Design and select a voice in /studio first.",
      "ELEVENLABS_VOICE_NOT_SELECTED"
    );
  }

  const cleanText = params.text.trim();
  if (!cleanText) {
    throw new NarrationPausedError(
      "Scene narration text is empty.",
      "EMPTY_NARRATION_TEXT"
    );
  }

  const modelId = selected?.modelId || DEFAULT_HINDI_TTS_MODEL;
  const fetchFn = deps.fetchFn ?? fetch;

  const res = await fetchFn(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text: cleanText,
        model_id: modelId,
        voice_settings: {
          stability: 0.48,
          similarity_boost: 0.78,
          style: 0.35,
          use_speaker_boost: true,
        },
      }),
    }
  );

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    const classified = classifyElevenLabsError(res.status, errText);
    throw new NarrationPausedError(
      `${classified.message} Job paused without substituting another narrator.`,
      classified.code
    );
  }

  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength === 0) {
    throw new NarrationPausedError(
      "ElevenLabs returned empty audio bytes.",
      "ELEVENLABS_EMPTY_AUDIO"
    );
  }

  if (selected) {
    await (deps.write ?? defaultStore.write)({
      ...selected,
      estimatedCharsUsed: selected.estimatedCharsUsed + cleanText.length,
    }).catch(() => {});
  }

  return {
    audioBase64: bytes.toString("base64"),
    contentType: res.headers.get("content-type") || "audio/mpeg",
    characterCount: cleanText.length,
    voiceId,
    modelId,
    providerUsed: "elevenlabs",
  };
}

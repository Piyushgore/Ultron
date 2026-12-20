import { getElevenLabsConfig } from "@/lib/env";
import { checkElevenLabsEntitlement } from "@/lib/server/tts/elevenlabs";
import {
  getLocalKokoroStatus,
  synthesizeLocalKokoroWav,
} from "@/lib/server/tts/local-kokoro";
import {
  getLocalPiperStatus,
  synthesizeLocalPiperWav,
} from "@/lib/server/tts/local-piper";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import {
  ELEVENLABS_FREE_LICENSING_NOTICE,
  VOICE_PROVIDER_REGISTRY,
  isLanguageCompatibleWithProvider,
  type VoiceLanguage,
} from "@/lib/voice/provider-registry";
import {
  NarrationPausedError,
  getSelectedStudioVoice,
  synthesizeSceneNarrationElevenLabs,
} from "./elevenlabs-studio";

export type StudioNarrationProviderId =
  | "elevenlabs"
  | "kokoro_cloud"
  | "piper_cloud"
  | "kokoro_local"
  | "piper_local";

export interface StudioNarrationSettings {
  defaultProvider: StudioNarrationProviderId;
  voiceByProvider: {
    elevenlabs: string;
    kokoro_cloud: string;
    piper_cloud: string;
    kokoro_local: string;
    piper_local: string;
  };
  preferredLanguage: VoiceLanguage;
  updatedAt: string;
}

export interface StudioProviderStatus {
  provider: StudioNarrationProviderId | "browser_native" | "kokoro_web";
  label: string;
  availableOnAppHost: boolean;
  availableOnCloudWorker: boolean;
  supportedLanguages: readonly VoiceLanguage[];
  licensingNotice: string;
  commercialAllowed: boolean;
  reason?: string;
  voices: ReadonlyArray<{ id: string; label: string; description: string }>;
}

const STUDIO_NARRATION_SETTINGS_KEY = "yt_studio_narration_settings_v1";

export const DEFAULT_STUDIO_NARRATION_SETTINGS: StudioNarrationSettings = {
  defaultProvider: "elevenlabs",
  voiceByProvider: {
    elevenlabs: VOICE_PROVIDER_REGISTRY.elevenlabs.defaultVoiceId,
    kokoro_cloud: VOICE_PROVIDER_REGISTRY.kokoro_cloud.defaultVoiceId,
    piper_cloud: VOICE_PROVIDER_REGISTRY.piper_cloud.defaultVoiceId,
    kokoro_local: VOICE_PROVIDER_REGISTRY.kokoro_local.defaultVoiceId,
    piper_local: VOICE_PROVIDER_REGISTRY.piper_local.defaultVoiceId,
  },
  preferredLanguage: "hindi",
  updatedAt: new Date(0).toISOString(),
};

export const REPRESENTATIVE_AUDITION_SCRIPTS: Record<VoiceLanguage, string> = {
  hindi:
    "रात के तीन बजे जब पूरा शहर सो रहा था, एक शांत एआई सिस्टम 100 करोड़ डेटा पॉइंट्स का विश्लेषण कर रहा था।",
  hinglish:
    "Raat ke teen baje jab pura shehar so raha tha, ek quiet AI system 100 crore data points analyze kar raha tha.",
  english:
    "At three in the morning, while the city slept, a quiet analytical system processed one billion signals without a single alert.",
};

export interface StudioNarrationSettingsDeps {
  read?: () => Promise<StudioNarrationSettings | null>;
  write?: (cfg: StudioNarrationSettings) => Promise<void>;
  now?: () => Date;
  checkElevenLabs?: () => Promise<{
    available: boolean;
    reason?: string;
    tier?: string;
    remainingCharacters?: number;
  }>;
  checkKokoro?: () => ReturnType<typeof getLocalKokoroStatus>;
  checkPiper?: () => ReturnType<typeof getLocalPiperStatus>;
  synthElevenLabs?: typeof synthesizeSceneNarrationElevenLabs;
  synthKokoro?: typeof synthesizeLocalKokoroWav;
  synthPiper?: typeof synthesizeLocalPiperWav;
}

const defaultStore = {
  read: () =>
    readEncryptedVaultKey<StudioNarrationSettings>(
      STUDIO_NARRATION_SETTINGS_KEY
    ),
  write: async (cfg: StudioNarrationSettings) => {
    await writeEncryptedVaultKey(STUDIO_NARRATION_SETTINGS_KEY, cfg);
  },
};

export async function getStudioNarrationSettings(
  deps: StudioNarrationSettingsDeps = {}
): Promise<StudioNarrationSettings> {
  const stored = await (deps.read ?? defaultStore.read)().catch(() => null);
  const designed = await getSelectedStudioVoice().catch(() => null);
  if (!stored) {
    return {
      ...DEFAULT_STUDIO_NARRATION_SETTINGS,
      voiceByProvider: {
        ...DEFAULT_STUDIO_NARRATION_SETTINGS.voiceByProvider,
        ...(designed?.voiceId ? { elevenlabs: designed.voiceId } : {}),
      },
    };
  }
  return {
    defaultProvider: stored.defaultProvider || "elevenlabs",
    voiceByProvider: {
      ...DEFAULT_STUDIO_NARRATION_SETTINGS.voiceByProvider,
      ...(stored.voiceByProvider || {}),
    },
    preferredLanguage: stored.preferredLanguage || "hindi",
    updatedAt: stored.updatedAt || new Date().toISOString(),
  };
}

export async function saveStudioNarrationSettings(
  patch: Partial<{
    defaultProvider: StudioNarrationProviderId;
    voiceId: string;
    preferredLanguage: VoiceLanguage;
  }>,
  deps: StudioNarrationSettingsDeps = {}
): Promise<StudioNarrationSettings> {
  const current = await getStudioNarrationSettings(deps);
  const nextProvider = patch.defaultProvider || current.defaultProvider;
  const nextVoices = { ...current.voiceByProvider };
  if (patch.voiceId && patch.voiceId.trim()) {
    nextVoices[nextProvider] = patch.voiceId.trim();
  }
  const next: StudioNarrationSettings = {
    defaultProvider: nextProvider,
    voiceByProvider: nextVoices,
    preferredLanguage: patch.preferredLanguage || current.preferredLanguage,
    updatedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };
  await (deps.write ?? defaultStore.write)(next);
  return next;
}

export async function getStudioNarrationProviderStatuses(
  deps: StudioNarrationSettingsDeps = {}
): Promise<StudioProviderStatus[]> {
  const selected = await getSelectedStudioVoice().catch(() => null);
  const eleven = await (
    deps.checkElevenLabs ??
    (() =>
      checkElevenLabsEntitlement(fetch, {
        apiKey: getElevenLabsConfig().apiKey,
        voiceId: selected?.voiceId || null,
      }))
  )().catch((err) => ({
    available: false,
    reason: err instanceof Error ? err.message : "ElevenLabs check failed.",
  }));

  const kokoro = await (deps.checkKokoro ?? getLocalKokoroStatus)().catch(
    (err) => ({
      available: false,
      reason: err instanceof Error ? err.message : "Kokoro check failed.",
      voices: VOICE_PROVIDER_REGISTRY.kokoro_local.voices,
    })
  );

  const piper = await (deps.checkPiper ?? getLocalPiperStatus)().catch(
    (err) => ({
      available: false,
      reason: err instanceof Error ? err.message : "Piper check failed.",
      candidates: [],
    })
  );

  return [
    {
      provider: "elevenlabs",
      label: VOICE_PROVIDER_REGISTRY.elevenlabs.label,
      availableOnAppHost: Boolean(eleven.available),
      availableOnCloudWorker: Boolean(eleven.available),
      supportedLanguages: VOICE_PROVIDER_REGISTRY.elevenlabs.supportedLanguages,
      licensingNotice: ELEVENLABS_FREE_LICENSING_NOTICE,
      commercialAllowed: false,
      reason: eleven.reason,
      voices: [
        ...(selected?.voiceId
          ? [
              {
                id: selected.voiceId,
                label: `${selected.voiceName} (Designed)`,
                description: "Saved Voice Design narrator.",
              },
            ]
          : []),
        ...VOICE_PROVIDER_REGISTRY.elevenlabs.voices,
      ],
    },
    {
      provider: "kokoro_cloud",
      label: VOICE_PROVIDER_REGISTRY.kokoro_cloud.label,
      availableOnAppHost: Boolean(kokoro.available),
      availableOnCloudWorker: true,
      supportedLanguages: VOICE_PROVIDER_REGISTRY.kokoro_cloud.supportedLanguages,
      licensingNotice: VOICE_PROVIDER_REGISTRY.kokoro_cloud.licensingNotice,
      commercialAllowed: true,
      reason:
        "Runs CPU inference on GitHub Actions worker with cached SHA-256 verified ONNX INT8 models (English & Hindi).",
      voices: VOICE_PROVIDER_REGISTRY.kokoro_cloud.voices,
    },
    {
      provider: "piper_cloud",
      label: VOICE_PROVIDER_REGISTRY.piper_cloud.label,
      availableOnAppHost: Boolean(piper.available),
      availableOnCloudWorker: true,
      supportedLanguages: VOICE_PROVIDER_REGISTRY.piper_cloud.supportedLanguages,
      licensingNotice: VOICE_PROVIDER_REGISTRY.piper_cloud.licensingNotice,
      commercialAllowed: true,
      reason:
        "Runs CPU inference on GitHub Actions worker with cached en_GB-northern_english_male-medium (English only).",
      voices: VOICE_PROVIDER_REGISTRY.piper_cloud.voices,
    },
    {
      provider: "kokoro_local",
      label: VOICE_PROVIDER_REGISTRY.kokoro_local.label,
      availableOnAppHost: Boolean(kokoro.available),
      availableOnCloudWorker: false,
      supportedLanguages: VOICE_PROVIDER_REGISTRY.kokoro_local.supportedLanguages,
      licensingNotice: VOICE_PROVIDER_REGISTRY.kokoro_local.licensingNotice,
      commercialAllowed: true,
      reason: kokoro.available
        ? "Available on local Linux host only (not installed on GitHub-hosted cloud workers)."
        : kokoro.reason || "Kokoro ONNX local runtime not installed on this host.",
      voices: VOICE_PROVIDER_REGISTRY.kokoro_local.voices,
    },
    {
      provider: "piper_local",
      label: VOICE_PROVIDER_REGISTRY.piper_local.label,
      availableOnAppHost: Boolean(piper.available),
      availableOnCloudWorker: false,
      supportedLanguages: VOICE_PROVIDER_REGISTRY.piper_local.supportedLanguages,
      licensingNotice: VOICE_PROVIDER_REGISTRY.piper_local.licensingNotice,
      commercialAllowed: true,
      reason: piper.available
        ? "Available on local Linux host only (not installed on GitHub-hosted cloud workers)."
        : piper.reason || "Piper TTS local runtime not installed on this host.",
      voices: VOICE_PROVIDER_REGISTRY.piper_local.voices,
    },
    {
      provider: "browser_native",
      label: VOICE_PROVIDER_REGISTRY.browser_native.label,
      availableOnAppHost: false,
      availableOnCloudWorker: false,
      supportedLanguages: VOICE_PROVIDER_REGISTRY.browser_native.supportedLanguages,
      licensingNotice: VOICE_PROVIDER_REGISTRY.browser_native.licensingNotice,
      commercialAllowed: true,
      reason: "Browser-only runtime; cannot synthesize cloud video narration.",
      voices: [],
    },
  ];
}

export async function auditionStudioNarrationProvider(params: {
  provider: StudioNarrationProviderId;
  voiceId?: string;
  language?: VoiceLanguage;
  text?: string;
  deps?: StudioNarrationSettingsDeps;
}): Promise<{
  provider: StudioNarrationProviderId;
  audioBase64: string;
  mediaType: string;
  voiceId: string;
  scriptText: string;
}> {
  const deps = params.deps ?? {};
  const language: VoiceLanguage = params.language || "hindi";
  if (!isLanguageCompatibleWithProvider(params.provider, language)) {
    throw new NarrationPausedError(
      `Provider '${params.provider}' does not support '${language}' narration. Select ElevenLabs for Hindi/Hinglish or switch language to English.`,
      "LANGUAGE_INCOMPATIBLE"
    );
  }

  const scriptText = (
    params.text?.trim() || REPRESENTATIVE_AUDITION_SCRIPTS[language]
  ).slice(0, 1200);

  if (params.provider === "elevenlabs") {
    const res = await (deps.synthElevenLabs ?? synthesizeSceneNarrationElevenLabs)({
      text: scriptText,
      voiceIdOverride: params.voiceId,
    });
    return {
      provider: "elevenlabs",
      audioBase64: res.audioBase64,
      mediaType: res.contentType,
      voiceId: res.voiceId,
      scriptText,
    };
  }

  if (params.provider === "kokoro_local" || params.provider === "kokoro_cloud") {
    const st = await (deps.checkKokoro ?? getLocalKokoroStatus)();
    if (!st.available) {
      throw new NarrationPausedError(
        st.reason ||
          (params.provider === "kokoro_cloud"
            ? "Kokoro Cloud executes on GitHub Actions workers; local host preview is unavailable in Vercel."
            : "Kokoro ONNX local runtime is unavailable on this host."),
        "KOKORO_UNAVAILABLE"
      );
    }
    const wav = await (deps.synthKokoro ?? synthesizeLocalKokoroWav)(scriptText, {
      voice: params.voiceId || st.voiceId,
    });
    return {
      provider: params.provider,
      audioBase64: wav.audio.toString("base64"),
      mediaType: "audio/wav",
      voiceId: wav.voiceId,
      scriptText,
    };
  }

  const piperStatus = await (deps.checkPiper ?? getLocalPiperStatus)();
  if (!piperStatus.available) {
    throw new NarrationPausedError(
      piperStatus.reason ||
        (params.provider === "piper_cloud"
          ? "Piper Cloud executes on GitHub Actions workers; local host preview is unavailable in Vercel."
          : "Piper TTS local runtime is unavailable on this host."),
      "PIPER_UNAVAILABLE"
    );
  }
  const wav = await (deps.synthPiper ?? synthesizeLocalPiperWav)(scriptText, {
    candidateId: params.voiceId || piperStatus.voiceId,
  });
  return {
    provider: params.provider,
    audioBase64: wav.audio.toString("base64"),
    mediaType: "audio/wav",
    voiceId: wav.voiceId,
    scriptText,
  };
}

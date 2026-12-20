export type VoiceProviderId =
  | "elevenlabs"
  | "kokoro_cloud"
  | "piper_cloud"
  | "kokoro_local"
  | "kokoro_web"
  | "piper_local"
  | "browser_native";

export type VoiceLanguage = "hindi" | "english" | "hinglish";

export interface VoiceCatalogEntry {
  id: string;
  label: string;
  language: VoiceLanguage | "multilingual";
  description: string;
}

export interface VoiceProviderDescriptor {
  id: VoiceProviderId;
  label: string;
  runtimeScope: "cloud_and_local" | "local_host_only" | "browser_only";
  supportsCloudWorker: boolean;
  supportedLanguages: readonly VoiceLanguage[];
  commercialAllowed: boolean;
  licensingNotice: string;
  defaultVoiceId: string;
  voices: readonly VoiceCatalogEntry[];
}

export const ELEVENLABS_FREE_LICENSING_NOTICE =
  "ElevenLabs Free Plan: generated audio is restricted to non-commercial use and requires attribution under ElevenLabs terms. Unmonetized videos are not automatically commercial-exempt.";

export const VOICE_PROVIDER_REGISTRY: Record<
  VoiceProviderId,
  VoiceProviderDescriptor
> = {
  elevenlabs: {
    id: "elevenlabs",
    label: "ElevenLabs",
    runtimeScope: "cloud_and_local",
    supportsCloudWorker: true,
    supportedLanguages: ["hindi", "english", "hinglish"],
    commercialAllowed: false,
    licensingNotice: ELEVENLABS_FREE_LICENSING_NOTICE,
    defaultVoiceId: "nPczCjzI2devNBz1zQrb",
    voices: [
      {
        id: "nPczCjzI2devNBz1zQrb",
        label: "Brian (Deep Narrative)",
        language: "multilingual",
        description: "Deep, composed narrative baritone.",
      },
      {
        id: "onwK4e9ZLuTAKqWW03F9",
        label: "Daniel (Authoritative)",
        language: "multilingual",
        description: "Crisp, authoritative presenter voice.",
      },
      {
        id: "JBFqnCBsd6RMkjVDRZzb",
        label: "George (Warm Baritone)",
        language: "multilingual",
        description: "Warm British documentary voice.",
      },
      {
        id: "pNInz6obpgDQGcFmaJgB",
        label: "Adam (Dominant)",
        language: "multilingual",
        description: "Strong, clear cinematic narration.",
      },
    ],
  },
  kokoro_cloud: {
    id: "kokoro_cloud",
    label: "Kokoro Cloud (GitHub Worker ONNX INT8)",
    runtimeScope: "cloud_and_local",
    supportsCloudWorker: true,
    supportedLanguages: ["english", "hindi"],
    commercialAllowed: true,
    licensingNotice:
      "Kokoro ONNX v1.0 INT8 (Apache-2.0): ₹0/month CPU inference on GitHub Actions cloud worker with cached SHA-256 verified models.",
    defaultVoiceId: "hm_omega",
    voices: [
      {
        id: "hm_omega",
        label: "Kokoro Hindi Male (hm_omega)",
        language: "hindi",
        description: "Hindi male voice via Kokoro ONNX INT8 (espeak-ng).",
      },
      {
        id: "hm_psi",
        label: "Kokoro Hindi Male (hm_psi)",
        language: "hindi",
        description: "Alternate Hindi male voice via Kokoro ONNX INT8.",
      },
      {
        id: "am_michael",
        label: "ULTRON Cinematic Male (am_michael)",
        language: "english",
        description: "Resonant, composed English male baritone.",
      },
      {
        id: "bm_george",
        label: "ULTRON British Male (bm_george)",
        language: "english",
        description: "Warm British male baritone.",
      },
      {
        id: "bm_lewis",
        label: "ULTRON British Male (bm_lewis)",
        language: "english",
        description: "Crisp British male delivery.",
      },
    ],
  },
  piper_cloud: {
    id: "piper_cloud",
    label: "Piper Cloud (GitHub Worker CPU)",
    runtimeScope: "cloud_and_local",
    supportsCloudWorker: true,
    supportedLanguages: ["english"],
    commercialAllowed: true,
    licensingNotice:
      "Piper TTS (MIT): ₹0/month CPU inference on GitHub Actions cloud worker (en_GB-northern_english_male-medium — English only).",
    defaultVoiceId: "en_GB-northern_english_male-medium",
    voices: [
      {
        id: "en_GB-northern_english_male-medium",
        label: "Northern English Male (Medium, en_GB)",
        language: "english",
        description: "Verified English-only Piper male model.",
      },
    ],
  },
  kokoro_local: {
    id: "kokoro_local",
    label: "Kokoro ONNX (Local Neural)",
    runtimeScope: "local_host_only",
    supportsCloudWorker: false,
    supportedLanguages: ["english"],
    commercialAllowed: true,
    licensingNotice:
      "Kokoro ONNX (Apache-2.0): ₹0/month local neural synthesis on the Linux host.",
    defaultVoiceId: "am_michael",
    voices: [
      {
        id: "am_michael",
        label: "ULTRON Cinematic Male (am_michael)",
        language: "english",
        description: "Resonant, composed, deliberate pacing.",
      },
      {
        id: "bm_george",
        label: "ULTRON British Male (bm_george)",
        language: "english",
        description: "Warm British male baritone.",
      },
      {
        id: "bm_lewis",
        label: "ULTRON British Male (bm_lewis)",
        language: "english",
        description: "Crisp, measured British male delivery.",
      },
      {
        id: "bm_daniel",
        label: "ULTRON British Male (bm_daniel)",
        language: "english",
        description: "Composed British male voice.",
      },
      {
        id: "am_adam",
        label: "ULTRON Authoritative Male (am_adam)",
        language: "english",
        description: "Lower-register analytical male voice.",
      },
    ],
  },
  kokoro_web: {
    id: "kokoro_web",
    label: "Kokoro ONNX (Browser WASM)",
    runtimeScope: "browser_only",
    supportsCloudWorker: false,
    supportedLanguages: ["english"],
    commercialAllowed: true,
    licensingNotice:
      "Kokoro ONNX WebAssembly (Apache-2.0): ₹0/month in-browser neural synthesis.",
    defaultVoiceId: "am_michael",
    voices: [
      {
        id: "am_michael",
        label: "ULTRON Cinematic Male (am_michael)",
        language: "english",
        description: "In-browser ONNX WASM primary voice.",
      },
      {
        id: "bm_george",
        label: "ULTRON British Male (bm_george)",
        language: "english",
        description: "In-browser British male baritone.",
      },
      {
        id: "bm_lewis",
        label: "ULTRON British Male (bm_lewis)",
        language: "english",
        description: "In-browser articulate British male.",
      },
    ],
  },
  piper_local: {
    id: "piper_local",
    label: "Piper TTS (Local Neural)",
    runtimeScope: "local_host_only",
    supportsCloudWorker: false,
    supportedLanguages: ["english"],
    commercialAllowed: true,
    licensingNotice:
      "Piper TTS (MIT / Open Voice Models): ₹0/month local synthesis on the Linux host.",
    defaultVoiceId: "en_GB-northern_english_male-medium",
    voices: [
      {
        id: "en_GB-northern_english_male-medium",
        label: "Northern English Male (Medium)",
        language: "english",
        description: "Measured British male delivery.",
      },
      {
        id: "en_GB-aru-medium",
        label: "British Aru (Medium)",
        language: "english",
        description: "Clean British English articulation.",
      },
      {
        id: "en_GB-vctk-medium",
        label: "British VCTK (Medium)",
        language: "english",
        description: "Balanced British English speaker.",
      },
    ],
  },
  browser_native: {
    id: "browser_native",
    label: "Browser Speech Synthesis",
    runtimeScope: "browser_only",
    supportsCloudWorker: false,
    supportedLanguages: ["english", "hindi", "hinglish"],
    commercialAllowed: true,
    licensingNotice:
      "Browser-native Web Speech API: ₹0/month; voice quality depends on OS/browser voices.",
    defaultVoiceId: "",
    voices: [],
  },
};

export function getProviderDescriptor(
  id: VoiceProviderId
): VoiceProviderDescriptor {
  return VOICE_PROVIDER_REGISTRY[id];
}

export function isLanguageCompatibleWithProvider(
  providerId: VoiceProviderId,
  language: VoiceLanguage
): boolean {
  return VOICE_PROVIDER_REGISTRY[providerId].supportedLanguages.includes(
    language
  );
}

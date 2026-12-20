import {
  APPROVED_KOKORO_WEB_VOICES,
  isKokoroWebSupported,
} from "./kokoro-web";
import { VOICE_PROVIDER_REGISTRY } from "@/lib/voice/provider-registry";

export type TtsProviderId =
  | "kokoro_local"
  | "kokoro_web"
  | "piper_local"
  | "elevenlabs"
  | "browser_native"
  | "browser_fallback";
export type TtsProviderPreference = "auto" | TtsProviderId;

export interface KokoroVoiceChoice {
  id: string;
  label: string;
  accent: string;
  description: string;
}

export interface PiperCandidateOption {
  id: string;
  label: string;
  accent: string;
  description: string;
  license: string;
  available: boolean;
}

export interface TtsProviderStatus {
  provider: TtsProviderId;
  available: boolean;
  label: string;
  voiceLabel: string;
  reason?: string;
  candidates?: PiperCandidateOption[];
  kokoroVoices?: KokoroVoiceChoice[];
}

export const ULTRON_AUDITION_SCRIPTS = {
  primary:
    "Good evening, Sir. All systems are standing by. I've completed the requested analysis. There are three matters requiring your attention. Shall I proceed?",
  warning:
    "Sir, the requested operation cannot proceed. The required system is currently unavailable.",
  introduction:
    "I am ULTRON. Your systems are under my supervision. Tell me what requires your attention, Sir.",
} as const;

export function splitSpeechChunks(text: string, maxChunkLength = 260): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) return [];
  if (normalized.length <= maxChunkLength) return [normalized];

  const sentences = normalized.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [normalized];
  const chunks: string[] = [];
  let current = "";

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;

    if (!current) {
      if (sentence.length <= maxChunkLength) {
        current = sentence;
      } else {
        chunks.push(...splitLongSentence(sentence, maxChunkLength));
      }
      continue;
    }

    if (current.length + 1 + sentence.length <= maxChunkLength) {
      current = `${current} ${sentence}`;
    } else {
      chunks.push(current);
      if (sentence.length <= maxChunkLength) {
        current = sentence;
      } else {
        chunks.push(...splitLongSentence(sentence, maxChunkLength));
        current = "";
      }
    }
  }

  if (current) {
    chunks.push(current);
  }

  return chunks;
}

function splitLongSentence(sentence: string, maxChunkLength: number): string[] {
  const words = sentence.split(/\s+/);
  const parts: string[] = [];
  let buffer = "";

  for (const word of words) {
    if (!buffer) {
      buffer = word;
    } else if (buffer.length + 1 + word.length <= maxChunkLength) {
      buffer = `${buffer} ${word}`;
    } else {
      parts.push(buffer);
      buffer = word;
    }
  }
  if (buffer) {
    parts.push(buffer);
  }
  return parts;
}

export function isBrowserSpeechSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.speechSynthesis !== "undefined" &&
    typeof SpeechSynthesisUtterance !== "undefined"
  );
}

export async function probeTtsProviders(
  fetchFn: typeof fetch = fetch,
  kokoroWebSupported: boolean = isKokoroWebSupported(),
  browserSpeechSupported: boolean = isBrowserSpeechSupported()
): Promise<TtsProviderStatus[]> {
  const [kokoroRes, piperRes, elevenRes] = await Promise.all([
    fetchFn("/api/tts/kokoro", { method: "GET", cache: "no-store" })
      .then(async (r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetchFn("/api/tts/local", { method: "GET", cache: "no-store" })
      .then(async (r) => (r.ok ? r.json() : null))
      .catch(() => null),
    fetchFn("/api/tts", { method: "GET", cache: "no-store" })
      .then(async (r) => (r.ok ? r.json() : null))
      .catch(() => null),
  ]);

  const kokoroStatus: TtsProviderStatus = {
    provider: "kokoro_local",
    available: Boolean(kokoroRes?.available),
    label: "Kokoro ONNX (Local Neural)",
    voiceLabel:
      typeof kokoroRes?.voiceLabel === "string"
        ? kokoroRes.voiceLabel
        : "ULTRON Cinematic Male (am_michael)",
    reason:
      typeof kokoroRes?.reason === "string"
        ? kokoroRes.reason
        : kokoroRes?.available
          ? undefined
          : "Local Kokoro ONNX is not available on this host.",
    kokoroVoices: Array.isArray(kokoroRes?.voices) ? kokoroRes.voices : [],
  };

  const elevenStatus: TtsProviderStatus = {
    provider: "elevenlabs",
    available: Boolean(elevenRes?.available),
    label: "ElevenLabs (Free Quota)",
    voiceLabel:
      typeof elevenRes?.voiceLabel === "string"
        ? elevenRes.voiceLabel
        : "ElevenLabs",
    reason:
      typeof elevenRes?.reason === "string"
        ? elevenRes.reason
        : "ElevenLabs entitlement not verified.",
  };

  const piperStatus: TtsProviderStatus = {
    provider: "piper_local",
    available: Boolean(piperRes?.available),
    label: "Local Neural (Piper)",
    voiceLabel:
      typeof piperRes?.voiceLabel === "string"
        ? piperRes.voiceLabel
        : "ULTRON Neural British Male (en_GB-northern_english_male-medium)",
    reason:
      typeof piperRes?.reason === "string"
        ? piperRes.reason
        : piperRes?.available
          ? undefined
          : "Local Piper TTS is not available on this host.",
    candidates: Array.isArray(piperRes?.candidates) ? piperRes.candidates : [],
  };

  const kokoroWebStatus: TtsProviderStatus = {
    provider: "kokoro_web",
    available: kokoroWebSupported,
    label: "Kokoro Cloud/Browser (WebAssembly)",
    voiceLabel: "ULTRON Cinematic Male (am_michael — Browser ONNX)",
    reason: kokoroWebSupported
      ? undefined
      : "WebAssembly audio synthesis is unavailable in this environment.",
    kokoroVoices: [...APPROVED_KOKORO_WEB_VOICES],
  };

  const browserStatus: TtsProviderStatus = {
    provider: "browser_native",
    available: browserSpeechSupported,
    label: VOICE_PROVIDER_REGISTRY.browser_native.label,
    voiceLabel: browserSpeechSupported
      ? "Browser SpeechSynthesis"
      : "Unavailable",
    reason: browserSpeechSupported
      ? undefined
      : "Browser SpeechSynthesis is not supported in this environment.",
  };

  return [
    kokoroStatus,
    kokoroWebStatus,
    piperStatus,
    elevenStatus,
    browserStatus,
  ];
}

export function selectActiveTtsProvider(
  statuses: TtsProviderStatus[],
  preference: TtsProviderPreference = "auto"
): TtsProviderStatus | null {
  const normalizedPref =
    preference === "browser_fallback" ? "browser_native" : preference;
  if (normalizedPref !== "auto") {
    const preferred = statuses.find(
      (item) => item.provider === normalizedPref && item.available
    );
    return preferred ?? null;
  }

  const priority: TtsProviderId[] = [
    "kokoro_local",
    "kokoro_web",
    "piper_local",
    "elevenlabs",
    "browser_native",
  ];
  for (const id of priority) {
    const match = statuses.find((item) => item.provider === id && item.available);
    if (match) return match;
  }

  return null;
}

export class TtsSynthesisError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "TtsSynthesisError";
    this.status = status;
    this.code = code;
  }
}

export async function synthesizeRemoteAudioBlob(
  provider: "kokoro_local" | "piper_local" | "elevenlabs",
  text: string,
  rate: number,
  signal: AbortSignal,
  fetchFn: typeof fetch = fetch,
  options?: {
    kokoroVoice?: string | null;
    candidateId?: string | null;
    elevenlabsVoiceId?: string | null;
    mastering?: boolean;
  }
): Promise<Blob> {
  const endpoint =
    provider === "kokoro_local"
      ? "/api/tts/kokoro"
      : provider === "elevenlabs"
        ? "/api/tts"
        : "/api/tts/local";
  const payload =
    provider === "kokoro_local"
      ? {
          text,
          rate,
          voice: options?.kokoroVoice || "am_michael",
        }
      : provider === "piper_local"
        ? {
            text,
            rate,
            candidateId: options?.candidateId || undefined,
            mastering: options?.mastering ?? true,
          }
        : {
            text,
            rate,
            voiceId: options?.elevenlabsVoiceId || undefined,
          };
  const res = await fetchFn(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });

  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      code?: string;
    };
    throw new TtsSynthesisError(
      data.error || `TTS provider ${provider} failed (${res.status})`,
      res.status,
      data.code
    );
  }

  return res.blob();
}

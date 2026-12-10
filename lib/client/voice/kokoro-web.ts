export const KOKORO_WEB_MODEL_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const DEFAULT_KOKORO_WEB_VOICE = "am_michael";
export const DEFAULT_KOKORO_WEB_SPEED = 0.88;

export const APPROVED_KOKORO_WEB_VOICES = [
  {
    id: "am_michael",
    label: "ULTRON Cinematic Male (am_michael)",
    accent: "Deep Mature Male (Default)",
    description: "Primary ULTRON Kokoro voice via in-browser ONNX WASM.",
  },
  {
    id: "bm_george",
    label: "ULTRON British Male (bm_george)",
    accent: "Refined British Male",
    description: "Warm British male baritone via in-browser ONNX WASM.",
  },
  {
    id: "bm_lewis",
    label: "ULTRON British Male (bm_lewis)",
    accent: "Articulate British Male",
    description: "Crisp British male delivery via in-browser ONNX WASM.",
  },
  {
    id: "bm_daniel",
    label: "ULTRON British Male (bm_daniel)",
    accent: "Calm British Male",
    description: "Composed British male voice via in-browser ONNX WASM.",
  },
  {
    id: "am_adam",
    label: "ULTRON Authoritative Male (am_adam)",
    accent: "Deep Male",
    description: "Lower-register analytical male voice via in-browser ONNX WASM.",
  },
] as const;

export type ApprovedKokoroWebVoiceId =
  (typeof APPROVED_KOKORO_WEB_VOICES)[number]["id"];

export interface KokoroWebInstance {
  generate: (
    text: string,
    options?: { voice?: string; speed?: number }
  ) => Promise<{ toBlob: () => Blob }>;
}

export function isKokoroWebSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof WebAssembly !== "undefined" &&
    typeof Audio !== "undefined"
  );
}

export function resolveKokoroWebVoice(
  requested?: string | null
): ApprovedKokoroWebVoiceId {
  if (requested) {
    const match = APPROVED_KOKORO_WEB_VOICES.find((v) => v.id === requested);
    if (match) return match.id;
  }
  return DEFAULT_KOKORO_WEB_VOICE;
}

export function clampKokoroWebSpeed(rate?: number): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) {
    return DEFAULT_KOKORO_WEB_SPEED;
  }
  const scaled = DEFAULT_KOKORO_WEB_SPEED * Math.min(1.4, Math.max(0.65, rate));
  return Number(Math.min(1.25, Math.max(0.65, scaled)).toFixed(3));
}

let cachedInstancePromise: Promise<KokoroWebInstance> | null = null;
let webQueue: Promise<unknown> = Promise.resolve();

async function defaultLoadKokoroWeb(): Promise<KokoroWebInstance> {
  if (!isKokoroWebSupported()) {
    throw new Error("In-browser Kokoro WebAssembly is not supported here.");
  }
  if (!cachedInstancePromise) {
    cachedInstancePromise = (async () => {
      const { KokoroTTS } = await import("kokoro-js");
      const tts = await KokoroTTS.from_pretrained(KOKORO_WEB_MODEL_ID, {
        dtype: "q8",
        device: "wasm",
      });
      return tts as unknown as KokoroWebInstance;
    })().catch((err) => {
      cachedInstancePromise = null;
      throw err;
    });
  }
  return cachedInstancePromise;
}

export async function synthesizeKokoroWebBlob(
  text: string,
  options?: {
    voice?: string | null;
    rate?: number;
    signal?: AbortSignal;
    loadInstance?: () => Promise<KokoroWebInstance>;
  }
): Promise<Blob> {
  const cleanText = text.replace(/\s+/g, " ").trim().slice(0, 1200);
  if (!cleanText) {
    throw new Error("Text is required for Kokoro Web synthesis.");
  }

  const run = async (): Promise<Blob> => {
    if (options?.signal?.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    const loader = options?.loadInstance ?? defaultLoadKokoroWeb;
    const tts = await loader();

    if (options?.signal?.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    const voice = resolveKokoroWebVoice(options?.voice);
    const speed = clampKokoroWebSpeed(options?.rate);
    const audio = await tts.generate(cleanText, { voice, speed });
    return audio.toBlob();
  };

  const next = webQueue.then(run, run);
  webQueue = next.catch(() => {});
  return next;
}

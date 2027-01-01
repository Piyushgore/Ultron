import { attachAudioElementMeter, type ActiveAudioMeter } from "./audio-meter";
import {
  isKokoroWebSupported,
  synthesizeKokoroWebBlob,
} from "./kokoro-web";
import { isLikelySelfEcho, prepareSpokenText } from "./speech-text";
import {
  probeTtsProviders,
  selectActiveTtsProvider,
  splitSpeechChunks,
  synthesizeRemoteAudioBlob,
  type TtsProviderStatus,
  ULTRON_AUDITION_SCRIPTS,
} from "./tts-providers";
import type {
  AudioPlayerLike,
  SpeechRecognitionErrorEventLike,
  SpeechRecognitionEventLike,
  SpeechRecognitionLike,
  SpeechSynthesisVoiceLike,
  VoiceCapabilities,
  VoiceEngineSnapshot,
  VoiceEngineState,
  VoiceEnvironment,
  VoiceMode,
  VoiceOption,
  VoiceSettings,
} from "./types";

const MAX_CONSECUTIVE_RESTARTS = 2;
const RESTART_WINDOW_MS = 10_000;
const DUPLICATE_SUBMIT_WINDOW_MS = 1_500;

export function getBrowserVoiceEnvironment(): VoiceEnvironment {
  if (typeof window === "undefined") {
    return {};
  }
  const win = window as unknown as Record<string, unknown>;
  return {
    SpeechRecognition: win.SpeechRecognition as VoiceEnvironment["SpeechRecognition"],
    webkitSpeechRecognition: win.webkitSpeechRecognition as VoiceEnvironment["webkitSpeechRecognition"],
    speechSynthesis:
      typeof window.speechSynthesis !== "undefined"
        ? (window.speechSynthesis as unknown as VoiceEnvironment["speechSynthesis"])
        : undefined,
    SpeechSynthesisUtterance:
      win.SpeechSynthesisUtterance as VoiceEnvironment["SpeechSynthesisUtterance"],
    mediaDevices:
      typeof navigator !== "undefined" && navigator.mediaDevices
        ? (navigator.mediaDevices as unknown as VoiceEnvironment["mediaDevices"])
        : undefined,
    fetchFn: typeof fetch !== "undefined" ? fetch.bind(window) : undefined,
    createAudio:
      typeof Audio !== "undefined"
        ? (src: string) => new Audio(src) as unknown as AudioPlayerLike
        : undefined,
    createObjectURL:
      typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
        ? (blob: Blob) => URL.createObjectURL(blob)
        : undefined,
    revokeObjectURL:
      typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function"
        ? (url: string) => URL.revokeObjectURL(url)
        : undefined,
  };
}

export function detectVoiceCapabilities(
  env: VoiceEnvironment = getBrowserVoiceEnvironment()
): VoiceCapabilities {
  const recognitionSupported = Boolean(
    env.SpeechRecognition || env.webkitSpeechRecognition
  );
  const synthesisSupported = Boolean(
    env.speechSynthesis && env.SpeechSynthesisUtterance
  );
  const getUserMediaSupported = Boolean(
    env.mediaDevices && typeof env.mediaDevices.getUserMedia === "function"
  );
  return {
    recognitionSupported,
    synthesisSupported,
    getUserMediaSupported,
    speechMayUseVendorCloud: recognitionSupported,
  };
}

const FEMALE_VOICE_NAME_PATTERN =
  /\b(female|woman|girl|samantha|karen|zira|aria|jenny|cori|alba|libby|sonia|maisie|hazel|susan|kate|serena|martha|victoria|alice|fiona|moira|tessa|veena|sara|emma|amy|joanna|kendra|kimberly|salli|ivy|olivia|chloe|ava|mia|sophia|emily|nanami|haruka)\b/i;

export function isLikelyFemaleVoice(voice: SpeechSynthesisVoiceLike): boolean {
  return FEMALE_VOICE_NAME_PATTERN.test(`${voice.name} ${voice.voiceURI}`);
}

export function selectPreferredEnglishVoice(
  voices: SpeechSynthesisVoiceLike[],
  preferredURI: string | null
): SpeechSynthesisVoiceLike | null {
  if (!voices || voices.length === 0) {
    return null;
  }
  const maleEligible = voices.filter((v) => !isLikelyFemaleVoice(v));
  if (maleEligible.length === 0) {
    return null;
  }
  if (preferredURI) {
    const exact = maleEligible.find((v) => v.voiceURI === preferredURI);
    if (exact) return exact;
  }
  const britishMale = maleEligible.find(
    (v) =>
      /^en[-_]gb\b/i.test(v.lang) &&
      /\b(daniel|george|arthur|oliver|thomas|alfie|ryan|brian|male|natural|google)\b/i.test(
        v.name
      )
  );
  if (britishMale) return britishMale;

  const naturalMaleEnglish = maleEligible.find(
    (v) =>
      /^en[-_]/i.test(v.lang) &&
      /\b(daniel|george|arthur|oliver|thomas|alfie|ryan|brian|rishi|guy|male|natural|google)\b/i.test(
        v.name
      )
  );
  if (naturalMaleEnglish) return naturalMaleEnglish;

  const anyBritish = maleEligible.find((v) => /^en[-_]gb\b/i.test(v.lang));
  if (anyBritish) return anyBritish;

  const anyEnglish = maleEligible.find((v) => /^en(?:[-_]|$)/i.test(v.lang));
  return anyEnglish || maleEligible[0] || null;
}

export class UltronVoiceEngine {
  private readonly env: VoiceEnvironment;
  private readonly onSubmitTranscript: (text: string) => Promise<void> | void;
  private readonly nowFn: () => number;

  private listeners = new Set<(snap: VoiceEngineSnapshot) => void>();
  private recognition: SpeechRecognitionLike | null = null;
  private recognitionSessionId = 0;
  private speakingSessionId = 0;
  private currentSpokenText = "";
  private activeAudio: AudioPlayerLike | null = null;
  private activeAudioUrl: string | null = null;
  private audioAbortController: AbortController | null = null;
  private disposed = false;

  private restartTimestamps: number[] = [];
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private lastSubmittedText = "";
  private lastSubmittedAt = 0;

  private snapshot: VoiceEngineSnapshot;
  private voicesChangedHandler: (() => void) | null = null;

  constructor(params: {
    env?: VoiceEnvironment;
    onSubmitTranscript: (text: string) => Promise<void> | void;
    initialSettings?: Partial<VoiceSettings>;
    nowFn?: () => number;
  }) {
    this.env = params.env ?? getBrowserVoiceEnvironment();
    this.onSubmitTranscript = params.onSubmitTranscript;
    this.nowFn = params.nowFn || (() => Date.now());

    const capabilities = detectVoiceCapabilities(this.env);
    const initialProviders: TtsProviderStatus[] = [
      {
        provider: "kokoro_local",
        available: false,
        label: "Kokoro ONNX (Local Neural)",
        voiceLabel: "ULTRON Cinematic Male (am_michael)",
        reason: "Checking local Kokoro ONNX...",
      },
      {
        provider: "piper_local",
        available: false,
        label: "Local Neural (Piper)",
        voiceLabel:
          "ULTRON Neural British Male (en_GB-northern_english_male-medium)",
        reason: "Checking local Piper neural voice...",
      },
      {
        provider: "browser_native",
        available: capabilities.synthesisSupported,
        label: "Browser Speech Synthesis",
        voiceLabel: capabilities.synthesisSupported
          ? "Browser SpeechSynthesis"
          : "Unavailable",
        reason: capabilities.synthesisSupported
          ? undefined
          : "Browser SpeechSynthesis is unavailable.",
      },
    ];
    const initialActive = selectActiveTtsProvider(
      initialProviders,
      params.initialSettings?.ttsProviderPreference ?? "auto"
    );
    this.snapshot = {
      state:
        capabilities.recognitionSupported || capabilities.synthesisSupported
          ? "IDLE"
          : "UNSUPPORTED",
      mode: "push_to_talk",
      continuousActive: false,
      micPermission: "unknown",
      interimTranscript: "",
      draftTranscript: "",
      error: null,
      capabilities,
      voices: [],
      ttsProviders: initialProviders,
      kokoroVoices: [],
      piperCandidates: [],
      activeTtsProvider: initialActive?.provider ?? null,
      activeTtsVoiceLabel:
        initialActive?.voiceLabel ?? "No TTS Provider Available",
      ttsAvailabilityReason: null,
      settings: {
        voiceURI: params.initialSettings?.voiceURI ?? null,
        rate: Math.min(1.4, Math.max(0.6, params.initialSettings?.rate ?? 0.95)),
        volume: Math.min(1, Math.max(0, params.initialSettings?.volume ?? 1)),
        speechEnabled: params.initialSettings?.speechEnabled ?? true,
        interruptOnSpeech: params.initialSettings?.interruptOnSpeech ?? true,
        lang: params.initialSettings?.lang ?? "en-IN",
        ttsProviderPreference:
          params.initialSettings?.ttsProviderPreference ?? "auto",
        kokoroVoiceId: params.initialSettings?.kokoroVoiceId ?? "am_michael",
        piperCandidateId: params.initialSettings?.piperCandidateId ?? null,
        audioMastering: params.initialSettings?.audioMastering ?? true,
      },
    };

    this.refreshVoices();
    if (this.env.speechSynthesis?.addEventListener) {
      this.voicesChangedHandler = () => this.refreshVoices();
      this.env.speechSynthesis.addEventListener(
        "voiceschanged",
        this.voicesChangedHandler
      );
    }
  }

  getSnapshot(): VoiceEngineSnapshot {
    return this.snapshot;
  }

  subscribe(listener: (snap: VoiceEngineSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(patch: Partial<VoiceEngineSnapshot>): void {
    if (this.disposed) return;
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }

  refreshVoices(): VoiceOption[] {
    const raw = this.env.speechSynthesis?.getVoices?.() || [];
    const options: VoiceOption[] = raw.map((v) => ({
      voiceURI: v.voiceURI,
      name: v.name,
      lang: v.lang,
      default: Boolean(v.default),
    }));
    if (!this.disposed) {
      this.emit({ voices: options });
    }
    return options;
  }

  async refreshTtsProviders(): Promise<TtsProviderStatus[]> {
    const kokoroWebOk =
      this.env.kokoroWebSupported ?? isKokoroWebSupported();
    const browserSpeechOk = Boolean(
      this.env.speechSynthesis && this.env.SpeechSynthesisUtterance
    );
    const statuses = this.env.fetchFn
      ? await probeTtsProviders(this.env.fetchFn, kokoroWebOk, browserSpeechOk)
      : [
          {
            provider: "kokoro_local" as const,
            available: false,
            label: "Kokoro ONNX (Local Neural)",
            voiceLabel: "ULTRON Cinematic Male (am_michael)",
            reason: "Local TTS API unavailable.",
          },
          {
            provider: "piper_local" as const,
            available: false,
            label: "Local Neural (Piper)",
            voiceLabel:
              "ULTRON Neural British Male (en_GB-northern_english_male-medium)",
            reason: "Local TTS API unavailable.",
          },
          {
            provider: "browser_native" as const,
            available: browserSpeechOk,
            label: "Browser Speech Synthesis",
            voiceLabel: browserSpeechOk ? "Browser SpeechSynthesis" : "Unavailable",
            reason: browserSpeechOk
              ? undefined
              : "Browser SpeechSynthesis is unavailable.",
          },
        ];

    if (this.disposed) return statuses;

    const active = selectActiveTtsProvider(
      statuses,
      this.snapshot.settings.ttsProviderPreference
    );
    const kokoroStatus = statuses.find((s) => s.provider === "kokoro_local");
    const kokoroWebStatus = statuses.find((s) => s.provider === "kokoro_web");
    const piperStatus = statuses.find((s) => s.provider === "piper_local");
    const reason =
      !active
        ? kokoroStatus?.reason || piperStatus?.reason || null
        : active.provider === "piper_local"
          ? kokoroStatus?.reason || null
          : null;

    const nextCapabilities: VoiceCapabilities = {
      ...this.snapshot.capabilities,
      synthesisSupported: Boolean(active),
    };

    const kokoroVoices =
      kokoroStatus?.kokoroVoices && kokoroStatus.kokoroVoices.length > 0
        ? kokoroStatus.kokoroVoices
        : (kokoroWebStatus?.kokoroVoices ?? []);
    const selectedKokoro = kokoroVoices.find(
      (v) => v.id === this.snapshot.settings.kokoroVoiceId
    );
    const piperCandidates = piperStatus?.candidates ?? [];
    const selectedCandidate = piperCandidates.find(
      (c) => c.id === this.snapshot.settings.piperCandidateId && c.available
    );
    const activeVoiceLabel =
      (active?.provider === "kokoro_local" || active?.provider === "kokoro_web") &&
      selectedKokoro
        ? selectedKokoro.label
        : active?.provider === "piper_local" && selectedCandidate
          ? selectedCandidate.label
          : (active?.voiceLabel ?? "No TTS Provider Available");

    this.emit({
      ttsProviders: statuses,
      kokoroVoices,
      piperCandidates,
      activeTtsProvider: active?.provider ?? null,
      activeTtsVoiceLabel: activeVoiceLabel,
      ttsAvailabilityReason: reason,
      capabilities: nextCapabilities,
      state:
        this.snapshot.state === "UNSUPPORTED" &&
        (nextCapabilities.recognitionSupported ||
          nextCapabilities.synthesisSupported)
          ? "IDLE"
          : this.snapshot.state,
    });
    return statuses;
  }

  updateSettings(patch: Partial<VoiceSettings>): void {
    const prev = this.snapshot.settings;
    const next: VoiceSettings = {
      ...prev,
      ...patch,
      rate:
        patch.rate !== undefined
          ? Math.min(1.4, Math.max(0.6, patch.rate))
          : prev.rate,
      volume:
        patch.volume !== undefined
          ? Math.min(1, Math.max(0, patch.volume))
          : prev.volume,
    };
    const unchanged =
      next.voiceURI === prev.voiceURI &&
      next.rate === prev.rate &&
      next.volume === prev.volume &&
      next.speechEnabled === prev.speechEnabled &&
      next.interruptOnSpeech === prev.interruptOnSpeech &&
      next.lang === prev.lang &&
      next.ttsProviderPreference === prev.ttsProviderPreference &&
      next.kokoroVoiceId === prev.kokoroVoiceId &&
      next.piperCandidateId === prev.piperCandidateId &&
      next.audioMastering === prev.audioMastering;
    if (unchanged) {
      return;
    }
    if (!next.speechEnabled && this.snapshot.state === "SPEAKING") {
      this.stopSpeaking();
    }
    const active = selectActiveTtsProvider(
      this.snapshot.ttsProviders,
      next.ttsProviderPreference
    );
    const selectedKokoro = this.snapshot.kokoroVoices.find(
      (v) => v.id === next.kokoroVoiceId
    );
    const selectedCandidate = this.snapshot.piperCandidates.find(
      (c) => c.id === next.piperCandidateId && c.available
    );
    const activeVoiceLabel =
      (active?.provider === "kokoro_local" || active?.provider === "kokoro_web") &&
      selectedKokoro
        ? selectedKokoro.label
        : active?.provider === "piper_local" && selectedCandidate
          ? selectedCandidate.label
          : (active?.voiceLabel ?? "No TTS Provider Available");
    this.emit({
      settings: next,
      activeTtsProvider: active?.provider ?? null,
      activeTtsVoiceLabel: activeVoiceLabel,
    });
  }

  private clearRestartTimer(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private teardownRecognition(): void {
    this.recognitionSessionId += 1;
    this.clearRestartTimer();
    const rec = this.recognition;
    this.recognition = null;
    if (rec) {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.abort();
      } catch {
        // ignore abort errors on closed recognition
      }
    }
  }

  private async ensureMicPermission(): Promise<boolean> {
    if (!this.snapshot.capabilities.recognitionSupported) {
      this.emit({
        state: "UNSUPPORTED",
        error: "Speech recognition is not supported in this browser. Text chat remains available.",
      });
      return false;
    }

    if (this.snapshot.micPermission === "granted") {
      return true;
    }

    if (!this.env.mediaDevices?.getUserMedia) {
      this.emit({ micPermission: "granted" });
      return true;
    }

    this.emit({ state: "REQUESTING_PERMISSION", error: null });
    try {
      const stream = await this.env.mediaDevices.getUserMedia({ audio: true });
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      if (this.disposed) return false;
      this.emit({ micPermission: "granted" });
      return true;
    } catch {
      if (this.disposed) return false;
      this.emit({
        state: "ERROR",
        micPermission: "denied",
        continuousActive: false,
        error: "Microphone permission was denied. Allow microphone access or use text input.",
      });
      return false;
    }
  }

  private startRecognitionSession(options: {
    mode: VoiceMode;
    isBargeIn?: boolean;
  }): boolean {
    const Ctor =
      this.env.SpeechRecognition || this.env.webkitSpeechRecognition || null;
    if (!Ctor) {
      this.emit({
        state: "UNSUPPORTED",
        continuousActive: false,
        error: "Speech recognition is not supported in this browser.",
      });
      return false;
    }

    this.teardownRecognition();
    const sid = this.recognitionSessionId;
    const rec = new Ctor();
    this.recognition = rec;
    rec.continuous = options.mode === "continuous";
    rec.interimResults = true;
    rec.lang = this.snapshot.settings.lang;

    const processedFinalIndices = new Set<number>();

    rec.onresult = (event: SpeechRecognitionEventLike) => {
      if (this.disposed || sid !== this.recognitionSessionId) return;

      let interim = "";
      let newFinal = "";

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        if (!res || res.length === 0) continue;
        const transcript = (res[0]?.transcript || "").trim();
        if (!transcript) continue;

        if (res.isFinal) {
          if (processedFinalIndices.has(i)) continue;
          processedFinalIndices.add(i);
          newFinal += `${newFinal ? " " : ""}${transcript}`;
        } else {
          interim += `${interim ? " " : ""}${transcript}`;
        }
      }

      if (options.isBargeIn && this.snapshot.state === "SPEAKING") {
        const candidate = newFinal || interim;
        if (!candidate || isLikelySelfEcho(candidate, this.currentSpokenText)) {
          return;
        }
        // Genuine user speech detected while ULTRON was speaking: interrupt playback
        this.interruptSpeaking();
        if (newFinal) {
          this.handleFinalUtterance(newFinal, sid);
        } else {
          this.emit({
            state: "LISTENING",
            interimTranscript: interim,
          });
        }
        return;
      }

      if (interim) {
        this.emit({ interimTranscript: interim });
      }

      if (newFinal) {
        this.handleFinalUtterance(newFinal, sid);
      }
    };

    rec.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (this.disposed || sid !== this.recognitionSessionId) return;
      const errCode = (event.error || "unknown").toLowerCase();

      if (errCode === "aborted") {
        return;
      }
      if (errCode === "not-allowed" || errCode === "service-not-allowed") {
        this.teardownRecognition();
        this.emit({
          state: "ERROR",
          micPermission: "denied",
          continuousActive: false,
          interimTranscript: "",
          error: "Microphone access was blocked by the browser.",
        });
        return;
      }
      if (errCode === "no-speech" && this.snapshot.continuousActive) {
        return;
      }
      if (errCode === "network") {
        if (this.snapshot.continuousActive) {
          this.attemptBoundedContinuousRestart("Temporary speech network error.");
        } else {
          this.teardownRecognition();
          this.emit({
            state: "ERROR",
            interimTranscript: "",
            error:
              "Browser speech service encountered a network error. Please try again or type your message.",
          });
        }
        return;
      }

      this.teardownRecognition();
      this.emit({
        state: "ERROR",
        continuousActive: false,
        interimTranscript: "",
        error: `Speech recognition error (${errCode}).`,
      });
    };

    rec.onend = () => {
      if (this.disposed || sid !== this.recognitionSessionId) return;
      this.recognition = null;

      if (
        this.snapshot.continuousActive &&
        this.snapshot.state === "LISTENING"
      ) {
        this.attemptBoundedContinuousRestart("Speech recognition ended unexpectedly.");
        return;
      }

      if (this.snapshot.state === "LISTENING" && !this.snapshot.continuousActive) {
        this.emit({
          state: "IDLE",
          interimTranscript: "",
        });
      }
    };

    try {
      rec.start();
      if (!options.isBargeIn) {
        this.emit({
          state: "LISTENING",
          mode: options.mode,
          error: null,
          interimTranscript: "",
        });
      }
      return true;
    } catch {
      this.teardownRecognition();
      this.emit({
        state: "ERROR",
        continuousActive: false,
        error: "Unable to start browser speech recognition.",
      });
      return false;
    }
  }

  private attemptBoundedContinuousRestart(reason: string): void {
    const now = this.nowFn();
    this.restartTimestamps = this.restartTimestamps.filter(
      (ts) => now - ts < RESTART_WINDOW_MS
    );
    if (this.restartTimestamps.length >= MAX_CONSECUTIVE_RESTARTS) {
      this.teardownRecognition();
      this.emit({
        state: "ERROR",
        continuousActive: false,
        interimTranscript: "",
        error: `${reason} Continuous session paused to prevent restart loops.`,
      });
      return;
    }

    this.restartTimestamps.push(now);
    this.clearRestartTimer();
    this.restartTimer = setTimeout(() => {
      if (this.disposed || !this.snapshot.continuousActive) return;
      if (
        this.snapshot.state === "PROCESSING" ||
        this.snapshot.state === "SPEAKING"
      ) {
        return;
      }
      this.startRecognitionSession({ mode: "continuous" });
    }, 250);
  }

  private handleFinalUtterance(transcript: string, sid: number): void {
    if (this.disposed || sid !== this.recognitionSessionId) return;
    const clean = transcript.trim();
    if (!clean) return;

    const now = this.nowFn();
    if (
      clean === this.lastSubmittedText &&
      now - this.lastSubmittedAt < DUPLICATE_SUBMIT_WINDOW_MS
    ) {
      return;
    }

    if (this.snapshot.mode === "push_to_talk" && !this.snapshot.continuousActive) {
      const merged = this.snapshot.draftTranscript
        ? `${this.snapshot.draftTranscript} ${clean}`.trim()
        : clean;
      this.emit({
        draftTranscript: merged,
        interimTranscript: "",
      });
      return;
    }

    // Continuous mode: submit once and transition to PROCESSING
    this.lastSubmittedText = clean;
    this.lastSubmittedAt = now;
    this.teardownRecognition();
    this.emit({
      state: "PROCESSING",
      interimTranscript: "",
      draftTranscript: "",
    });
    void Promise.resolve(this.onSubmitTranscript(clean)).catch(() => undefined);
  }

  async startPushToTalk(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.snapshot.state === "SPEAKING") {
      this.interruptSpeaking();
    }
    this.emit({
      continuousActive: false,
      mode: "push_to_talk",
      draftTranscript: "",
      interimTranscript: "",
      error: null,
    });
    const permitted = await this.ensureMicPermission();
    if (!permitted || this.disposed) return false;
    return this.startRecognitionSession({ mode: "push_to_talk" });
  }

  stopPushToTalk(): void {
    const rec = this.recognition;
    this.teardownRecognition();
    if (rec) {
      try {
        rec.stop();
      } catch {
        // ignore
      }
    }
    if (!this.disposed) {
      this.emit({
        state: "IDLE",
        interimTranscript: "",
      });
    }
  }

  cancelPushToTalk(): void {
    this.teardownRecognition();
    if (!this.disposed) {
      this.emit({
        state: "IDLE",
        interimTranscript: "",
        draftTranscript: "",
        error: null,
      });
    }
  }

  setDraftTranscript(text: string): void {
    this.emit({ draftTranscript: text });
  }

  async submitPushToTalk(editedText?: string): Promise<boolean> {
    const raw = (editedText ?? this.snapshot.draftTranscript).trim();
    this.teardownRecognition();
    if (!raw) {
      this.emit({ state: "IDLE", interimTranscript: "", draftTranscript: "" });
      return false;
    }
    const now = this.nowFn();
    if (
      raw === this.lastSubmittedText &&
      now - this.lastSubmittedAt < DUPLICATE_SUBMIT_WINDOW_MS
    ) {
      return false;
    }
    this.lastSubmittedText = raw;
    this.lastSubmittedAt = now;
    this.emit({
      state: "PROCESSING",
      interimTranscript: "",
      draftTranscript: "",
      error: null,
    });
    try {
      await this.onSubmitTranscript(raw);
      return true;
    } catch {
      return false;
    }
  }

  async startContinuousSession(): Promise<boolean> {
    if (this.disposed) return false;
    if (!this.snapshot.capabilities.recognitionSupported) {
      this.emit({
        state: "UNSUPPORTED",
        continuousActive: false,
        error:
          "Continuous conversation requires browser SpeechRecognition support. Text chat remains available.",
      });
      return false;
    }
    if (this.snapshot.state === "SPEAKING") {
      this.stopSpeaking();
    }
    this.restartTimestamps = [];
    this.emit({
      mode: "continuous",
      continuousActive: true,
      draftTranscript: "",
      interimTranscript: "",
      error: null,
    });
    const permitted = await this.ensureMicPermission();
    if (!permitted || this.disposed) {
      this.emit({ continuousActive: false });
      return false;
    }
    return this.startRecognitionSession({ mode: "continuous" });
  }

  endConversation(): void {
    this.teardownRecognition();
    this.stopSpeakingInternal();
    this.restartTimestamps = [];
    if (!this.disposed) {
      this.emit({
        state: this.snapshot.capabilities.recognitionSupported ||
          this.snapshot.capabilities.synthesisSupported
          ? "IDLE"
          : "UNSUPPORTED",
        mode: "push_to_talk",
        continuousActive: false,
        interimTranscript: "",
        draftTranscript: "",
        error: null,
      });
    }
  }

  notifyChatFailed(errorMessage?: string): void {
    if (this.disposed) return;
    if (this.snapshot.settings.speechEnabled && this.snapshot.capabilities.synthesisSupported) {
      this.speakResponse(
        errorMessage
          ? `Sir, I encountered an issue: ${errorMessage}`
          : "Sir, I encountered an error processing that request."
      );
      return;
    }
    if (this.snapshot.continuousActive) {
      this.startRecognitionSession({ mode: "continuous" });
    } else {
      this.emit({ state: "IDLE" });
    }
  }

  auditionVoice(
    scriptType: "primary" | "warning" | "introduction" = "primary",
    candidateId?: string | null
  ): void {
    const script = ULTRON_AUDITION_SCRIPTS[scriptType];
    this.speakResponse(script, {
      forceSpeak: true,
      candidateId,
    });
  }

  speakResponse(
    rawText: string,
    options?: { forceSpeak?: boolean; candidateId?: string | null }
  ): void {
    if (this.disposed) return;
    const spokenText = prepareSpokenText(rawText);
    const active = selectActiveTtsProvider(
      this.snapshot.ttsProviders,
      this.snapshot.settings.ttsProviderPreference
    );
    const canSpeak =
      Boolean(active) || this.snapshot.capabilities.synthesisSupported;

    if (
      !spokenText ||
      (!options?.forceSpeak && !this.snapshot.settings.speechEnabled) ||
      !canSpeak
    ) {
      if (this.snapshot.continuousActive) {
        this.startRecognitionSession({ mode: "continuous" });
      } else if (this.snapshot.state === "PROCESSING") {
        this.emit({ state: "IDLE" });
      }
      return;
    }

    if (
      options?.candidateId &&
      this.snapshot.piperCandidates.some((c) => c.id === options.candidateId && c.available) &&
      this.env.fetchFn &&
      this.env.createAudio
    ) {
      void this.speakWithAudioProvider(
        "piper_local",
        spokenText,
        options.candidateId
      );
      return;
    }

    if (
      active?.provider === "kokoro_web" &&
      this.env.createAudio
    ) {
      void this.speakWithAudioProvider(
        "kokoro_web",
        spokenText,
        this.snapshot.settings.piperCandidateId
      );
      return;
    }

    if (
      (active?.provider === "kokoro_local" ||
        active?.provider === "piper_local") &&
      this.env.fetchFn &&
      this.env.createAudio
    ) {
      void this.speakWithAudioProvider(
        active.provider,
        spokenText,
        this.snapshot.settings.piperCandidateId
      );
      return;
    }

    if (
      active?.provider === "browser_native" &&
      this.env.speechSynthesis &&
      this.env.SpeechSynthesisUtterance
    ) {
      this.speakWithBrowserSynthesis(spokenText, false);
      return;
    }

    this.currentSpokenText = "";
    if (this.snapshot.continuousActive) {
      this.startRecognitionSession({ mode: "continuous" });
    } else {
      this.emit({
        state: "IDLE",
        error:
          this.snapshot.ttsAvailabilityReason ||
          "Selected TTS provider is unavailable; text response remains in chat.",
      });
    }
  }

  private async speakWithAudioProvider(
    provider: "kokoro_local" | "kokoro_web" | "piper_local",
    spokenText: string,
    candidateId?: string | null
  ): Promise<void> {
    this.stopSpeakingInternal();
    const speakSid = this.speakingSessionId;
    this.currentSpokenText = spokenText;
    const controller = new AbortController();
    this.audioAbortController = controller;
    this.emit({ state: "SPEAKING", error: null });

    const chunks = splitSpeechChunks(spokenText);
    let bargeInStarted = false;

    try {
      for (const chunk of chunks) {
        if (
          this.disposed ||
          speakSid !== this.speakingSessionId ||
          controller.signal.aborted
        ) {
          return;
        }

        const blob =
          provider === "kokoro_web"
            ? await (this.env.kokoroWebSynthesize ?? synthesizeKokoroWebBlob)(
                chunk,
                {
                  voice: this.snapshot.settings.kokoroVoiceId,
                  rate: this.snapshot.settings.rate,
                  signal: controller.signal,
                }
              )
            : await synthesizeRemoteAudioBlob(
                provider,
                chunk,
                this.snapshot.settings.rate,
                controller.signal,
                this.env.fetchFn!,
                {
                  kokoroVoice: this.snapshot.settings.kokoroVoiceId,
                  candidateId,
                  mastering: this.snapshot.settings.audioMastering,
                }
              );

        if (
          this.disposed ||
          speakSid !== this.speakingSessionId ||
          controller.signal.aborted
        ) {
          return;
        }

        const blobUrl = this.env.createObjectURL
          ? this.env.createObjectURL(blob)
          : "";
        this.activeAudioUrl = blobUrl || null;
        const audio = this.env.createAudio!(blobUrl);
        this.activeAudio = audio;
        audio.volume = this.snapshot.settings.volume;

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          let outputMeter: ActiveAudioMeter | null = null;
          const settle = (err?: unknown) => {
            if (settled) return;
            settled = true;
            outputMeter?.stop();
            outputMeter = null;
            this.emit({ outputAudioLevel: 0, outputWaveformBars: [] });
            audio.onplay = null;
            audio.onended = null;
            audio.onerror = null;
            if (err) reject(err);
            else resolve();
          };

          const onAbort = () => {
            outputMeter?.stop();
            outputMeter = null;
            this.emit({ outputAudioLevel: 0, outputWaveformBars: [] });
            try {
              audio.pause();
            } catch {
              // ignore pause errors
            }
            settle();
          };

          if (controller.signal.aborted) {
            onAbort();
            return;
          }
          controller.signal.addEventListener("abort", onAbort, { once: true });

          audio.onplay = () => {
            if (
              typeof HTMLAudioElement !== "undefined" &&
              audio instanceof HTMLAudioElement
            ) {
              outputMeter?.stop();
              outputMeter = attachAudioElementMeter(audio, (sample) => {
                if (!settled && !this.disposed) {
                  this.emit({
                    outputAudioLevel: sample.rms,
                    outputWaveformBars: sample.bars,
                  });
                }
              });
            }
            if (
              !bargeInStarted &&
              !this.disposed &&
              speakSid === this.speakingSessionId &&
              this.snapshot.continuousActive &&
              this.snapshot.settings.interruptOnSpeech &&
              this.snapshot.capabilities.recognitionSupported
            ) {
              bargeInStarted = true;
              this.startRecognitionSession({
                mode: "continuous",
                isBargeIn: true,
              });
            }
          };

          audio.onended = () => {
            controller.signal.removeEventListener("abort", onAbort);
            settle();
          };
          audio.onerror = () => {
            controller.signal.removeEventListener("abort", onAbort);
            settle(new Error("Audio playback failed."));
          };

          audio.play().catch((err) => {
            controller.signal.removeEventListener("abort", onAbort);
            settle(err);
          });
        });

        this.activeAudio = null;
        if (this.activeAudioUrl && this.env.revokeObjectURL) {
          this.env.revokeObjectURL(this.activeAudioUrl);
        }
        this.activeAudioUrl = null;
      }

      if (
        this.disposed ||
        speakSid !== this.speakingSessionId ||
        controller.signal.aborted
      ) {
        return;
      }
      this.currentSpokenText = "";
      if (this.snapshot.continuousActive) {
        this.startRecognitionSession({ mode: "continuous" });
      } else {
        this.emit({ state: "IDLE" });
      }
    } catch (error) {
      if (
        this.disposed ||
        speakSid !== this.speakingSessionId ||
        controller.signal.aborted
      ) {
        return;
      }
      this.activeAudio = null;
      if (this.activeAudioUrl && this.env.revokeObjectURL) {
        this.env.revokeObjectURL(this.activeAudioUrl);
      }
      this.activeAudioUrl = null;

      if (provider === "kokoro_local") {
        const webStatus = this.snapshot.ttsProviders.find(
          (p) => p.provider === "kokoro_web"
        );
        if (webStatus?.available) {
          this.emit({
            ttsAvailabilityReason:
              "Switched to in-browser Kokoro WebAssembly.",
          });
          await this.speakWithAudioProvider(
            "kokoro_web",
            spokenText,
            this.snapshot.settings.piperCandidateId
          );
          return;
        }
      }

      if (
        provider === "kokoro_local" ||
        provider === "kokoro_web"
      ) {
        const piperStatus = this.snapshot.ttsProviders.find(
          (p) => p.provider === "piper_local"
        );
        if (piperStatus?.available) {
          this.emit({
            ttsAvailabilityReason:
              error instanceof Error
                ? `Fallback to Piper: ${error.message}`
                : "Kokoro synthesis failed; using Piper fallback.",
          });
          await this.speakWithAudioProvider(
            "piper_local",
            spokenText,
            this.snapshot.settings.piperCandidateId
          );
          return;
        }
      }

      // Never fall back to browser SpeechSynthesis voice
      this.currentSpokenText = "";
      const msg =
        error instanceof Error
          ? error.message
          : "Neural voice playback failed; full response remains in chat.";
      this.emit({ error: msg });
      if (this.snapshot.continuousActive) {
        this.startRecognitionSession({ mode: "continuous" });
      } else {
        this.emit({ state: "IDLE" });
      }
    }
  }

  private speakWithBrowserSynthesis(
    spokenText: string,
    isRetryAfterError: boolean
  ): void {
    const synth = this.env.speechSynthesis;
    const UtteranceCtor = this.env.SpeechSynthesisUtterance;
    if (!synth || !UtteranceCtor) {
      if (this.snapshot.continuousActive) {
        this.startRecognitionSession({ mode: "continuous" });
      } else {
        this.emit({
          state: "IDLE",
          error: isRetryAfterError
            ? "Voice playback failed; full response remains in chat."
            : null,
        });
      }
      return;
    }

    this.stopSpeakingInternal();

    const speakSid = this.speakingSessionId;
    this.currentSpokenText = spokenText;
    const utterance = new UtteranceCtor(spokenText);
    utterance.lang = this.snapshot.settings.lang;
    utterance.rate = this.snapshot.settings.rate;
    utterance.volume = this.snapshot.settings.volume;
    utterance.pitch = 0.85;

    const voices = synth.getVoices?.() || [];
    const chosen = selectPreferredEnglishVoice(
      voices,
      this.snapshot.settings.voiceURI
    );
    if (voices.length > 0 && !chosen) {
      this.currentSpokenText = "";
      if (this.snapshot.continuousActive) {
        this.startRecognitionSession({ mode: "continuous" });
      } else {
        this.emit({
          state: "IDLE",
          error:
            "No male browser fallback voice is available; text response remains in chat.",
        });
      }
      return;
    }
    if (chosen) {
      utterance.voice = chosen;
    }

    const finishSpeaking = (hadError: boolean) => {
      if (this.disposed || speakSid !== this.speakingSessionId) return;
      this.currentSpokenText = "";
      if (hadError) {
        this.emit({
          error: "Voice playback failed; full response remains in chat.",
        });
      }
      if (this.snapshot.continuousActive) {
        this.startRecognitionSession({ mode: "continuous" });
      } else {
        this.emit({ state: "IDLE" });
      }
    };

    utterance.onstart = () => {
      if (this.disposed || speakSid !== this.speakingSessionId) return;
      this.emit({ state: "SPEAKING", error: null });
      if (
        this.snapshot.continuousActive &&
        this.snapshot.settings.interruptOnSpeech &&
        this.snapshot.capabilities.recognitionSupported
      ) {
        this.startRecognitionSession({ mode: "continuous", isBargeIn: true });
      }
    };

    utterance.onend = () => finishSpeaking(false);
    utterance.onerror = () => finishSpeaking(true);

    this.emit({ state: "SPEAKING", error: null });
    try {
      synth.speak(utterance);
    } catch {
      finishSpeaking(true);
    }
  }

  private stopSpeakingInternal(): void {
    this.speakingSessionId += 1;
    this.currentSpokenText = "";
    if (this.audioAbortController) {
      try {
        this.audioAbortController.abort();
      } catch {
        // ignore abort errors
      }
      this.audioAbortController = null;
    }
    if (this.activeAudio) {
      try {
        this.activeAudio.pause();
      } catch {
        // ignore pause errors
      }
      this.activeAudio = null;
    }
    if (this.activeAudioUrl && this.env.revokeObjectURL) {
      try {
        this.env.revokeObjectURL(this.activeAudioUrl);
      } catch {
        // ignore revoke errors
      }
      this.activeAudioUrl = null;
    }
    try {
      this.env.speechSynthesis?.cancel();
    } catch {
      // ignore synthesis cancel errors
    }
  }

  stopSpeaking(): void {
    this.stopSpeakingInternal();
    if (this.disposed) return;
    if (this.snapshot.continuousActive) {
      this.startRecognitionSession({ mode: "continuous" });
    } else if (
      this.snapshot.state === "SPEAKING" ||
      this.snapshot.state === "INTERRUPTED"
    ) {
      this.emit({ state: "IDLE" });
    }
  }

  interruptSpeaking(): void {
    if (this.disposed) return;
    this.emit({ state: "INTERRUPTED" });
    this.stopSpeakingInternal();
    if (!this.snapshot.continuousActive) {
      this.emit({ state: "IDLE" });
    }
  }

  dispose(): void {
    this.disposed = true;
    this.teardownRecognition();
    this.stopSpeakingInternal();
    this.listeners.clear();
    if (this.voicesChangedHandler && this.env.speechSynthesis?.removeEventListener) {
      this.env.speechSynthesis.removeEventListener(
        "voiceschanged",
        this.voicesChangedHandler
      );
      this.voicesChangedHandler = null;
    }
  }
}

export type { VoiceEngineState };

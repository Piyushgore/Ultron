import { isLikelySelfEcho, prepareSpokenText } from "./speech-text";
import type {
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

export function selectPreferredEnglishVoice(
  voices: SpeechSynthesisVoiceLike[],
  preferredURI: string | null
): SpeechSynthesisVoiceLike | null {
  if (!voices || voices.length === 0) {
    return null;
  }
  if (preferredURI) {
    const exact = voices.find((v) => v.voiceURI === preferredURI);
    if (exact) return exact;
  }
  const naturalEnglish = voices.find(
    (v) =>
      /^en[-_]/i.test(v.lang) &&
      /\b(natural|google|samantha|daniel|karen|rishi|zira|aria|guy)\b/i.test(v.name)
  );
  if (naturalEnglish) return naturalEnglish;

  const anyEnglish = voices.find((v) => /^en(?:[-_]|$)/i.test(v.lang));
  return anyEnglish || voices[0] || null;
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
      settings: {
        voiceURI: params.initialSettings?.voiceURI ?? null,
        rate: Math.min(1.4, Math.max(0.6, params.initialSettings?.rate ?? 0.95)),
        volume: Math.min(1, Math.max(0, params.initialSettings?.volume ?? 1)),
        speechEnabled: params.initialSettings?.speechEnabled ?? true,
        interruptOnSpeech: params.initialSettings?.interruptOnSpeech ?? true,
        lang: params.initialSettings?.lang ?? "en-IN",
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

  updateSettings(patch: Partial<VoiceSettings>): void {
    const next: VoiceSettings = {
      ...this.snapshot.settings,
      ...patch,
      rate:
        patch.rate !== undefined
          ? Math.min(1.4, Math.max(0.6, patch.rate))
          : this.snapshot.settings.rate,
      volume:
        patch.volume !== undefined
          ? Math.min(1, Math.max(0, patch.volume))
          : this.snapshot.settings.volume,
    };
    if (!next.speechEnabled && this.snapshot.state === "SPEAKING") {
      this.stopSpeaking();
    }
    this.emit({ settings: next });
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

  speakResponse(rawText: string): void {
    if (this.disposed) return;
    const spokenText = prepareSpokenText(rawText);

    if (
      !spokenText ||
      !this.snapshot.settings.speechEnabled ||
      !this.snapshot.capabilities.synthesisSupported
    ) {
      if (this.snapshot.continuousActive) {
        this.startRecognitionSession({ mode: "continuous" });
      } else if (this.snapshot.state === "PROCESSING") {
        this.emit({ state: "IDLE" });
      }
      return;
    }

    const synth = this.env.speechSynthesis!;
    const UtteranceCtor = this.env.SpeechSynthesisUtterance!;
    this.stopSpeakingInternal();

    const speakSid = this.speakingSessionId;
    this.currentSpokenText = spokenText;
    const utterance = new UtteranceCtor(spokenText);
    utterance.lang = this.snapshot.settings.lang;
    utterance.rate = this.snapshot.settings.rate;
    utterance.volume = this.snapshot.settings.volume;
    utterance.pitch = 1.0;

    const voices = synth.getVoices?.() || [];
    const chosen = selectPreferredEnglishVoice(
      voices,
      this.snapshot.settings.voiceURI
    );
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

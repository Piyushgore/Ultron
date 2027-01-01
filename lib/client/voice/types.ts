import type {
  KokoroVoiceChoice,
  PiperCandidateOption,
  TtsProviderId,
  TtsProviderPreference,
  TtsProviderStatus,
} from "./tts-providers";

export type VoiceEngineState =
  | "IDLE"
  | "REQUESTING_PERMISSION"
  | "LISTENING"
  | "PROCESSING"
  | "SPEAKING"
  | "INTERRUPTED"
  | "ERROR"
  | "UNSUPPORTED";

export type VoiceMode = "push_to_talk" | "continuous";

export interface VoiceCapabilities {
  recognitionSupported: boolean;
  synthesisSupported: boolean;
  getUserMediaSupported: boolean;
  speechMayUseVendorCloud: boolean;
}

export interface VoiceOption {
  voiceURI: string;
  name: string;
  lang: string;
  default: boolean;
}

export interface VoiceSettings {
  voiceURI: string | null;
  rate: number;
  volume: number;
  speechEnabled: boolean;
  interruptOnSpeech: boolean;
  lang: string;
  ttsProviderPreference: TtsProviderPreference;
  kokoroVoiceId: string | null;
  piperCandidateId: string | null;
  elevenlabsVoiceId?: string | null;
  audioMastering: boolean;
}

export interface VoiceEngineSnapshot {
  state: VoiceEngineState;
  mode: VoiceMode;
  continuousActive: boolean;
  micPermission: "unknown" | "granted" | "denied";
  interimTranscript: string;
  draftTranscript: string;
  error: string | null;
  capabilities: VoiceCapabilities;
  voices: VoiceOption[];
  ttsProviders: TtsProviderStatus[];
  kokoroVoices: KokoroVoiceChoice[];
  piperCandidates: PiperCandidateOption[];
  activeTtsProvider: TtsProviderId | null;
  activeTtsVoiceLabel: string;
  ttsAvailabilityReason: string | null;
  outputAudioLevel?: number;
  outputWaveformBars?: number[];
  settings: VoiceSettings;
}

export interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence?: number;
}

export interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

export interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export interface SpeechSynthesisUtteranceLike {
  text: string;
  lang: string;
  rate: number;
  volume: number;
  pitch: number;
  voice: unknown;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onerror: ((event?: unknown) => void) | null;
}

export interface SpeechSynthesisVoiceLike {
  voiceURI: string;
  name: string;
  lang: string;
  default: boolean;
}

export interface SpeechSynthesisLike {
  speaking: boolean;
  pending?: boolean;
  getVoices: () => SpeechSynthesisVoiceLike[];
  speak: (utterance: SpeechSynthesisUtteranceLike) => void;
  cancel: () => void;
  addEventListener?: (type: string, listener: () => void) => void;
  removeEventListener?: (type: string, listener: () => void) => void;
}

export interface AudioPlayerLike {
  volume: number;
  src: string;
  onplay: (() => void) | null;
  onended: (() => void) | null;
  onerror: (() => void) | null;
  play: () => Promise<void>;
  pause: () => void;
}

export interface VoiceEnvironment {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  speechSynthesis?: SpeechSynthesisLike;
  SpeechSynthesisUtterance?: new (text?: string) => SpeechSynthesisUtteranceLike;
  mediaDevices?: {
    getUserMedia: (constraints: {
      audio: boolean;
    }) => Promise<{ getTracks: () => Array<{ stop: () => void }> }>;
  };
  fetchFn?: typeof fetch;
  createAudio?: (src: string) => AudioPlayerLike;
  createObjectURL?: (blob: Blob) => string;
  revokeObjectURL?: (url: string) => void;
  kokoroWebSupported?: boolean;
  kokoroWebSynthesize?: (
    text: string,
    options: { voice?: string | null; rate?: number; signal: AbortSignal }
  ) => Promise<Blob>;
}

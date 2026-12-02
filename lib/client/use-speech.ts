"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { VoiceLangMode } from "@/lib/types";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
}

interface SpeechRecognitionInstance extends EventTarget {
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

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") {
    return null;
  }
  const win = window as unknown as Record<string, SpeechRecognitionCtor | undefined>;
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

function hasMediaRecorderSupport(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return false;
  }
  return Boolean(
    navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === "function" &&
      typeof MediaRecorder !== "undefined"
  );
}

let sharedChimeCtx: AudioContext | null = null;

function playActivationChime(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      return;
    }
    if (!sharedChimeCtx || sharedChimeCtx.state === "closed") {
      sharedChimeCtx = new AudioCtx();
    }
    if (sharedChimeCtx.state === "suspended") {
      sharedChimeCtx.resume().catch(() => undefined);
    }
    const ctx = sharedChimeCtx;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(520, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.16);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.17);
  } catch {
    return;
  }
}

export function resolveSpeechLang(mode: VoiceLangMode): string {
  if (mode === "auto") {
    return "en-IN";
  }
  return mode;
}

export function useUltronSpeech(params: {
  langMode: VoiceLangMode;
  wakeWordEnabled: boolean;
  isBusy: boolean;
  onCommandFinal: (text: string) => void;
  onWakeTriggered?: () => Promise<void> | void;
}) {
  const { langMode, wakeWordEnabled, isBusy, onCommandFinal, onWakeTriggered } =
    params;
  const webSpeechSupported = useSyncExternalStore(
    () => () => {},
    () => Boolean(getSpeechRecognitionCtor()),
    () => false
  );
  const recorderSupported = useSyncExternalStore(
    () => () => {},
    () => hasMediaRecorderSupport(),
    () => false
  );
  const supported = webSpeechSupported || recorderSupported;

  const [isListeningCommand, setIsListeningCommand] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isWakeActive, setIsWakeActive] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [micLevel, setMicLevel] = useState(0);
  const [speechError, setSpeechError] = useState<string | null>(null);

  const commandRecRef = useRef<SpeechRecognitionInstance | null>(null);
  const wakeRecRef = useRef<SpeechRecognitionInstance | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const meterCtxRef = useRef<AudioContext | null>(null);
  const meterRafRef = useRef<number | null>(null);
  const forceRecorderRef = useRef(false);

  const onCommandRef = useRef(onCommandFinal);
  const onWakeRef = useRef(onWakeTriggered);
  const wakeWordEnabledRef = useRef(wakeWordEnabled);
  const isListeningCmdRef = useRef(isListeningCommand);
  const isBusyRef = useRef(isBusy);

  useEffect(() => {
    onCommandRef.current = onCommandFinal;
  }, [onCommandFinal]);

  useEffect(() => {
    onWakeRef.current = onWakeTriggered;
  }, [onWakeTriggered]);

  useEffect(() => {
    wakeWordEnabledRef.current = wakeWordEnabled;
  }, [wakeWordEnabled]);

  useEffect(() => {
    isListeningCmdRef.current = isListeningCommand;
  }, [isListeningCommand]);

  useEffect(() => {
    isBusyRef.current = isBusy;
  }, [isBusy]);

  const stopAudioMeter = useCallback(() => {
    if (meterRafRef.current !== null) {
      cancelAnimationFrame(meterRafRef.current);
      meterRafRef.current = null;
    }
    if (meterCtxRef.current) {
      meterCtxRef.current.close().catch(() => undefined);
      meterCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        track.stop();
      }
      mediaStreamRef.current = null;
    }
    setMicLevel(0);
  }, []);

  const stopWakeListener = useCallback(() => {
    if (wakeRecRef.current) {
      try {
        wakeRecRef.current.onend = null;
        wakeRecRef.current.abort();
      } catch {
        return;
      }
      wakeRecRef.current = null;
    }
    setIsWakeActive(false);
  }, []);

  const stopCommandListening = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== "inactive") {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        stopAudioMeter();
      }
      setIsListeningCommand(false);
      return;
    }
    if (commandRecRef.current) {
      try {
        commandRecRef.current.stop();
      } catch {
        return;
      }
    }
    setIsListeningCommand(false);
  }, [stopAudioMeter]);

  const startRecorderCapture = useCallback(async () => {
    if (!hasMediaRecorderSupport()) {
      setSpeechError("Microphone recording is not supported in this browser.");
      return;
    }

    stopWakeListener();
    setSpeechError(null);
    setInterimTranscript("Listening... click mic again to send");

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (AudioCtx) {
        try {
          const ctx = new AudioCtx();
          meterCtxRef.current = ctx;
          const source = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!mediaStreamRef.current) return;
            analyser.getByteFrequencyData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) sum += data[i];
            setMicLevel(Math.min(1, (sum / data.length / 255) * 2.5));
            meterRafRef.current = requestAnimationFrame(tick);
          };
          meterRafRef.current = requestAnimationFrame(tick);
        } catch {
          setMicLevel(0.25);
        }
      }

      const preferredTypes = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/mp4",
      ];
      const mimeType =
        preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || "";
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      const chunks: BlobPart[] = [];
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunks.push(e.data);
        }
      };

      recorder.onstop = async () => {
        mediaRecorderRef.current = null;
        stopAudioMeter();
        setIsListeningCommand(false);
        const blob = new Blob(chunks, {
          type: recorder.mimeType || "audio/webm",
        });

        if (blob.size < 400) {
          setInterimTranscript("");
          return;
        }

        setIsTranscribing(true);
        setInterimTranscript("Transcribing via Gemini Neural Core...");
        try {
          const form = new FormData();
          form.append("audio", blob, "command.webm");
          form.append("lang", langMode);
          const res = await fetch("/api/transcribe", {
            method: "POST",
            body: form,
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            throw new Error(data.error || "Voice transcription failed.");
          }
          const text = String(data.transcript || "").trim();
          setInterimTranscript("");
          if (text) {
            onCommandRef.current(text);
          } else {
            setSpeechError("Didn't catch clear speech, Boss. Try again.");
          }
        } catch (err) {
          setInterimTranscript("");
          setSpeechError(
            err instanceof Error ? err.message : "Voice transcription failed."
          );
        } finally {
          setIsTranscribing(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      setIsListeningCommand(true);
      playActivationChime();
    } catch {
      stopAudioMeter();
      setIsListeningCommand(false);
      setInterimTranscript("");
      setSpeechError("Microphone permission denied or unavailable.");
    }
  }, [langMode, stopAudioMeter, stopWakeListener]);

  const startCommandListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor || forceRecorderRef.current) {
      void startRecorderCapture();
      return;
    }

    stopWakeListener();
    setSpeechError(null);
    setInterimTranscript("");

    if (commandRecRef.current) {
      try {
        commandRecRef.current.abort();
      } catch {
        return;
      }
    }

    const rec = new Ctor();
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = resolveSpeechLang(langMode);

    let capturedFinal = "";
    let fellBackToRecorder = false;

    rec.onresult = (event) => {
      let interim = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const transcript = event.results[i][0]?.transcript || "";
        if (event.results[i].isFinal) {
          capturedFinal += `${transcript} `;
        } else {
          interim += transcript;
        }
      }
      setInterimTranscript((capturedFinal + interim).trim());
    };

    rec.onerror = (event) => {
      if (
        (event.error === "network" || event.error === "service-not-allowed") &&
        hasMediaRecorderSupport()
      ) {
        fellBackToRecorder = true;
        forceRecorderRef.current = true;
        commandRecRef.current = null;
        setIsListeningCommand(false);
        void startRecorderCapture();
        return;
      }
      if (event.error !== "aborted" && event.error !== "no-speech") {
        setSpeechError(`Mic error: ${event.error}`);
      } else if (event.error === "no-speech") {
        setSpeechError("No speech detected, Boss.");
      }
      setIsListeningCommand(false);
    };

    rec.onend = () => {
      if (fellBackToRecorder) {
        return;
      }
      setIsListeningCommand(false);
      commandRecRef.current = null;
      const finalText = capturedFinal.trim();
      setInterimTranscript("");
      if (finalText) {
        onCommandRef.current(finalText);
      }
    };

    commandRecRef.current = rec;
    try {
      rec.start();
      setIsListeningCommand(true);
      playActivationChime();
    } catch {
      if (hasMediaRecorderSupport()) {
        forceRecorderRef.current = true;
        void startRecorderCapture();
      } else {
        setSpeechError("Could not start microphone.");
        setIsListeningCommand(false);
      }
    }
  }, [langMode, startRecorderCapture, stopWakeListener]);

  useEffect(() => {
    if (
      !webSpeechSupported ||
      forceRecorderRef.current ||
      !wakeWordEnabled ||
      isListeningCommand ||
      isTranscribing ||
      isBusy
    ) {
      stopWakeListener();
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      return;
    }

    let cancelled = false;

    const launchWake = () => {
      if (
        cancelled ||
        !wakeWordEnabledRef.current ||
        isListeningCmdRef.current ||
        isBusyRef.current
      ) {
        return;
      }
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = resolveSpeechLang(langMode);

      rec.onresult = (event) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const result = event.results[i];
          const text = (result[0]?.transcript || "").trim();
          const lower = text.toLowerCase();
          const wakePatterns = [
            "hey ultron",
            "ok ultron",
            "ultron",
            "हे अल्ट्रॉन",
            "अल्ट्रॉन",
          ];
          const matched = wakePatterns.find((p) => lower.includes(p));
          if (matched) {
            const idx = lower.indexOf(matched);
            const trailing = text.slice(idx + matched.length).trim();
            if (result.isFinal && trailing.length > 2) {
              playActivationChime();
              stopWakeListener();
              onCommandRef.current(trailing);
              return;
            }
            if (result.isFinal && trailing.length <= 2) {
              stopWakeListener();
              if (onWakeRef.current) {
                Promise.resolve(onWakeRef.current()).finally(() => {
                  startCommandListening();
                });
              } else {
                startCommandListening();
              }
              return;
            }
          }
        }
      };

      rec.onerror = (event) => {
        if (
          event.error === "not-allowed" ||
          event.error === "service-not-allowed" ||
          event.error === "network"
        ) {
          setSpeechError(
            event.error === "network"
              ? "Wake-word requires browser speech service; tap the mic button directly instead."
              : "Microphone permission denied for Hey Ultron wake mode."
          );
          cancelled = true;
          setIsWakeActive(false);
        }
      };

      rec.onend = () => {
        wakeRecRef.current = null;
        setIsWakeActive(false);
        if (
          !cancelled &&
          wakeWordEnabledRef.current &&
          !isListeningCmdRef.current &&
          !isBusyRef.current
        ) {
          setTimeout(launchWake, 350);
        }
      };

      wakeRecRef.current = rec;
      try {
        rec.start();
        setIsWakeActive(true);
      } catch {
        setIsWakeActive(false);
      }
    };

    launchWake();

    return () => {
      cancelled = true;
      stopWakeListener();
    };
  }, [
    webSpeechSupported,
    wakeWordEnabled,
    isListeningCommand,
    isTranscribing,
    isBusy,
    langMode,
    startCommandListening,
    stopWakeListener,
  ]);

  useEffect(() => {
    return () => {
      stopAudioMeter();
      if (commandRecRef.current) {
        try {
          commandRecRef.current.abort();
        } catch {
          return;
        }
      }
    };
  }, [stopAudioMeter]);

  return {
    supported,
    webSpeechSupported,
    isListeningCommand,
    isTranscribing,
    isWakeActive,
    interimTranscript,
    micLevel,
    speechError,
    startCommandListening,
    stopCommandListening,
  };
}

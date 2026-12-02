"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export function useAudioCore() {
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [ttsError, setTtsError] = useState<string | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const objectUrlRef = useRef<string | null>(null);
  const rafRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const synthTimerRef = useRef<number | null>(null);
  const safetyTimerRef = useRef<number | null>(null);

  const cleanupPlayback = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (synthTimerRef.current !== null) {
      clearInterval(synthTimerRef.current);
      synthTimerRef.current = null;
    }
    if (safetyTimerRef.current !== null) {
      clearTimeout(safetyTimerRef.current);
      safetyTimerRef.current = null;
    }
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (audioRef.current) {
      audioRef.current.onplay = null;
      audioRef.current.onended = null;
      audioRef.current.onerror = null;
      audioRef.current.pause();
      audioRef.current.src = "";
      audioRef.current = null;
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setIsSpeaking(false);
    setAudioLevel(0);
  }, []);

  useEffect(() => {
    return () => {
      cleanupPlayback();
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => undefined);
      }
    };
  }, [cleanupPlayback]);

  const unlockAudio = useCallback(() => {
    if (typeof window === "undefined") {
      return;
    }
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) {
      return;
    }
    try {
      if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
        audioCtxRef.current = new AudioCtx();
      }
      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => undefined);
      }
    } catch {
      return;
    }
  }, []);

  const speakWithBrowserFallback = useCallback(
    (text: string, errorMessage?: string) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) {
        setTtsError(errorMessage || "Voice synthesis unavailable.");
        return;
      }

      const clean = text
        .replace(/```[\s\S]*?```/g, " Code block displayed on screen. ")
        .replace(/[*_`>#]/g, "")
        .replace(/\s+/g, " ")
        .trim();

      if (!clean) {
        return;
      }

      if (errorMessage) {
        setTtsError(errorMessage);
      }

      const startUtterance = () => {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(clean);
        const voices = window.speechSynthesis.getVoices();
        const preferred =
          voices.find((v) => v.lang === "en-IN") ||
          voices.find((v) => v.lang.startsWith("en-")) ||
          voices[0];
        if (preferred) {
          utterance.voice = preferred;
        }
        utterance.rate = 1.03;
        utterance.pitch = 0.92;

        const clearTimers = () => {
          if (synthTimerRef.current !== null) {
            clearInterval(synthTimerRef.current);
            synthTimerRef.current = null;
          }
          if (safetyTimerRef.current !== null) {
            clearTimeout(safetyTimerRef.current);
            safetyTimerRef.current = null;
          }
          setIsSpeaking(false);
          setAudioLevel(0);
        };

        utterance.onstart = () => {
          setIsSpeaking(true);
          synthTimerRef.current = window.setInterval(() => {
            setAudioLevel(0.28 + Math.abs(Math.sin(Date.now() * 0.015)) * 0.52);
          }, 50);
          const estimatedMs = Math.min(45000, Math.max(6000, clean.length * 85));
          safetyTimerRef.current = window.setTimeout(clearTimers, estimatedMs);
        };

        utterance.onend = clearTimers;
        utterance.onerror = clearTimers;

        try {
          window.speechSynthesis.speak(utterance);
        } catch {
          clearTimers();
        }
      };

      if (window.speechSynthesis.getVoices().length === 0) {
        let fired = false;
        const onVoices = () => {
          if (fired) return;
          fired = true;
          window.speechSynthesis.removeEventListener("voiceschanged", onVoices);
          startUtterance();
        };
        window.speechSynthesis.addEventListener("voiceschanged", onVoices);
        window.setTimeout(() => {
          if (!fired) {
            fired = true;
            window.speechSynthesis.removeEventListener("voiceschanged", onVoices);
            startUtterance();
          }
        }, 250);
      } else {
        startUtterance();
      }
    },
    []
  );

  const attachAudioAndPlay = useCallback(
    async (audio: HTMLAudioElement) => {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;

      let analyser: AnalyserNode | null = null;
      let dataArray: Uint8Array | null = null;

      if (AudioCtx) {
        try {
          if (!audioCtxRef.current || audioCtxRef.current.state === "closed") {
            audioCtxRef.current = new AudioCtx();
          }
          if (audioCtxRef.current.state === "suspended") {
            await audioCtxRef.current.resume();
          }
          const source = audioCtxRef.current.createMediaElementSource(audio);
          analyser = audioCtxRef.current.createAnalyser();
          analyser.fftSize = 64;
          source.connect(analyser);
          analyser.connect(audioCtxRef.current.destination);
          dataArray = new Uint8Array(analyser.frequencyBinCount);
        } catch {
          analyser = null;
        }
      }

      const tick = () => {
        if (!audioRef.current || audioRef.current.paused) {
          setAudioLevel(0);
          return;
        }
        if (analyser && dataArray) {
          analyser.getByteFrequencyData(
            dataArray as Uint8Array<ArrayBuffer>
          );
          let sum = 0;
          for (let i = 0; i < dataArray.length; i++) {
            sum += dataArray[i];
          }
          const avg = sum / dataArray.length / 255;
          setAudioLevel(Math.min(1, avg * 2.2));
        } else {
          const synth = 0.35 + Math.abs(Math.sin(Date.now() * 0.014)) * 0.45;
          setAudioLevel(synth);
        }
        rafRef.current = requestAnimationFrame(tick);
      };

      audio.onplay = () => {
        setIsSpeaking(true);
        rafRef.current = requestAnimationFrame(tick);
      };
      audio.onended = () => cleanupPlayback();
      audio.onerror = () => cleanupPlayback();

      await audio.play();
    },
    [cleanupPlayback]
  );

  const playBlobResponse = useCallback(
    async (response: Response, text: string) => {
      const blob = await response.blob();
      if (blob.size === 0) {
        speakWithBrowserFallback(text);
        return;
      }
      const url = URL.createObjectURL(blob);
      objectUrlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      await attachAudioAndPlay(audio);
    },
    [attachAudioAndPlay, speakWithBrowserFallback]
  );

  const speakText = useCallback(
    async (text: string) => {
      if (!text.trim()) {
        return;
      }
      cleanupPlayback();
      setTtsError(null);

      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const response = await fetch("/api/tts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ text }),
          signal: controller.signal,
        });

        if (!response.ok || !response.body) {
          const errData = await response.json().catch(() => ({}));
          const notice =
            errData.code === "ELEVENLABS_PAID_VOICE_REQUIRED"
              ? "ElevenLabs paid voice blocked — using browser voice."
              : undefined;
          speakWithBrowserFallback(text, notice);
          return;
        }

        const fallbackClone = response.clone();
        const supportsMse =
          typeof MediaSource !== "undefined" &&
          MediaSource.isTypeSupported("audio/mpeg");

        if (supportsMse) {
          const mediaSource = new MediaSource();
          const url = URL.createObjectURL(mediaSource);
          objectUrlRef.current = url;
          const audio = new Audio(url);
          audioRef.current = audio;

          mediaSource.addEventListener("sourceopen", async () => {
            let started = false;
            try {
              const sourceBuffer = mediaSource.addSourceBuffer("audio/mpeg");
              const reader = response.body!.getReader();

              const appendChunk = (chunk: Uint8Array) =>
                new Promise<void>((resolve, reject) => {
                  if (mediaSource.readyState !== "open") {
                    reject(new Error("MediaSource closed"));
                    return;
                  }
                  const onUpdate = () => {
                    sourceBuffer.removeEventListener("updateend", onUpdate);
                    sourceBuffer.removeEventListener("error", onError);
                    resolve();
                  };
                  const onError = () => {
                    sourceBuffer.removeEventListener("updateend", onUpdate);
                    sourceBuffer.removeEventListener("error", onError);
                    reject(new Error("SourceBuffer append failed"));
                  };
                  sourceBuffer.addEventListener("updateend", onUpdate);
                  sourceBuffer.addEventListener("error", onError);
                  sourceBuffer.appendBuffer(
                    chunk.buffer.slice(
                      chunk.byteOffset,
                      chunk.byteOffset + chunk.byteLength
                    ) as ArrayBuffer
                  );
                });

              while (true) {
                const { done, value } = await reader.read();
                if (done) {
                  break;
                }
                if (controller.signal.aborted) {
                  reader.cancel().catch(() => undefined);
                  return;
                }
                if (value && value.byteLength > 0) {
                  await appendChunk(value);
                  if (!started) {
                    started = true;
                    await attachAudioAndPlay(audio);
                  }
                }
              }

              if (mediaSource.readyState === "open") {
                mediaSource.endOfStream();
              }
            } catch {
              if (!controller.signal.aborted) {
                cleanupPlayback();
                try {
                  await playBlobResponse(fallbackClone, text);
                } catch {
                  speakWithBrowserFallback(text);
                }
              }
            }
          });
          return;
        }

        await playBlobResponse(response, text);
      } catch (err) {
        if ((err as Error)?.name !== "AbortError") {
          speakWithBrowserFallback(text);
        } else {
          cleanupPlayback();
        }
      }
    },
    [attachAudioAndPlay, cleanupPlayback, playBlobResponse, speakWithBrowserFallback]
  );

  return {
    isSpeaking,
    audioLevel,
    ttsError,
    speakText,
    stopSpeaking: cleanupPlayback,
    unlockAudio,
  };
}

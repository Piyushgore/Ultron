"use client";

import {
  CheckCircle2,
  Loader2,
  Mic,
  MonitorSpeaker,
  Pause,
  Play,
  Sparkles,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { resolveSpeechLang } from "@/lib/client/use-speech";
import type {
  MeetingSummaryResult,
  MemoryItem,
  VoiceLangMode,
} from "@/lib/types";

interface SpeechRecLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: {
    resultIndex: number;
    results: {
      length: number;
      [i: number]: { isFinal: boolean; [j: number]: { transcript: string } };
    };
  }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

export function MeetingModeModal(props: {
  open: boolean;
  langMode: VoiceLangMode;
  memories: MemoryItem[];
  onClose: () => void;
  onSavedToMemory: (
    newMemories: MemoryItem[],
    summary: MeetingSummaryResult
  ) => void;
}) {
  const { open, langMode, memories, onClose, onSavedToMemory } = props;
  const [modeLabel, setModeLabel] = useState<"Meeting" | "Call" | "Lecture">(
    "Lecture"
  );
  const [captureSource, setCaptureSource] = useState<"mic" | "tab_and_mic">(
    "mic"
  );
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribingAudio, setIsTranscribingAudio] = useState(false);
  const [transcript, setTranscript] = useState(() => {
    if (typeof window === "undefined") return "";
    return window.localStorage.getItem("ultron_meeting_draft_v1") || "";
  });
  const [interimText, setInterimText] = useState("");
  const [isSummarizing, setIsSummarizing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<MeetingSummaryResult | null>(null);
  const supportsDisplayMedia =
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices && "getDisplayMedia" in navigator.mediaDevices);

  const recRef = useRef<SpeechRecLike | null>(null);
  const shouldKeepListeningRef = useRef(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunkRotateTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamsRef = useRef<MediaStream[]>([]);
  const mixCtxRef = useRef<AudioContext | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (transcript.trim()) {
      window.localStorage.setItem("ultron_meeting_draft_v1", transcript);
    } else {
      window.localStorage.removeItem("ultron_meeting_draft_v1");
    }
  }, [transcript]);

  const cleanupMediaStreams = useCallback(() => {
    if (chunkRotateTimerRef.current) {
      clearInterval(chunkRotateTimerRef.current);
      chunkRotateTimerRef.current = null;
    }
    for (const stream of streamsRef.current) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
    }
    streamsRef.current = [];
    if (mixCtxRef.current) {
      mixCtxRef.current.close().catch(() => undefined);
      mixCtxRef.current = null;
    }
  }, []);

  const stopCapture = useCallback(() => {
    shouldKeepListeningRef.current = false;
    setIsRecording(false);
    setInterimText("");
    if (recRef.current) {
      try {
        recRef.current.onend = null;
        recRef.current.stop();
      } catch {
        // ignore
      }
      recRef.current = null;
    }
    if (
      mediaRecorderRef.current &&
      mediaRecorderRef.current.state !== "inactive"
    ) {
      try {
        mediaRecorderRef.current.stop();
      } catch {
        cleanupMediaStreams();
      }
    } else {
      cleanupMediaStreams();
    }
  }, [cleanupMediaStreams]);

  const startMediaRecorderCapture = useCallback(
    async (withDisplayTab: boolean) => {
      setError(null);
      try {
        const streams: MediaStream[] = [];
        let targetStream: MediaStream;

        if (withDisplayTab && navigator.mediaDevices?.getDisplayMedia) {
          const displayStream = await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: true,
          });
          streams.push(displayStream);
          const hasDisplayAudio = displayStream.getAudioTracks().length > 0;

          let micStream: MediaStream | null = null;
          try {
            micStream = await navigator.mediaDevices.getUserMedia({
              audio: true,
            });
            streams.push(micStream);
          } catch {
            micStream = null;
          }

          if (!hasDisplayAudio && !micStream) {
            for (const s of streams) {
              for (const t of s.getTracks()) t.stop();
            }
            setError(
              "No audio track shared. Select a browser tab and enable 'Share tab audio'."
            );
            return;
          }

          const AudioCtx =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          const ctx = new AudioCtx();
          mixCtxRef.current = ctx;
          const dest = ctx.createMediaStreamDestination();

          if (hasDisplayAudio) {
            const tabSource = ctx.createMediaStreamSource(
              new MediaStream(displayStream.getAudioTracks())
            );
            tabSource.connect(dest);
          }
          if (micStream) {
            const micSource = ctx.createMediaStreamSource(micStream);
            micSource.connect(dest);
          }
          targetStream = dest.stream;
        } else {
          const micStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
          });
          streams.push(micStream);
          targetStream = micStream;
        }

        streamsRef.current = streams;
        const preferred = [
          "audio/webm;codecs=opus",
          "audio/webm",
          "audio/mp4",
        ].find((t) => MediaRecorder.isTypeSupported(t));

        const transcribeBlob = async (blob: Blob) => {
          if (blob.size < 500) return;
          setIsTranscribingAudio(true);
          try {
            const form = new FormData();
            form.append("audio", blob, "meeting.webm");
            form.append("lang", langMode);
            const res = await fetch("/api/transcribe", {
              method: "POST",
              body: form,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
              throw new Error(data.error || "Audio transcription failed.");
            }
            const text = String(data.transcript || "").trim();
            if (text) {
              setTranscript((prev) => (prev ? `${prev}\n${text}` : text));
            }
          } catch (err) {
            setError(
              err instanceof Error
                ? err.message
                : "Failed to transcribe captured meeting audio."
            );
          } finally {
            setIsTranscribingAudio(false);
          }
        };

        const startSegmentRecorder = () => {
          const recorder = preferred
            ? new MediaRecorder(targetStream, { mimeType: preferred })
            : new MediaRecorder(targetStream);
          const chunks: BlobPart[] = [];
          recorder.ondataavailable = (e) => {
            if (e.data && e.data.size > 0) {
              chunks.push(e.data);
            }
          };
          recorder.onstop = () => {
            const blob = new Blob(chunks, {
              type: recorder.mimeType || "audio/webm",
            });
            void transcribeBlob(blob);
            if (shouldKeepListeningRef.current) {
              startSegmentRecorder();
            } else {
              mediaRecorderRef.current = null;
              cleanupMediaStreams();
              setIsRecording(false);
              setInterimText("");
            }
          };
          mediaRecorderRef.current = recorder;
          recorder.start(1000);
        };

        shouldKeepListeningRef.current = true;
        startSegmentRecorder();
        chunkRotateTimerRef.current = setInterval(() => {
          const rec = mediaRecorderRef.current;
          if (rec && rec.state === "recording" && shouldKeepListeningRef.current) {
            rec.stop();
          }
        }, 60_000);
        setIsRecording(true);
        setInterimText(
          withDisplayTab
            ? "Capturing Meeting Tab + Mic audio (auto-transcribing every 60s)..."
            : "Recording audio (auto-transcribing every 60s via Gemini)..."
        );
      } catch {
        cleanupMediaStreams();
        setIsRecording(false);
        setError(
          withDisplayTab
            ? "Screen/tab audio permission cancelled or unavailable."
            : "Microphone permission denied."
        );
      }
    },
    [cleanupMediaStreams, langMode]
  );

  const startCapture = useCallback(() => {
    if (captureSource === "tab_and_mic") {
      void startMediaRecorderCapture(true);
      return;
    }

    const win = window as unknown as Record<
      string,
      (new () => SpeechRecLike) | undefined
    >;
    const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!Ctor) {
      void startMediaRecorderCapture(false);
      return;
    }

    setError(null);
    shouldKeepListeningRef.current = true;

    const launch = () => {
      if (!shouldKeepListeningRef.current) {
        return;
      }
      const rec = new Ctor();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = resolveSpeechLang(langMode);

      rec.onresult = (event) => {
        let interim = "";
        let finalized = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const piece = event.results[i][0]?.transcript || "";
          if (event.results[i].isFinal) {
            finalized += `${piece.trim()} `;
          } else {
            interim += piece;
          }
        }
        if (finalized) {
          setTranscript((prev) =>
            prev ? `${prev}\n${finalized.trim()}` : finalized.trim()
          );
        }
        setInterimText(interim);
      };

      rec.onerror = (event) => {
        if (
          event.error === "network" ||
          event.error === "service-not-allowed"
        ) {
          shouldKeepListeningRef.current = false;
          rec.onend = null;
          rec.abort();
          setIsRecording(false);
          void startMediaRecorderCapture(false);
          return;
        }
        if (event.error === "not-allowed") {
          setError("Microphone permission denied.");
          shouldKeepListeningRef.current = false;
          setIsRecording(false);
        }
      };

      rec.onend = () => {
        if (shouldKeepListeningRef.current) {
          setTimeout(launch, 300);
        } else {
          setIsRecording(false);
        }
      };

      recRef.current = rec;
      try {
        rec.start();
        setIsRecording(true);
      } catch {
        void startMediaRecorderCapture(false);
      }
    };

    launch();
  }, [captureSource, langMode, startMediaRecorderCapture]);

  useEffect(() => {
    return () => {
      shouldKeepListeningRef.current = false;
      if (recRef.current) {
        try {
          recRef.current.onend = null;
          recRef.current.abort();
        } catch {
          // ignore
        }
        recRef.current = null;
      }
      cleanupMediaStreams();
    };
  }, [cleanupMediaStreams]);

  if (!open) {
    return null;
  }

  const handleSummarize = async () => {
    stopCapture();
    const combined = `${transcript} ${interimText}`.trim();
    if (combined.length < 15) {
      setError("Capture or paste a bit more content before summarizing.");
      return;
    }

    setIsSummarizing(true);
    setError(null);
    try {
      const res = await fetch("/api/meeting/summarize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          transcript: combined,
          modeLabel,
          memories,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to summarize.");
      }
      setSummary(data);
      if (Array.isArray(data.savedMemories)) {
        onSavedToMemory(data.savedMemories, data);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Summarization error.");
    } finally {
      setIsSummarizing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-2 sm:p-3 backdrop-blur-md">
      <div className="relative flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#ff3046]/40 bg-[#08080f] shadow-[0_0_50px_rgba(255,48,70,0.25)]">
        <div className="flex items-center justify-between gap-2 border-b border-white/10 px-3.5 py-3 sm:px-5 sm:py-3.5">
          <div className="flex items-center gap-2.5">
            <span
              className={`h-2.5 w-2.5 rounded-full ${
                isRecording
                  ? "bg-[#ff3046] animate-ping"
                  : "bg-[#00e5ff]"
              }`}
            />
            <h2 className="font-[family-name:var(--font-orbitron)] text-sm font-bold tracking-wider text-white">
              MEETING &amp; CALL CAPTURE MODE
            </h2>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCapture();
              onClose();
            }}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-3.5 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/60 p-1">
              {(["Lecture", "Meeting", "Call"] as const).map((label) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => setModeLabel(label)}
                  className={`rounded-full px-3 py-1 text-xs font-mono transition cursor-pointer ${
                    modeLabel === label
                      ? "bg-[#ff3046]/25 text-white border border-[#ff3046]/50"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 rounded-full border border-white/10 bg-black/60 p-1">
              <button
                type="button"
                disabled={isRecording}
                onClick={() => setCaptureSource("mic")}
                className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-mono transition cursor-pointer disabled:opacity-50 ${
                  captureSource === "mic"
                    ? "bg-[#00e5ff]/20 text-[#00e5ff] border border-[#00e5ff]/45"
                    : "text-zinc-400 hover:text-white"
                }`}
              >
                <Mic className="h-3 w-3" />
                <span>Mic</span>
              </button>
              {supportsDisplayMedia && (
                <button
                  type="button"
                  disabled={isRecording}
                  onClick={() => setCaptureSource("tab_and_mic")}
                  className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-mono transition cursor-pointer disabled:opacity-50 ${
                    captureSource === "tab_and_mic"
                      ? "bg-[#00e5ff]/20 text-[#00e5ff] border border-[#00e5ff]/45"
                      : "text-zinc-400 hover:text-white"
                  }`}
                >
                  <MonitorSpeaker className="h-3 w-3" />
                  <span>Meet Tab + Mic</span>
                </button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {isRecording ? (
                <button
                  type="button"
                  onClick={stopCapture}
                  className="flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-400/15 px-3.5 py-1.5 text-xs font-mono text-amber-300 cursor-pointer"
                >
                  <Pause className="h-3.5 w-3.5" />
                  Pause Capture
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isTranscribingAudio}
                  onClick={startCapture}
                  className="flex items-center gap-1.5 rounded-full border border-[#ff3046]/60 bg-[#ff3046]/20 px-3.5 py-1.5 text-xs font-mono text-white hover:bg-[#ff3046]/35 disabled:opacity-50 cursor-pointer"
                >
                  {isTranscribingAudio ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : transcript ? (
                    <Play className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  {isTranscribingAudio
                    ? "Transcribing..."
                    : transcript
                      ? "Resume Listening"
                      : "Start Listening"}
                </button>
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-mono uppercase tracking-wider text-[#00e5ff]">
              Live Speaker &amp; Meeting Transcript (editable)
            </label>
            <textarea
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              rows={6}
              placeholder="Use 'Meet Tab + Mic' on laptop to capture Google Meet/Zoom tab audio, or use 'Mic' on phone/laptop..."
              className="w-full rounded-xl border border-white/15 bg-black/70 p-3 text-sm text-zinc-200 placeholder:text-zinc-600 focus:border-[#00e5ff]/60 focus:outline-none"
            />
            {interimText && (
              <p className="text-xs font-mono text-[#ff3046] italic">
                Hearing: {interimText}
              </p>
            )}
          </div>

          {error && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {summary && (
            <div className="space-y-3 rounded-xl border border-[#00e5ff]/35 bg-[#051017]/80 p-4 text-sm">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-white">{summary.title}</h3>
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-mono text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  Saved to Memory
                </span>
              </div>
              <p className="text-zinc-300 leading-relaxed">{summary.summary}</p>

              {summary.actionItems.length > 0 && (
                <div>
                  <h4 className="text-xs font-mono uppercase tracking-wider text-[#ff3046] mb-1">
                    Action Items
                  </h4>
                  <ul className="list-disc pl-5 space-y-1 text-zinc-200 text-xs">
                    {summary.actionItems.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {summary.keyDecisions.length > 0 && (
                <div>
                  <h4 className="text-xs font-mono uppercase tracking-wider text-[#00e5ff] mb-1">
                    Key Takeaways
                  </h4>
                  <ul className="list-disc pl-5 space-y-1 text-zinc-300 text-xs">
                    {summary.keyDecisions.map((item, i) => (
                      <li key={i}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 bg-black/60 px-3.5 py-3 sm:px-5">
          <button
            type="button"
            onClick={() => {
              setTranscript("");
              setSummary(null);
              setError(null);
              if (typeof window !== "undefined") {
                window.localStorage.removeItem("ultron_meeting_draft_v1");
              }
            }}
            className="min-h-[40px] px-2 text-xs font-mono text-zinc-400 hover:text-white cursor-pointer"
          >
            Clear
          </button>
          <button
            type="button"
            disabled={isSummarizing || isTranscribingAudio}
            onClick={handleSummarize}
            className="flex min-h-[40px] items-center gap-2 rounded-xl bg-[#ff3046] px-4 py-2 text-xs font-semibold text-white shadow-[0_0_20px_rgba(255,48,70,0.4)] hover:bg-[#ff475b] disabled:opacity-50 cursor-pointer"
          >
            {isSummarizing ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            <span>
              {isSummarizing
                ? "Summarizing..."
                : "Finish, Summarize & Save to Memory"}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}

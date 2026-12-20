"use client";

import {
  Mic,
  MicOff,
  Radio,
  Send,
  Settings2,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useState } from "react";
import type { TtsProviderPreference } from "@/lib/client/voice/tts-providers";
import type { VoiceEngineSnapshot, VoiceSettings } from "@/lib/client/voice/types";
import { VOICE_PROVIDER_REGISTRY } from "@/lib/voice/provider-registry";

export function VoiceStatusBar(props: {
  snapshot: VoiceEngineSnapshot;
  reducedMotion: boolean;
  onStartContinuous: () => void;
  onEndConversation: () => void;
  onStopSpeaking: () => void;
  onUpdateSettings: (patch: Partial<VoiceSettings>) => void;
  onAuditionVoice?: (
    scriptType?: "primary" | "warning" | "introduction",
    candidateId?: string | null
  ) => void;
  onRefreshProviders?: () => void;
}) {
  const {
    snapshot,
    reducedMotion,
    onStartContinuous,
    onEndConversation,
    onStopSpeaking,
    onUpdateSettings,
    onAuditionVoice,
    onRefreshProviders,
  } = props;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [auditionScript, setAuditionScript] = useState<
    "primary" | "warning" | "introduction"
  >("primary");

  const isListening = snapshot.state === "LISTENING";
  const isSpeaking = snapshot.state === "SPEAKING";
  const isProcessing = snapshot.state === "PROCESSING";
  const isRequesting = snapshot.state === "REQUESTING_PERMISSION";

  return (
    <div className="mt-3 space-y-2">
      <div className="flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() =>
            onUpdateSettings({ speechEnabled: !snapshot.settings.speechEnabled })
          }
          disabled={!snapshot.capabilities.synthesisSupported}
          title={
            snapshot.capabilities.synthesisSupported
              ? "Toggle browser speech output"
              : "Browser speechSynthesis is unavailable"
          }
          className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-mono transition cursor-pointer disabled:opacity-40 ${
            !snapshot.settings.speechEnabled
              ? "border-amber-400/50 bg-amber-400/15 text-amber-200"
              : "border-[#00e5ff]/35 bg-[#00e5ff]/10 text-[#00e5ff]"
          }`}
        >
          {snapshot.settings.speechEnabled ? (
            <Volume2 className="h-3.5 w-3.5" />
          ) : (
            <VolumeX className="h-3.5 w-3.5" />
          )}
          <span>
            {snapshot.settings.speechEnabled ? "Voice Output ON" : "Voice Output OFF"}
          </span>
        </button>

        {!snapshot.continuousActive ? (
          <button
            type="button"
            onClick={onStartContinuous}
            disabled={!snapshot.capabilities.recognitionSupported || isRequesting}
            title={
              snapshot.capabilities.recognitionSupported
                ? "Start explicit continuous voice conversation"
                : "SpeechRecognition is not supported in this browser; text chat works normally"
            }
            className="flex items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-3 py-1.5 text-xs font-mono text-zinc-300 hover:border-[#00e5ff]/45 hover:text-white transition cursor-pointer disabled:opacity-40"
          >
            <Radio className="h-3.5 w-3.5 text-[#00e5ff]" />
            <span>Continuous Voice</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={onEndConversation}
            className="flex items-center gap-1.5 rounded-full border border-rose-500/60 bg-rose-500/20 px-3.5 py-1.5 text-xs font-mono font-semibold text-rose-200 hover:bg-rose-500/30 cursor-pointer"
          >
            <MicOff className="h-3.5 w-3.5" />
            <span>End Conversation</span>
          </button>
        )}

        {isSpeaking && (
          <button
            type="button"
            onClick={onStopSpeaking}
            className="flex items-center gap-1.5 rounded-full border border-amber-400/50 bg-amber-400/15 px-3 py-1.5 text-xs font-mono text-amber-200 hover:bg-amber-400/25 cursor-pointer"
          >
            <Square className="h-3 w-3 fill-current" />
            <span>Stop Speaking</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => {
            const next = !settingsOpen;
            setSettingsOpen(next);
            if (next) {
              onRefreshProviders?.();
            }
          }}
          aria-expanded={settingsOpen}
          aria-label="Voice Settings"
          className="flex items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-3 py-1.5 text-xs font-mono text-zinc-300 hover:text-white cursor-pointer"
        >
          <Settings2 className="h-3.5 w-3.5" />
          <span>Voice Settings</span>
        </button>
      </div>

      {/* Active state / microphone indicator */}
      {(snapshot.continuousActive ||
        isListening ||
        isSpeaking ||
        isProcessing ||
        isRequesting ||
        snapshot.error ||
        !snapshot.capabilities.recognitionSupported) && (
        <div className="flex flex-wrap items-center justify-center gap-2 text-center font-mono text-[11px]">
          {isListening && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#ff3046]/50 bg-[#ff3046]/15 px-2.5 py-0.5 text-rose-200">
              <span
                className={`h-2 w-2 rounded-full bg-[#ff3046] ${
                  reducedMotion ? "" : "animate-pulse"
                }`}
              />
              MIC ACTIVE &bull;{" "}
              {snapshot.continuousActive ? "CONTINUOUS LISTENING" : "PUSH-TO-TALK"}
            </span>
          )}
          {isRequesting && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2.5 py-0.5 text-[#00e5ff]">
              Requesting microphone permission...
            </span>
          )}
          {isProcessing && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2.5 py-0.5 text-[#00e5ff]">
              Processing voice instruction...
            </span>
          )}
          {isSpeaking && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-0.5 text-emerald-300">
              ULTRON Speaking (
              {snapshot.activeTtsProvider === "kokoro_local"
                ? "Kokoro Neural"
                : snapshot.activeTtsProvider === "kokoro_web"
                  ? "Kokoro Browser ONNX"
                  : snapshot.activeTtsProvider === "piper_local"
                    ? "Piper Local"
                    : snapshot.activeTtsProvider === "elevenlabs"
                      ? "ElevenLabs"
                      : snapshot.activeTtsProvider === "browser_native"
                        ? "Browser Speech"
                        : "Unavailable"}
              )
            </span>
          )}
          {!snapshot.capabilities.recognitionSupported && (
            <span className="text-zinc-400">
              Browser speech recognition unavailable — text chat fully operational.
            </span>
          )}
          {snapshot.error && (
            <span className="text-amber-300">{snapshot.error}</span>
          )}
        </div>
      )}

      {/* Voice Settings Panel */}
      {settingsOpen && (
        <div className="mx-auto max-w-xl rounded-2xl border border-white/15 bg-black/80 p-3.5 text-xs font-mono text-zinc-300">
          <div className="flex items-center justify-between border-b border-white/10 pb-2">
            <span className="font-semibold text-white">
              ULTRON Voice Settings (₹0/month)
            </span>
            <button
              type="button"
              onClick={() => setSettingsOpen(false)}
              aria-label="Close voice settings"
              className="text-zinc-400 hover:text-white cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-2.5 rounded-xl border border-white/10 bg-[#090910] px-3 py-2 text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-zinc-400">
                Active Voice:{" "}
                <span className="text-[#00e5ff]">
                  {snapshot.activeTtsVoiceLabel}
                </span>
              </span>
              <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] text-zinc-300">
                {snapshot.activeTtsProvider === "kokoro_local"
                  ? "Kokoro ONNX (Local)"
                  : snapshot.activeTtsProvider === "kokoro_web"
                    ? "Kokoro ONNX (Browser WASM)"
                    : snapshot.activeTtsProvider === "piper_local"
                      ? "Piper TTS (Local)"
                      : snapshot.activeTtsProvider === "elevenlabs"
                        ? "ElevenLabs (Free Quota)"
                        : snapshot.activeTtsProvider === "browser_native"
                          ? "Browser Speech Synthesis"
                          : "Unavailable"}
              </span>
            </div>
            {snapshot.ttsAvailabilityReason && (
              <p className="mt-1 text-[10px] text-amber-300/90">
                {snapshot.ttsAvailabilityReason}
              </p>
            )}
            {snapshot.activeTtsProvider &&
              snapshot.activeTtsProvider !== "browser_fallback" && (
                <p className="mt-1 text-[10px] text-zinc-400">
                  {VOICE_PROVIDER_REGISTRY[snapshot.activeTtsProvider].licensingNotice}
                </p>
              )}
          </div>

          <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-zinc-400">Assistant TTS Provider</span>
              <select
                value={snapshot.settings.ttsProviderPreference}
                onChange={(e) =>
                  onUpdateSettings({
                    ttsProviderPreference: e.target.value as TtsProviderPreference,
                  })
                }
                className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1.5 text-xs text-zinc-200"
              >
                <option value="auto">Auto (Best Available)</option>
                {snapshot.ttsProviders
                  .filter((p) => p.provider !== "browser_fallback")
                  .map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label} {p.available ? "" : "(Unavailable)"}
                    </option>
                  ))}
              </select>
            </label>

            {(snapshot.settings.ttsProviderPreference === "elevenlabs" ||
              snapshot.activeTtsProvider === "elevenlabs") && (
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-zinc-400">
                  ElevenLabs Assistant Voice
                </span>
                <select
                  value={
                    snapshot.settings.elevenlabsVoiceId ||
                    VOICE_PROVIDER_REGISTRY.elevenlabs.defaultVoiceId
                  }
                  onChange={(e) =>
                    onUpdateSettings({ elevenlabsVoiceId: e.target.value })
                  }
                  className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1.5 text-xs text-zinc-200"
                >
                  {VOICE_PROVIDER_REGISTRY.elevenlabs.voices.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            {(snapshot.settings.ttsProviderPreference === "browser_native" ||
              snapshot.activeTtsProvider === "browser_native") &&
              snapshot.voices.length > 0 && (
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-zinc-400">
                    Browser Voice
                  </span>
                  <select
                    value={snapshot.settings.voiceURI || ""}
                    onChange={(e) =>
                      onUpdateSettings({ voiceURI: e.target.value || null })
                    }
                    className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1.5 text-xs text-zinc-200"
                  >
                    <option value="">System Default (Male Preferred)</option>
                    {snapshot.voices.map((bv) => (
                      <option key={bv.voiceURI} value={bv.voiceURI}>
                        {bv.name} ({bv.lang})
                      </option>
                    ))}
                  </select>
                </label>
              )}

            {snapshot.kokoroVoices.length > 0 && (
              <label className="flex flex-col gap-1">
                <span className="text-[11px] text-zinc-400">
                  Kokoro Voice (Male)
                </span>
                <select
                  value={snapshot.settings.kokoroVoiceId || "am_michael"}
                  onChange={(e) =>
                    onUpdateSettings({ kokoroVoiceId: e.target.value })
                  }
                  className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1.5 text-xs text-zinc-200"
                >
                  {snapshot.kokoroVoices.map((kv) => (
                    <option key={kv.id} value={kv.id}>
                      {kv.label}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-zinc-400">
                Speech Rate ({snapshot.settings.rate.toFixed(2)}x)
              </span>
              <input
                type="range"
                min="0.7"
                max="1.3"
                step="0.05"
                value={snapshot.settings.rate}
                onChange={(e) =>
                  onUpdateSettings({ rate: Number(e.target.value) })
                }
                className="accent-[#00e5ff]"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-zinc-400">
                Volume ({Math.round(snapshot.settings.volume * 100)}%)
              </span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.05"
                value={snapshot.settings.volume}
                onChange={(e) =>
                  onUpdateSettings({ volume: Number(e.target.value) })
                }
                className="accent-[#00e5ff]"
              />
            </label>

            <label className="flex items-center gap-2 pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={snapshot.settings.interruptOnSpeech}
                onChange={(e) =>
                  onUpdateSettings({ interruptOnSpeech: e.target.checked })
                }
                className="accent-[#00e5ff]"
              />
              <span className="text-[11px] text-zinc-300">
                Allow barge-in interruption (best-effort)
              </span>
            </label>
            <label className="flex items-center gap-2 pt-4 cursor-pointer">
              <input
                type="checkbox"
                checked={snapshot.settings.audioMastering}
                onChange={(e) =>
                  onUpdateSettings({ audioMastering: e.target.checked })
                }
                className="accent-[#00e5ff]"
              />
              <span className="text-[11px] text-zinc-300">
                Subtle voice mastering (warmth &amp; leveling)
              </span>
            </label>
          </div>

          {snapshot.piperCandidates.length > 0 && (
            <div className="mt-3 border-t border-white/10 pt-2.5">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-zinc-200">
                  Local British Male Voice Candidates
                </span>
                <div className="flex items-center gap-1 text-[10px]">
                  {(
                    [
                      ["primary", "Normal"],
                      ["warning", "Warning"],
                      ["introduction", "Intro"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setAuditionScript(key)}
                      className={`rounded px-2 py-0.5 cursor-pointer border ${
                        auditionScript === key
                          ? "border-[#00e5ff]/60 bg-[#00e5ff]/15 text-[#00e5ff]"
                          : "border-white/10 text-zinc-400 hover:text-zinc-200"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                {snapshot.piperCandidates.map((cand) => {
                  const isSelected =
                    (snapshot.settings.piperCandidateId ||
                      "northern_english_male") === cand.id;
                  return (
                    <div
                      key={cand.id}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${
                        isSelected
                          ? "border-[#00e5ff]/50 bg-[#00e5ff]/10"
                          : "border-white/10 bg-black/40"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-zinc-100 truncate">
                          {cand.label}
                        </div>
                        <div className="text-[10px] text-zinc-400">
                          {cand.accent} &bull; {cand.license}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {onAuditionVoice && (
                          <button
                            type="button"
                            disabled={!cand.available}
                            onClick={() => onAuditionVoice(auditionScript, cand.id)}
                            className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-200 hover:bg-white/10 cursor-pointer disabled:opacity-40"
                          >
                            Audition
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={!cand.available || isSelected}
                          onClick={() =>
                            onUpdateSettings({ piperCandidateId: cand.id })
                          }
                          className={`rounded px-2 py-0.5 text-[10px] cursor-pointer disabled:cursor-default ${
                            isSelected
                              ? "border border-[#00e5ff]/50 bg-[#00e5ff]/20 text-[#00e5ff]"
                              : "border border-white/15 bg-black/60 text-zinc-300 hover:text-white disabled:opacity-40"
                          }`}
                        >
                          {isSelected ? "Active" : "Select"}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {onAuditionVoice && (
            <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/10 pt-2.5">
              <button
                type="button"
                onClick={() => onAuditionVoice("primary")}
                disabled={!snapshot.capabilities.synthesisSupported}
                className="rounded-lg border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3 py-1 text-[11px] text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer disabled:opacity-40"
              >
                Audition Active Voice
              </button>
              <button
                type="button"
                onClick={() => onAuditionVoice("warning")}
                disabled={!snapshot.capabilities.synthesisSupported}
                className="rounded-lg border border-white/15 bg-white/5 px-3 py-1 text-[11px] text-zinc-200 hover:bg-white/10 cursor-pointer disabled:opacity-40"
              >
                Audition Warning
              </button>
              <button
                type="button"
                onClick={() => onAuditionVoice("introduction")}
                disabled={!snapshot.capabilities.synthesisSupported}
                className="rounded-lg border border-white/15 bg-white/5 px-3 py-1 text-[11px] text-zinc-200 hover:bg-white/10 cursor-pointer disabled:opacity-40"
              >
                Audition Intro
              </button>
            </div>
          )}

          <p className="mt-3 text-[10px] leading-relaxed text-zinc-500">
            Privacy notice: Browser SpeechRecognition may process audio via your
            browser vendor&apos;s speech service and require internet access. ULTRON
            never records, stores, or uploads raw microphone audio to ULTRON servers.
          </p>
        </div>
      )}
    </div>
  );
}

export function PushToTalkComposerControls(props: {
  snapshot: VoiceEngineSnapshot;
  isBusy: boolean;
  onStartPtt: () => void;
  onStopPtt: () => void;
  onCancelPtt: () => void;
  onDraftChange: (text: string) => void;
  onSubmitDraft: () => void;
}) {
  const {
    snapshot,
    isBusy,
    onStartPtt,
    onStopPtt,
    onCancelPtt,
    onDraftChange,
    onSubmitDraft,
  } = props;

  const isPttListening =
    snapshot.state === "LISTENING" && !snapshot.continuousActive;
  const hasDraft =
    !snapshot.continuousActive &&
    (Boolean(snapshot.draftTranscript) || Boolean(snapshot.interimTranscript));

  return (
    <div className="space-y-2">
      {hasDraft && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#00e5ff]/30 bg-[#00e5ff]/5 px-3 py-2 text-xs font-mono">
          <span className="text-[10px] uppercase text-[#00e5ff]">
            {isPttListening ? "Listening:" : "Captured:"}
          </span>
          {isPttListening ? (
            <span className="flex-1 text-zinc-200">
              {snapshot.draftTranscript}{" "}
              <span className="text-zinc-400 italic">
                {snapshot.interimTranscript}
              </span>
            </span>
          ) : (
            <input
              type="text"
              value={snapshot.draftTranscript}
              onChange={(e) => onDraftChange(e.target.value)}
              aria-label="Edit recognized voice instruction"
              className="flex-1 min-w-[160px] rounded border border-white/15 bg-black/60 px-2 py-1 text-xs text-white focus:outline-none"
            />
          )}
          <button
            type="button"
            onClick={onCancelPtt}
            className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2 py-1 text-[11px] text-zinc-300 hover:bg-white/10 cursor-pointer"
          >
            <X className="h-3 w-3" />
            <span>Cancel</span>
          </button>
          {!isPttListening && snapshot.draftTranscript.trim() && (
            <button
              type="button"
              onClick={onSubmitDraft}
              disabled={isBusy}
              className="inline-flex items-center gap-1 rounded-lg bg-[#00e5ff]/20 border border-[#00e5ff]/40 px-2.5 py-1 text-[11px] text-[#00e5ff] hover:bg-[#00e5ff]/30 disabled:opacity-40 cursor-pointer"
            >
              <Send className="h-3 w-3" />
              <span>Submit Voice</span>
            </button>
          )}
        </div>
      )}

      <div className="flex items-center">
        <button
          type="button"
          onClick={isPttListening ? onStopPtt : onStartPtt}
          disabled={!snapshot.capabilities.recognitionSupported || isBusy}
          aria-label={isPttListening ? "Stop Push-to-Talk" : "Start Push-to-Talk"}
          title={
            !snapshot.capabilities.recognitionSupported
              ? "Speech recognition unsupported in this browser"
              : isPttListening
                ? "Stop listening"
                : "Push-to-Talk microphone"
          }
          className={`flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-mono transition cursor-pointer disabled:opacity-40 ${
            isPttListening
              ? "border-[#ff3046] bg-[#ff3046]/25 text-white"
              : "border-white/15 bg-white/5 text-zinc-200 hover:border-[#00e5ff]/45 hover:text-white"
          }`}
        >
          {isPttListening ? (
            <>
              <Square className="h-3.5 w-3.5 fill-current text-[#ff3046]" />
              <span className="hidden sm:inline">Stop</span>
            </>
          ) : (
            <>
              <Mic className="h-3.5 w-3.5 text-[#00e5ff]" />
              <span className="hidden sm:inline">Talk</span>
            </>
          )}
        </button>
      </div>
    </div>
  );
}

"use client";

import {
  Activity,
  Hand,
  Mic,
  MicOff,
  Minimize2,
  Maximize2,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  DEFAULT_VOIP_SNAPSHOT,
  getSharedVoipClient,
  type VoipClientSnapshot,
} from "@/lib/client/voip/call-client";

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function GlobalVoipCallConsole() {
  const [snap, setSnap] = useState<VoipClientSnapshot>(DEFAULT_VOIP_SNAPSHOT);
  const [minimized, setMinimized] = useState(false);

  useEffect(() => {
    const client = getSharedVoipClient();
    const unsub = client.subscribe(setSnap);
    void client.connect();
    return () => {
      unsub();
    };
  }, []);

  const isCallVisible =
    snap.callState === "ringing" ||
    snap.callState === "connecting" ||
    snap.callState === "connected" ||
    snap.callState === "reconnecting";

  if (!isCallVisible) {
    return null;
  }

  const client = getSharedVoipClient();
  const isRinging = snap.callState === "ringing";
  const bars =
    snap.remoteBars.length > 0
      ? snap.remoteBars
      : Array.from({ length: 16 }, () => 0);

  return (
    <div
      role="dialog"
      aria-label="ULTRON Voice Call Console"
      className="fixed bottom-4 right-4 z-50 w-[min(92vw,380px)] rounded-2xl border bg-[#050912]/95 p-4 shadow-2xl backdrop-blur-xl"
      style={{
        borderColor: isRinging
          ? "rgba(245, 158, 11, 0.7)"
          : "var(--hud-border)",
        boxShadow: "0 0 36px rgba(var(--hud-accent-rgb), 0.24)",
      }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-white/10 pb-2.5">
        <div className="flex items-center gap-2">
          <span
            className={`flex h-8 w-8 items-center justify-center rounded-full border ${
              isRinging
                ? "border-amber-400/70 bg-amber-500/20 text-amber-300 animate-pulse"
                : "border-[var(--hud-accent)]/60 bg-[var(--hud-accent)]/15 text-[var(--hud-accent)]"
            }`}
          >
            {isRinging ? (
              <PhoneIncoming className="h-4 w-4" />
            ) : (
              <PhoneCall className="h-4 w-4" />
            )}
          </span>
          <div>
            <p className="font-mono text-xs font-semibold tracking-wider text-white">
              ULTRON // VOICE LINK
            </p>
            <p className="font-mono text-[10px] uppercase tracking-widest text-zinc-400">
              {snap.callState}
              {snap.callState === "connected"
                ? ` • ${formatDuration(snap.callDurationSec)}`
                : ""}
              {snap.rttMs !== null ? ` • ${snap.rttMs}ms (${snap.connectionQuality})` : ""}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMinimized((v) => !v)}
          aria-label={minimized ? "Expand call console" : "Minimize call console"}
          className="rounded-lg border border-white/10 p-1.5 text-zinc-400 hover:text-white cursor-pointer"
        >
          {minimized ? (
            <Maximize2 className="h-3.5 w-3.5" />
          ) : (
            <Minimize2 className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {!minimized && (
        <div className="mt-3 space-y-3">
          {snap.activeCall?.reason && (
            <p className="font-mono text-xs text-zinc-300">
              {snap.activeCall.reason}
            </p>
          )}

          {/* Live Audio Waveform */}
          <div className="flex h-10 items-center justify-center gap-1 rounded-xl border border-white/10 bg-black/50 px-3">
            {bars.map((v, i) => (
              <span
                key={i}
                className="w-1 rounded-full transition-all duration-75"
                style={{
                  height: `${Math.max(4, Math.round(v * 30))}px`,
                  backgroundColor:
                    v > 0.02 ? "var(--hud-accent)" : "rgba(255,255,255,0.16)",
                }}
              />
            ))}
          </div>

          {snap.lastTranscript && (
            <div className="max-h-24 space-y-1 overflow-y-auto rounded-xl border border-white/10 bg-black/40 p-2 font-mono text-[11px]">
              {snap.lastTranscript.transcript && (
                <p className="text-zinc-300">
                  <span className="text-zinc-500">YOU:</span>{" "}
                  {snap.lastTranscript.transcript}
                </p>
              )}
              {snap.lastTranscript.reply && (
                <p className="text-[var(--hud-accent)]">
                  <span className="text-zinc-500">ULTRON:</span>{" "}
                  {snap.lastTranscript.reply}
                </p>
              )}
            </div>
          )}

          {snap.lastError && (
            <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 font-mono text-[11px] text-rose-200">
              {snap.lastError}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {isRinging ? (
              <>
                <button
                  type="button"
                  onClick={() => void client.answerIncomingCall()}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-2 font-mono text-xs font-semibold text-black hover:bg-emerald-400 cursor-pointer"
                >
                  <PhoneCall className="h-3.5 w-3.5" />
                  <span>Answer</span>
                </button>
                <button
                  type="button"
                  onClick={() => client.rejectIncomingCall()}
                  className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-rose-500/50 bg-rose-500/20 px-3 py-2 font-mono text-xs font-semibold text-rose-200 hover:bg-rose-500/30 cursor-pointer"
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                  <span>Decline</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => client.setMicMuted(!snap.micMuted)}
                  aria-label={snap.micMuted ? "Unmute microphone" : "Mute microphone"}
                  className={`flex items-center gap-1 rounded-xl border px-2.5 py-2 font-mono text-xs cursor-pointer ${
                    snap.micMuted
                      ? "border-rose-500/50 bg-rose-500/15 text-rose-200"
                      : "border-white/15 bg-white/5 text-zinc-200"
                  }`}
                >
                  {snap.micMuted ? (
                    <MicOff className="h-3.5 w-3.5" />
                  ) : (
                    <Mic className="h-3.5 w-3.5" />
                  )}
                  <span>{snap.micMuted ? "Muted" : "Mic"}</span>
                </button>

                <button
                  type="button"
                  onClick={() => client.setSpeakerEnabled(!snap.speakerEnabled)}
                  aria-label={snap.speakerEnabled ? "Mute speaker" : "Enable speaker"}
                  className="flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-2 font-mono text-xs text-zinc-200 cursor-pointer"
                >
                  {snap.speakerEnabled ? (
                    <Volume2 className="h-3.5 w-3.5" />
                  ) : (
                    <VolumeX className="h-3.5 w-3.5" />
                  )}
                </button>

                {snap.ultronSpeaking && (
                  <button
                    type="button"
                    onClick={() => client.interruptSpeaking()}
                    className="flex items-center gap-1 rounded-xl border border-amber-400/50 bg-amber-500/15 px-2.5 py-2 font-mono text-xs text-amber-200 cursor-pointer"
                  >
                    <Hand className="h-3.5 w-3.5" />
                    <span>Interrupt</span>
                  </button>
                )}

                {snap.audioPlaybackBlocked && (
                  <button
                    type="button"
                    onClick={() => void client.retryAudioPlayback()}
                    className="flex items-center gap-1 rounded-xl border border-cyan-400/50 bg-cyan-500/15 px-2.5 py-2 font-mono text-xs text-cyan-200 cursor-pointer"
                  >
                    <Activity className="h-3.5 w-3.5" />
                    <span>Enable Audio</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => client.hangUp()}
                  className="flex items-center gap-1 rounded-xl bg-rose-600 px-3 py-2 font-mono text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
                >
                  <PhoneOff className="h-3.5 w-3.5" />
                  <span>End</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

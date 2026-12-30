"use client";

import {
  Activity,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  RefreshCw,
  Server,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { UltronVoipClient, type VoipClientSnapshot } from "@/lib/client/voip/call-client";
import { useVoiceEngine } from "@/lib/client/voice/use-voice-engine";
import type { VoipServerStatus } from "@/lib/server/voip/types";

export function VoipCallPanel() {
  const [serverStatus, setServerStatus] = useState<VoipServerStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [callTranscript, setCallTranscript] = useState<
    Array<{ role: "user" | "assistant"; text: string }>
  >([]);

  const clientRef = useRef<UltronVoipClient | null>(null);
  const [snap, setSnap] = useState<VoipClientSnapshot>({
    wsConnected: false,
    callState: "idle",
    activeCall: null,
    micMuted: false,
    speakerEnabled: true,
    audioPlaybackBlocked: false,
    lastError: null,
    reconnectAttempts: 0,
    lastTranscript: null,
  });

  const noopSubmit = useCallback(() => undefined, []);
  const voice = useVoiceEngine({
    onSubmitTranscript: noopSubmit,
  });

  // Forward assistant voice preferences (never YouTube narration) when WS connects
  useEffect(() => {
    if (snap.wsConnected) {
      clientRef.current?.sendVoicePreferences({
        ttsProviderPreference: voice.snapshot.settings.ttsProviderPreference,
        kokoroVoiceId: voice.snapshot.settings.kokoroVoiceId,
        piperCandidateId: voice.snapshot.settings.piperCandidateId,
      });
    }
  }, [
    snap.wsConnected,
    voice.snapshot.settings.ttsProviderPreference,
    voice.snapshot.settings.kokoroVoiceId,
    voice.snapshot.settings.piperCandidateId,
  ]);

  // Append live WebRTC transcripts received from Linux host peer (no simultaneous SpeechRecognition!)
  useEffect(() => {
    const t = snap.lastTranscript;
    if (!t || (!t.transcript && !t.reply)) return;
    setCallTranscript((prev) => {
      const next = [...prev];
      if (t.transcript) next.push({ role: "user", text: t.transcript });
      if (t.reply) next.push({ role: "assistant", text: t.reply });
      return next.slice(-16);
    });
  }, [snap.lastTranscript]);

  const refreshServerStatus = useCallback(async () => {
    setLoadingStatus(true);
    try {
      const res = await fetch("/api/voip/status", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as VoipServerStatus;
        setServerStatus(data);
      }
    } catch {
      setServerStatus({
        online: false,
        laptopReachable: false,
        configured: false,
        reason: "Could not query /api/voip/status.",
      });
    } finally {
      setLoadingStatus(false);
    }
  }, []);

  useEffect(() => {
    const client = new UltronVoipClient();
    clientRef.current = client;
    const unsub = client.subscribe(setSnap);
    void refreshServerStatus();
    void client.connect();

    return () => {
      unsub();
      client.dispose();
      clientRef.current = null;
    };
  }, [refreshServerStatus]);

  // WebRTC handles two-way audio directly via RTP tracks without browser SpeechRecognition.

  const triggerTestIncomingRing = async () => {
    setActionError(null);
    try {
      const res = await fetch("/api/voip/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "ULTRON incoming check-in call" }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setActionError(data.error || "Could not trigger incoming call.");
      }
    } catch {
      setActionError("Failed to contact VoIP call endpoint.");
    }
  };

  const stateBadgeColor =
    snap.callState === "connected"
      ? "border-emerald-400/50 bg-emerald-500/15 text-emerald-300"
      : snap.callState === "ringing"
        ? "border-amber-400/60 bg-amber-500/20 text-amber-200 animate-pulse"
        : snap.callState === "connecting" || snap.callState === "reconnecting"
          ? "border-[#00e5ff]/50 bg-[#00e5ff]/15 text-[#00e5ff]"
          : snap.callState === "failed"
            ? "border-rose-400/50 bg-rose-500/15 text-rose-300"
            : "border-white/15 bg-white/5 text-zinc-300";

  return (
    <div className="space-y-4">
      <div className="rounded-3xl border border-[#00e5ff]/25 bg-[#06060b]/85 p-5 shadow-[0_0_50px_rgba(0,229,255,0.08)]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
          <div className="flex items-center gap-2.5">
            <PhoneCall className="h-5 w-5 text-[#00e5ff]" />
            <div>
              <h1 className="text-sm font-mono font-bold uppercase tracking-wider text-white">
                ULTRON Linux VoIP Calling (Phase 3)
              </h1>
              <p className="text-[11px] font-mono text-zinc-400">
                Two-Way &amp; Outbound WebRTC over Tailscale • ₹0/month • ULTRON Speaks First on Outbound Answer
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`rounded-full border px-3 py-1 text-[11px] font-mono uppercase ${stateBadgeColor}`}
            >
              {snap.callState}
            </span>
            <button
              type="button"
              onClick={() => void refreshServerStatus()}
              disabled={loadingStatus}
              className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-mono text-zinc-200 hover:border-[#00e5ff]/50 cursor-pointer"
            >
              <RefreshCw className={`h-3 w-3 ${loadingStatus ? "animate-spin" : ""}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-black/50 p-3 text-xs font-mono">
            <div className="flex items-center gap-2 text-zinc-300">
              <Server className="h-4 w-4 text-[#00e5ff]" />
              <span>Linux Laptop Server:</span>
              <span
                className={
                  serverStatus?.online ? "text-emerald-300 font-semibold" : "text-rose-300 font-semibold"
                }
              >
                {serverStatus?.online ? "ONLINE" : "OFFLINE"}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {serverStatus?.online
                ? `Clients: ${serverStatus.connectedClients ?? 0} • RAM: ${serverStatus.memoryRssMb ?? "-"} MB • Uptime: ${serverStatus.uptimeSec ?? 0}s`
                : serverStatus?.reason ||
                  "Laptop is shut down, sleeping, or Tailscale is disconnected."}
            </p>
          </div>

          <div className="rounded-2xl border border-white/10 bg-black/50 p-3 text-xs font-mono">
            <div className="flex items-center gap-2 text-zinc-300">
              <Activity className="h-4 w-4 text-[#ff3046]" />
              <span>Signaling WebSocket:</span>
              <span
                className={
                  snap.wsConnected ? "text-emerald-300 font-semibold" : "text-amber-300 font-semibold"
                }
              >
                {snap.wsConnected ? "CONNECTED" : "DISCONNECTED"}
              </span>
            </div>
            <p className="mt-1.5 text-[11px] text-zinc-400">
              {snap.lastError ||
                (snap.reconnectAttempts > 0
                  ? `Reconnecting (attempt ${snap.reconnectAttempts}/5)...`
                  : "Short-lived HMAC token auth active.")}
            </p>
          </div>
        </div>

        {snap.audioPlaybackBlocked && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/50 bg-amber-500/15 px-3 py-2 text-xs font-mono text-amber-100">
            <span>
              Browser blocked autoplay audio. Tap Enable Audio to hear ULTRON.
            </span>
            <button
              type="button"
              onClick={() => void clientRef.current?.retryAudioPlayback()}
              className="rounded-lg bg-amber-400 px-3 py-1 text-xs font-bold text-black hover:bg-amber-300 cursor-pointer"
            >
              Enable Audio
            </button>
          </div>
        )}

        {actionError && (
          <div className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs font-mono text-rose-200">
            {actionError}
          </div>
        )}

        {snap.callState === "ringing" && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-400/50 bg-amber-500/15 p-4">
            <div className="flex items-center gap-2.5 text-amber-100">
              <PhoneIncoming className="h-5 w-5 animate-bounce" />
              <div>
                <div className="text-sm font-semibold">Incoming Call from ULTRON</div>
                <div className="text-xs text-amber-200/80">
                  {snap.activeCall?.reason || "Two-way audio call"}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void clientRef.current?.answerIncomingCall()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 cursor-pointer"
              >
                <Phone className="h-4 w-4" />
                <span>Answer</span>
              </button>
              <button
                type="button"
                onClick={() => clientRef.current?.rejectIncomingCall()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500 cursor-pointer"
              >
                <PhoneOff className="h-4 w-4" />
                <span>Reject</span>
              </button>
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          {(snap.callState === "idle" ||
            snap.callState === "ended" ||
            snap.callState === "missed" ||
            snap.callState === "rejected" ||
            snap.callState === "failed") && (
            <>
              <button
                type="button"
                onClick={() => void clientRef.current?.startCallToUltron()}
                className="inline-flex items-center gap-2 rounded-xl bg-[#00e5ff] px-4 py-2 text-xs font-bold text-black hover:bg-[#33ecff] cursor-pointer"
              >
                <Phone className="h-4 w-4" />
                <span>Call ULTRON</span>
              </button>
              <button
                type="button"
                onClick={() => void triggerTestIncomingRing()}
                className="inline-flex items-center gap-2 rounded-xl border border-amber-400/45 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 cursor-pointer"
              >
                <PhoneIncoming className="h-4 w-4" />
                <span>Ring This Device (ULTRON → Android)</span>
              </button>
            </>
          )}

          {(snap.callState === "connecting" ||
            snap.callState === "connected" ||
            snap.callState === "reconnecting") && (
            <button
              type="button"
              onClick={() => clientRef.current?.hangUp()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#ff3046] px-4 py-2 text-xs font-bold text-white hover:bg-[#ff4d63] cursor-pointer"
            >
              <PhoneOff className="h-4 w-4" />
              <span>Hang Up</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => clientRef.current?.setMicMuted(!snap.micMuted)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-mono cursor-pointer ${
              snap.micMuted
                ? "border-rose-400/50 bg-rose-500/15 text-rose-200"
                : "border-white/15 bg-white/5 text-zinc-200"
            }`}
          >
            {snap.micMuted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            <span>{snap.micMuted ? "Mic Muted" : "Mic Active"}</span>
          </button>

          <button
            type="button"
            onClick={() => clientRef.current?.setSpeakerEnabled(!snap.speakerEnabled)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-mono cursor-pointer ${
              !snap.speakerEnabled
                ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
                : "border-white/15 bg-white/5 text-zinc-200"
            }`}
          >
            {snap.speakerEnabled ? (
              <Volume2 className="h-4 w-4" />
            ) : (
              <VolumeX className="h-4 w-4" />
            )}
            <span>{snap.speakerEnabled ? "Speaker On" : "Speaker Off"}</span>
          </button>
        </div>
      </div>

      {callTranscript.length > 0 && (
        <div className="rounded-2xl border border-white/10 bg-[#05050a]/90 p-4 space-y-2">
          <div className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
            Live Call Transcript
          </div>
          {callTranscript.map((item, idx) => (
            <div
              key={idx}
              className={`text-xs ${
                item.role === "user" ? "text-[#00e5ff]" : "text-zinc-200"
              }`}
            >
              <span className="font-mono font-bold mr-2">
                {item.role === "user" ? "YOU:" : "ULTRON:"}
              </span>
              <span>{item.text}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

"use client";

import { attachStreamAudioMeter, type ActiveAudioMeter } from "@/lib/client/voice/audio-meter";
import type { VoipCallSession, VoipCallState } from "@/lib/server/voip/types";

export type VoipConnectionQuality = "unknown" | "excellent" | "good" | "fair" | "poor";

export interface VoipClientSnapshot {
  wsConnected: boolean;
  callState: VoipCallState;
  activeCall: VoipCallSession | null;
  micMuted: boolean;
  speakerEnabled: boolean;
  audioPlaybackBlocked: boolean;
  lastError: string | null;
  reconnectAttempts: number;
  lastTranscript: { callId: string; transcript: string; reply: string } | null;
  micLevel: number;
  remoteLevel: number;
  remoteBars: number[];
  ultronSpeaking: boolean;
  rttMs: number | null;
  connectionQuality: VoipConnectionQuality;
  callDurationSec: number;
  callResult: string | null;
}

export const DEFAULT_VOIP_SNAPSHOT: VoipClientSnapshot = {
  wsConnected: false,
  callState: "idle",
  activeCall: null,
  micMuted: false,
  speakerEnabled: true,
  audioPlaybackBlocked: false,
  lastError: null,
  reconnectAttempts: 0,
  lastTranscript: null,
  micLevel: 0,
  remoteLevel: 0,
  remoteBars: [],
  ultronSpeaking: false,
  rttMs: null,
  connectionQuality: "unknown",
  callDurationSec: 0,
  callResult: null,
};

export function resolveRemoteAudioStream(
  streams: readonly MediaStream[] | undefined,
  track: MediaStreamTrack
): MediaStream {
  if (streams && streams.length > 0 && streams[0]) {
    return streams[0];
  }
  return new MediaStream([track]);
}

export class UltronVoipClient {
  private ws: WebSocket | null = null;
  private pc: RTCPeerConnection | null = null;
  private localStream: MediaStream | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private localMeter: ActiveAudioMeter | null = null;
  private remoteMeter: ActiveAudioMeter | null = null;
  private statsTimer: ReturnType<typeof setInterval> | null = null;
  private durationTimer: ReturnType<typeof setInterval> | null = null;
  private connectedAtMs: number | null = null;
  private bargeInHighFrames = 0;
  private listeners = new Set<(snap: VoipClientSnapshot) => void>();
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  private snapshot: VoipClientSnapshot = { ...DEFAULT_VOIP_SNAPSHOT };

  subscribe(fn: (snap: VoipClientSnapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.snapshot);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(patch: Partial<VoipClientSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const fn of this.listeners) {
      fn(this.snapshot);
    }
  }

  getSnapshot(): VoipClientSnapshot {
    return this.snapshot;
  }

  async connect(): Promise<boolean> {
    if (this.disposed) return false;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      return true;
    }

    try {
      const tokenRes = await fetch("/api/voip/token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ role: "android_client" }),
      });
      const data = (await tokenRes.json().catch(() => ({}))) as {
        token?: string;
        turnToken?: string;
        wsUrl?: string;
        iceServers?: RTCIceServer[];
        error?: string;
      };
      if (!tokenRes.ok || !data.token || !data.wsUrl) {
        this.emit({
          wsConnected: false,
          lastError: data.error || "Failed to obtain VoIP call token.",
        });
        return false;
      }

      const sep = data.wsUrl.includes("?") ? "&" : "?";
      const ws = new WebSocket(`${data.wsUrl}${sep}token=${encodeURIComponent(data.token)}`);
      this.ws = ws;

      return await new Promise<boolean>((resolve) => {
        const timeout = setTimeout(() => {
          resolve(false);
        }, 6000);

        ws.onopen = () => {
          clearTimeout(timeout);
          const wasReconnecting = this.snapshot.callState === "reconnecting";
          this.emit({
            wsConnected: true,
            lastError: null,
            reconnectAttempts: 0,
          });
          if (data.turnToken) {
            ws.send(
              JSON.stringify({
                type: "call.session_auth",
                turnToken: data.turnToken,
              })
            );
          }
          if (wasReconnecting && this.snapshot.activeCall) {
            ws.send(
              JSON.stringify({
                type: "call.reconnect",
                callId: this.snapshot.activeCall.callId,
              })
            );
          }
          resolve(true);
        };

        ws.onmessage = (evt) => {
          this.handleWsMessage(evt.data, data.iceServers || []);
        };

        ws.onerror = () => {
          clearTimeout(timeout);
          this.emit({
            wsConnected: false,
            lastError: "VoIP WebSocket connection failed.",
          });
          resolve(false);
        };

        ws.onclose = () => {
          this.ws = null;
          const active =
            this.snapshot.callState === "connected" ||
            this.snapshot.callState === "connecting" ||
            this.snapshot.callState === "reconnecting";
          this.emit({
            wsConnected: false,
            ...(active ? { callState: "reconnecting" } : {}),
          });
          if (!this.disposed && active) {
            this.scheduleReconnect();
          }
        };
      });
    } catch (err) {
      this.emit({
        wsConnected: false,
        lastError: err instanceof Error ? err.message : "VoIP connection error.",
      });
      return false;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer || this.disposed) return;
    const attempt = this.snapshot.reconnectAttempts + 1;
    if (attempt > 5) {
      this.emit({
        callState: "failed",
        lastError: "Call lost: could not reconnect to Linux VoIP server.",
      });
      this.cleanupMedia();
      return;
    }
    const delayMs = Math.min(8000, 1000 * 2 ** (attempt - 1));
    this.emit({ reconnectAttempts: attempt });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delayMs);
  }

  private async ensureAudioPeerConnection(
    iceServers: RTCIceServer[]
  ): Promise<RTCPeerConnection> {
    if (!this.localStream) {
      this.localStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !this.snapshot.micMuted;
      }
      this.localMeter?.stop();
      this.localMeter = attachStreamAudioMeter(this.localStream, (sample) => {
        if (this.disposed) return;
        const micLevel = this.snapshot.micMuted ? 0 : sample.rms;
        if (micLevel !== this.snapshot.micLevel) {
          this.emit({ micLevel });
        }
        if (
          this.snapshot.callState === "connected" &&
          this.snapshot.ultronSpeaking &&
          !this.snapshot.micMuted &&
          micLevel > 0.16
        ) {
          this.bargeInHighFrames += 1;
          if (this.bargeInHighFrames >= 8) {
            this.bargeInHighFrames = 0;
            this.interruptSpeaking();
          }
        } else {
          this.bargeInHighFrames = 0;
        }
      });
    }

    if (this.pc) return this.pc;

    const pc = new RTCPeerConnection({ iceServers });
    this.pc = pc;

    for (const track of this.localStream.getAudioTracks()) {
      pc.addTrack(track, this.localStream);
    }

    pc.onicecandidate = (e) => {
      if (e.candidate && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: "webrtc.ice", candidate: e.candidate }));
      }
    };

    pc.ontrack = (e) => {
      if (!this.remoteAudio && typeof Audio !== "undefined") {
        this.remoteAudio = new Audio();
        this.remoteAudio.autoplay = true;
        this.remoteAudio.setAttribute("playsinline", "true");
      }
      if (this.remoteAudio && e.track) {
        const stream = resolveRemoteAudioStream(e.streams, e.track);
        this.remoteAudio.srcObject = stream;
        this.remoteAudio.muted = !this.snapshot.speakerEnabled;
        this.remoteAudio.volume = 1;
        this.remoteMeter?.stop();
        this.remoteMeter = attachStreamAudioMeter(stream, (sample) => {
          if (this.disposed) return;
          const speaking = sample.rms > 0.02;
          this.emit({
            remoteLevel: sample.rms,
            remoteBars: sample.bars,
            ultronSpeaking: speaking,
          });
        });
        void (async () => {
          try {
            await this.remoteAudio?.play();
            if (this.snapshot.audioPlaybackBlocked) {
              this.emit({ audioPlaybackBlocked: false, lastError: null });
            }
          } catch {
            this.emit({
              audioPlaybackBlocked: true,
              lastError:
                "Audio playback was blocked by browser autoplay policy. Tap 'Enable Audio' to hear ULTRON.",
            });
          } finally {
            const callId = this.snapshot.activeCall?.callId;
            if (callId && this.ws?.readyState === WebSocket.OPEN) {
              this.ws.send(JSON.stringify({ type: "call.audio_ready", callId }));
            }
          }
        })();
      }
    };

    const syncWebRtcState = (rawState: string) => {
      if (this.disposed) return;
      if (rawState === "connected" || rawState === "completed") {
        if (this.snapshot.callState !== "connected") {
          this.connectedAtMs = this.connectedAtMs ?? Date.now();
          this.startTelemetry();
          this.emit({ callState: "connected", lastError: null, callResult: null });
        }
      } else if (rawState === "disconnected") {
        if (this.snapshot.callState === "connected") {
          this.emit({ callState: "reconnecting" });
          if (typeof pc.restartIce === "function") {
            pc.restartIce();
          }
        }
      } else if (rawState === "failed") {
        if (this.snapshot.callState !== "failed") {
          this.emit({
            callState: "failed",
            callResult: "failed",
            lastError: "WebRTC audio connection failed.",
          });
        }
      } else if (rawState === "closed") {
        if (
          this.snapshot.callState !== "ended" &&
          this.snapshot.callState !== "failed"
        ) {
          this.emit({ callState: "ended", callResult: "completed" });
        }
      }
    };

    pc.onconnectionstatechange = () => syncWebRtcState(pc.connectionState);
    pc.oniceconnectionstatechange = () => syncWebRtcState(pc.iceConnectionState);

    return pc;
  }

  private handleWsMessage(raw: unknown, iceServers: RTCIceServer[]): void {
    if (typeof raw !== "string") return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (msg.type === "session.ready") {
      const call = (msg.activeCall as VoipCallSession | null) ?? null;
      this.emit({
        activeCall: call,
        callState: call?.state ?? "idle",
      });
      return;
    }

    if (msg.type === "call.incoming" && msg.call) {
      const call = msg.call as VoipCallSession;
      if (
        this.snapshot.activeCall?.callId === call.callId &&
        ["ringing", "connecting", "connected", "reconnecting"].includes(
          this.snapshot.callState
        )
      ) {
        return;
      }
      this.emit({ activeCall: call, callState: "ringing", lastError: null });
      return;
    }

    if (msg.type === "call.state" && msg.call) {
      const call = msg.call as VoipCallSession;
      const pcConnected =
        this.pc?.connectionState === "connected" ||
        this.pc?.iceConnectionState === "connected" ||
        this.pc?.iceConnectionState === "completed";
      const nextUiState: VoipCallState =
        call.state === "connected" && this.pc && !pcConnected
          ? "connecting"
          : call.state;
      if (
        this.snapshot.callState !== nextUiState ||
        this.snapshot.activeCall?.callId !== call.callId
      ) {
        this.emit({ activeCall: call, callState: nextUiState });
      }
      if (
        call.state === "ended" ||
        call.state === "failed" ||
        call.state === "missed" ||
        call.state === "rejected"
      ) {
        this.cleanupMedia();
      }
      return;
    }

    if (msg.type === "call.error" && typeof msg.error === "string") {
      this.emit({ lastError: msg.error });
      return;
    }

    if (msg.type === "call.interrupted") {
      this.emit({
        ultronSpeaking: false,
        remoteLevel: 0,
        remoteBars: [],
      });
      return;
    }

    if (msg.type === "call.transcript") {
      this.emit({
        lastTranscript: {
          callId: String(msg.callId || ""),
          transcript: String(msg.transcript || ""),
          reply: String(msg.reply || ""),
        },
      });
      return;
    }

    if (msg.type === "call.auth_error") {
      this.emit({
        callState: "failed",
        lastError:
          String(msg.error || "").trim() ||
          "ULTRON Core authentication failed. Unlock ULTRON and reconnect.",
      });
      this.cleanupMedia();
      return;
    }

    if (msg.type === "webrtc.offer" && msg.sdp) {
      void (async () => {
        const pc = await this.ensureAudioPeerConnection(iceServers);
        await pc.setRemoteDescription(
          new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)
        );
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.ws?.send(JSON.stringify({ type: "webrtc.answer", sdp: answer }));
      })().catch((err) => {
        this.emit({
          callState: "failed",
          lastError: err instanceof Error ? err.message : "WebRTC offer failed.",
        });
      });
      return;
    }

    if (msg.type === "webrtc.answer" && msg.sdp && this.pc) {
      void this.pc.setRemoteDescription(
        new RTCSessionDescription(msg.sdp as RTCSessionDescriptionInit)
      );
      return;
    }

    if (msg.type === "webrtc.ice" && msg.candidate && this.pc) {
      void this.pc.addIceCandidate(
        new RTCIceCandidate(msg.candidate as RTCIceCandidateInit)
      );
    }
  }

  sendVoicePreferences(prefs: {
    ttsProviderPreference?: string;
    kokoroVoiceId?: string | null;
    piperCandidateId?: string | null;
  }): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "call.voice_prefs", prefs }));
    }
  }

  async startCallToUltron(): Promise<void> {
    this.emit({ callState: "connecting", lastError: null });
    const ok = await this.connect();
    if (!ok || !this.ws) {
      this.emit({
        callState: "failed",
        lastError: this.snapshot.lastError || "Linux VoIP server unreachable.",
      });
      return;
    }
    try {
      const pc = await this.ensureAudioPeerConnection([
        { urls: "stun:stun.l.google.com:19302" },
      ]);
      this.ws.send(JSON.stringify({ type: "call.initiate" }));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.ws.send(JSON.stringify({ type: "webrtc.offer", sdp: offer }));
    } catch (err) {
      this.emit({
        callState: "failed",
        lastError:
          err instanceof Error
            ? err.message
            : "Microphone permission is required for audio calling.",
      });
      this.cleanupMedia();
    }
  }

  async answerIncomingCall(): Promise<void> {
    const callId = this.snapshot.activeCall?.callId;
    if (!callId || !this.ws) return;
    this.emit({ callState: "connecting", lastError: null });
    try {
      const pc = await this.ensureAudioPeerConnection([
        { urls: "stun:stun.l.google.com:19302" },
      ]);
      this.ws.send(JSON.stringify({ type: "call.answer", callId }));
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this.ws.send(JSON.stringify({ type: "webrtc.offer", sdp: offer }));
    } catch (err) {
      this.emit({
        callState: "failed",
        lastError:
          err instanceof Error ? err.message : "Failed to answer call.",
      });
      this.cleanupMedia();
    }
  }

  rejectIncomingCall(): void {
    const callId = this.snapshot.activeCall?.callId;
    if (callId && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "call.reject", callId }));
    }
    this.emit({ callState: "rejected", callResult: "declined" });
    this.cleanupMedia();
  }

  hangUp(): void {
    const callId = this.snapshot.activeCall?.callId;
    if (callId && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "call.hangup", callId }));
    }
    this.emit({ callState: "ended", callResult: "completed" });
    this.cleanupMedia();
  }

  interruptSpeaking(): void {
    const callId = this.snapshot.activeCall?.callId;
    if (callId && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "call.barge_in", callId }));
    }
    this.emit({
      ultronSpeaking: false,
      remoteLevel: 0,
      remoteBars: [],
    });
  }

  private startTelemetry(): void {
    if (!this.durationTimer) {
      this.durationTimer = setInterval(() => {
        if (this.disposed || !this.connectedAtMs) return;
        this.emit({
          callDurationSec: Math.max(
            0,
            Math.round((Date.now() - this.connectedAtMs) / 1000)
          ),
        });
      }, 1000);
    }
    if (!this.statsTimer) {
      this.statsTimer = setInterval(() => {
        if (this.disposed || !this.pc || typeof this.pc.getStats !== "function") {
          return;
        }
        void this.pc
          .getStats()
          .then((stats) => {
            let rttMs: number | null = null;
            let packetsLost = 0;
            stats.forEach((report) => {
              if (
                report.type === "candidate-pair" &&
                report.state === "succeeded" &&
                typeof report.currentRoundTripTime === "number"
              ) {
                rttMs = Math.round(report.currentRoundTripTime * 1000);
              }
              if (
                report.type === "inbound-rtp" &&
                typeof report.packetsLost === "number"
              ) {
                packetsLost += report.packetsLost;
              }
            });
            const quality: VoipConnectionQuality =
              rttMs === null
                ? "unknown"
                : rttMs <= 80 && packetsLost < 5
                  ? "excellent"
                  : rttMs <= 160 && packetsLost < 15
                    ? "good"
                    : rttMs <= 300
                      ? "fair"
                      : "poor";
            this.emit({ rttMs, connectionQuality: quality });
          })
          .catch(() => undefined);
      }, 2000);
    }
  }

  setMicMuted(muted: boolean): void {
    this.emit({ micMuted: muted });
    if (this.localStream) {
      for (const track of this.localStream.getAudioTracks()) {
        track.enabled = !muted;
      }
    }
  }

  setSpeakerEnabled(enabled: boolean): void {
    this.emit({ speakerEnabled: enabled });
    if (this.remoteAudio) {
      this.remoteAudio.muted = !enabled;
    }
  }

  async retryAudioPlayback(): Promise<boolean> {
    if (!this.remoteAudio) return false;
    try {
      this.remoteAudio.muted = !this.snapshot.speakerEnabled;
      await this.remoteAudio.play();
      this.emit({ audioPlaybackBlocked: false, lastError: null });
      return true;
    } catch {
      this.emit({
        audioPlaybackBlocked: true,
        lastError:
          "Audio playback still blocked. Tap 'Enable Audio' again to allow sound.",
      });
      return false;
    }
  }

  private cleanupMedia(): void {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
    if (this.durationTimer) {
      clearInterval(this.durationTimer);
      this.durationTimer = null;
    }
    this.connectedAtMs = null;
    this.bargeInHighFrames = 0;
    this.localMeter?.stop();
    this.localMeter = null;
    this.remoteMeter?.stop();
    this.remoteMeter = null;
    if (this.pc) {
      this.pc.close();
      this.pc = null;
    }
    if (this.localStream) {
      for (const track of this.localStream.getTracks()) {
        track.stop();
      }
      this.localStream = null;
    }
    if (this.remoteAudio) {
      this.remoteAudio.srcObject = null;
    }
    this.emit({
      micLevel: 0,
      remoteLevel: 0,
      remoteBars: [],
      ultronSpeaking: false,
      rttMs: null,
      connectionQuality: "unknown",
    });
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupMedia();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.listeners.clear();
  }
}

let sharedVoipClient: UltronVoipClient | null = null;

export function getSharedVoipClient(): UltronVoipClient {
  if (!sharedVoipClient) {
    sharedVoipClient = new UltronVoipClient();
  }
  return sharedVoipClient;
}

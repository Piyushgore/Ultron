import { MediaStreamTrack, RTCPeerConnection, RtpHeader, RtpPacket, usePCMU } from "werift";
import { SpeechUtteranceBuffer, inspectWavAndEncode8kMulawFrames } from "./audio-codec.mjs";

export function normalizeIceCandidateString(raw) {
  if (typeof raw !== "string") return "";
  let cleaned = raw.trim();
  if (!cleaned) return "";
  while (/^candidate:candidate:/i.test(cleaned)) {
    cleaned = cleaned.slice("candidate:".length);
  }
  if (!/^candidate:/i.test(cleaned)) {
    cleaned = `candidate:${cleaned}`;
  }
  return cleaned;
}

export function logVoip(event, meta = {}) {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      scope: "ultron-voip-host",
      event,
      ...meta,
    })
  );
}

export class UltronWebRtcHostPeer {
  constructor(params) {
    this.callId = params.callId;
    this.onIceCandidate = params.onIceCandidate;
    this.onConnectionState = params.onConnectionState;
    this.onUtterance = params.onUtterance;
    this.onBargeIn = params.onBargeIn;
    this.closed = false;
    this.remoteDescriptionSet = false;
    this.pendingIceCandidates = [];
    this.isPlayingAudio = false;
    this.bargeInFrames = 0;
    this.playbackTimer = null;
    this.firstRtpLogged = false;
    this.lastConnectionState = null;
    this.seqNum = Math.floor(Math.random() * 10000);
    this.rtpTimestamp = Math.floor(Math.random() * 100000);
    this.ssrc = (Math.floor(Math.random() * 0x7fffffff) + 1) >>> 0;
    this.vad = new SpeechUtteranceBuffer();

    this.pc = new RTCPeerConnection({
      codecs: {
        audio: [usePCMU()],
      },
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    });

    this.outTrack = new MediaStreamTrack({ kind: "audio" });
    this.pc.addTrack(this.outTrack);

    this.pc.onIceCandidate.subscribe((candidate) => {
      if (this.closed || !candidate) return;
      const rawCand = candidate.toSdp ? candidate.toSdp() : candidate.candidate;
      const normalized = normalizeIceCandidateString(rawCand);
      if (!normalized) return;
      this.onIceCandidate?.({
        candidate: normalized,
        sdpMid: candidate.sdpMid ?? "0",
        sdpMLineIndex: candidate.sdpMLineIndex ?? 0,
      });
    });

    this.pc.connectionStateChange.subscribe((state) => {
      if (this.closed || state === this.lastConnectionState) return;
      this.lastConnectionState = state;
      logVoip("webrtc.connection_state", { callId: this.callId, state });
      this.onConnectionState?.(state);
    });

    this.pc.iceConnectionStateChange.subscribe((state) => {
      if (this.closed) return;
      logVoip("webrtc.ice_connection_state", { callId: this.callId, state });
    });

    this.pc.ontrack = (evt) => {
      const track = evt.track;
      if (!track || track.kind !== "audio") return;
      logVoip("webrtc.ontrack", { callId: this.callId, kind: track.kind });
      track.onReceiveRtp.subscribe((rtp) => {
        if (this.closed) return;
        if (this.isPlayingAudio) {
          // Detect genuine user speech energy during playback for full-duplex barge-in
          const payload = rtp.payload;
          if (payload && payload.length > 0) {
            let energySum = 0;
            for (let i = 0; i < payload.length; i++) {
              // Invert PCMU magnitude (0xFF is silence, 0x80/0x00 is peak)
              const mag = 127 - (payload[i] & 0x7f);
              energySum += mag;
            }
            const avgMag = energySum / payload.length;
            if (avgMag > 34) {
              this.bargeInFrames += 1;
              if (this.bargeInFrames >= 6) {
                this.bargeInFrames = 0;
                this.stopPlayback();
                logVoip("webrtc.barge_in_detected", { callId: this.callId, avgMag });
                this.onBargeIn?.();
              }
            } else {
              this.bargeInFrames = Math.max(0, this.bargeInFrames - 1);
            }
          }
          if (this.isPlayingAudio) return;
        }
        if (!this.firstRtpLogged) {
          this.firstRtpLogged = true;
          logVoip("webrtc.first_rtp_received", {
            callId: this.callId,
            payloadBytes: rtp.payload?.length ?? 0,
            payloadType: rtp.header?.payloadType,
          });
        }
        const wav = this.vad.pushMulawFrame(rtp.payload);
        if (wav && this.onUtterance) {
          logVoip("vad.utterance_detected", {
            callId: this.callId,
            wavBytes: wav.length,
          });
          void this.onUtterance(wav);
        }
      });
    };
  }

  async handleOffer(sdpInit) {
    await this.pc.setRemoteDescription(sdpInit);
    this.remoteDescriptionSet = true;
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    logVoip("webrtc.offer_answered", { callId: this.callId });

    // Flush any ICE candidates that arrived before remote SDP setup completed
    const queued = this.pendingIceCandidates.splice(0);
    for (const cand of queued) {
      try {
        await this.pc.addIceCandidate(cand);
        logVoip("webrtc.ice_applied_buffered", { callId: this.callId });
      } catch (err) {
        logVoip("webrtc.ice_buffered_error", {
          callId: this.callId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return answer;
  }

  async addIceCandidate(candidateInit) {
    if (this.closed || !candidateInit) return;
    if (!this.remoteDescriptionSet) {
      this.pendingIceCandidates.push(candidateInit);
      logVoip("webrtc.ice_buffered", {
        callId: this.callId,
        queuedCount: this.pendingIceCandidates.length,
      });
      return;
    }
    await this.pc.addIceCandidate(candidateInit);
    logVoip("webrtc.ice_applied", { callId: this.callId });
  }

  stopPlayback() {
    if (this.playbackTimer) {
      clearInterval(this.playbackTimer);
      this.playbackTimer = null;
    }
    this.isPlayingAudio = false;
  }

  async streamWavAsRtp(wavBuffer) {
    if (this.closed) return;
    this.stopPlayback();
    const parsed = inspectWavAndEncode8kMulawFrames(wavBuffer);
    const frames = parsed.frames;
    if (frames.length === 0) return;

    const firstTs = this.rtpTimestamp >>> 0;
    logVoip("webrtc.outbound_rtp_start", {
      callId: this.callId,
      frames: frames.length,
      wavBytes: wavBuffer.length,
      sampleRate: parsed.sampleRate,
      channels: parsed.channels,
      durationSec: parsed.durationSec,
      firstRtpTimestamp: firstTs,
    });
    this.isPlayingAudio = true;
    this.vad.reset();

    await new Promise((resolve) => {
      let idx = 0;
      let bytesSent = 0;
      let lastTs = firstTs;
      this.playbackTimer = setInterval(() => {
        if (this.closed || idx >= frames.length) {
          this.stopPlayback();
          logVoip("webrtc.outbound_rtp_done", {
            callId: this.callId,
            sentFrames: idx,
            bytesSent,
            firstRtpTimestamp: firstTs,
            lastRtpTimestamp: lastTs,
          });
          resolve();
          return;
        }
        const ts = this.rtpTimestamp >>> 0;
        lastTs = ts;
        const header = new RtpHeader({
          payloadType: 0, // PCMU
          sequenceNumber: this.seqNum & 0xffff,
          timestamp: ts,
          ssrc: this.ssrc,
          marker: idx === 0,
        });
        const pkt = new RtpPacket(header, frames[idx]);
        this.outTrack.writeRtp(pkt);
        bytesSent += frames[idx].length;
        this.seqNum += 1;
        this.rtpTimestamp += 160;
        idx += 1;
      }, 20);
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.pendingIceCandidates = [];
    this.stopPlayback();
    this.vad.reset();
    try {
      this.outTrack.stop();
    } catch {
      // ignore
    }
    try {
      await this.pc.close();
    } catch {
      // ignore
    }
    logVoip("webrtc.host_closed", { callId: this.callId });
  }
}

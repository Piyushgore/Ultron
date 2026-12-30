import { MediaStreamTrack, RTCPeerConnection, RtpHeader, RtpPacket, usePCMU } from "werift";
import { SpeechUtteranceBuffer, parseWavTo8kMulawFrames } from "./audio-codec.mjs";

export class UltronWebRtcHostPeer {
  constructor(params) {
    this.callId = params.callId;
    this.onIceCandidate = params.onIceCandidate;
    this.onConnectionState = params.onConnectionState;
    this.onUtterance = params.onUtterance;
    this.closed = false;
    this.isPlayingAudio = false;
    this.playbackTimer = null;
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
      this.onIceCandidate?.({
        candidate: candidate.toSdp ? `candidate:${candidate.toSdp()}` : candidate.candidate,
        sdpMid: candidate.sdpMid ?? "0",
        sdpMLineIndex: candidate.sdpMLineIndex ?? 0,
      });
    });

    this.pc.connectionStateChange.subscribe((state) => {
      if (this.closed) return;
      this.onConnectionState?.(state);
    });

    this.pc.ontrack = (evt) => {
      const track = evt.track;
      if (!track || track.kind !== "audio") return;
      track.onReceiveRtp.subscribe((rtp) => {
        if (this.closed || this.isPlayingAudio) return;
        const wav = this.vad.pushMulawFrame(rtp.payload);
        if (wav && this.onUtterance) {
          void this.onUtterance(wav);
        }
      });
    };
  }

  async handleOffer(sdpInit) {
    await this.pc.setRemoteDescription(sdpInit);
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    return answer;
  }

  async addIceCandidate(candidateInit) {
    if (this.closed || !candidateInit) return;
    await this.pc.addIceCandidate(candidateInit);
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
    const frames = parseWavTo8kMulawFrames(wavBuffer);
    if (frames.length === 0) return;

    this.isPlayingAudio = true;
    this.vad.reset();

    await new Promise((resolve) => {
      let idx = 0;
      this.playbackTimer = setInterval(() => {
        if (this.closed || idx >= frames.length) {
          this.stopPlayback();
          resolve();
          return;
        }
        const header = new RtpHeader({
          payloadType: 0, // PCMU
          sequenceNumber: this.seqNum & 0xffff,
          timestamp: this.rtpTimestamp >>> 0,
          ssrc: this.ssrc,
          marker: idx === 0,
        });
        const pkt = new RtpPacket(header, frames[idx]);
        this.outTrack.writeRtp(pkt);
        this.seqNum += 1;
        this.rtpTimestamp += 160;
        idx += 1;
      }, 20);
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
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
  }
}

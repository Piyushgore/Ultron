/**
 * Pure-JS G.711 mu-law (PCMU, 8 kHz) codec, WAV helpers, and RMS VAD
 * for low-CPU WebRTC audio on Intel i3-6006U.
 */

const BIAS = 0x84;
const CLIP = 32635;

export function linear16ToMulaw(sample) {
  let sign = (sample >> 8) & 0x80;
  if (sign !== 0) sample = -sample;
  if (sample > CLIP) sample = CLIP;
  sample += BIAS;

  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; exponent--) {
    expMask >>= 1;
  }
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

export function mulawToLinear16(uVal) {
  uVal = (~uVal) & 0xff;
  const sign = uVal & 0x80;
  const exponent = (uVal >> 4) & 0x07;
  const mantissa = uVal & 0x0f;
  let sample = ((mantissa << 3) + BIAS) << exponent;
  sample -= BIAS;
  return sign !== 0 ? -sample : sample;
}

export function decodeMulawToPcm16(mulawBytes) {
  const out = new Int16Array(mulawBytes.length);
  for (let i = 0; i < mulawBytes.length; i++) {
    out[i] = mulawToLinear16(mulawBytes[i]);
  }
  return out;
}

export function encodePcm16ToMulaw(pcm16) {
  const out = Buffer.allocUnsafe(pcm16.length);
  for (let i = 0; i < pcm16.length; i++) {
    out[i] = linear16ToMulaw(pcm16[i]);
  }
  return out;
}

export function computeRmsPcm16(pcm16) {
  if (!pcm16 || pcm16.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < pcm16.length; i++) {
    const s = pcm16[i];
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / pcm16.length);
}

export function encodePcm16ToWav(pcm16, sampleRate = 8000) {
  const dataBytes = pcm16.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < pcm16.length; i++) {
    buf.writeInt16LE(pcm16[i], 44 + i * 2);
  }
  return buf;
}

export function inspectWavAndEncode8kMulawFrames(wavBuf) {
  if (!wavBuf || wavBuf.length < 44 || wavBuf.toString("ascii", 0, 4) !== "RIFF") {
    throw new Error("Invalid WAV buffer.");
  }
  const audioFormat = wavBuf.readUInt16LE(20);
  const channels = wavBuf.readUInt16LE(22);
  const sampleRate = wavBuf.readUInt32LE(24);
  const bitsPerSample = wavBuf.readUInt16LE(34);
  if (
    channels < 1 ||
    sampleRate < 8000 ||
    !((audioFormat === 1 && bitsPerSample === 16) || (audioFormat === 3 && bitsPerSample === 32))
  ) {
    throw new Error(
      `Unsupported WAV format (format=${audioFormat}, bits=${bitsPerSample}, ch=${channels}, sr=${sampleRate}).`
    );
  }

  let offset = 12;
  let dataStart = -1;
  let dataSize = 0;
  while (offset + 8 <= wavBuf.length) {
    const id = wavBuf.toString("ascii", offset, offset + 4);
    const sz = wavBuf.readUInt32LE(offset + 4);
    if (id === "data") {
      dataStart = offset + 8;
      dataSize = Math.min(sz, wavBuf.length - dataStart);
      break;
    }
    offset += 8 + sz + (sz & 1);
  }
  if (dataStart < 0 || dataSize <= 0) {
    throw new Error("WAV data chunk missing or empty.");
  }

  const bytesPerSample = bitsPerSample / 8;
  const totalSamples = Math.floor(dataSize / (bytesPerSample * channels));
  if (totalSamples <= 0) {
    throw new Error("WAV contains zero audio samples.");
  }

  const mono = new Int16Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    let acc = 0;
    for (let c = 0; c < channels; c++) {
      const byteOff = dataStart + (i * channels + c) * bytesPerSample;
      if (audioFormat === 3) {
        const f = wavBuf.readFloatLE(byteOff);
        acc += Math.max(-32768, Math.min(32767, Math.round(f * 32767)));
      } else {
        acc += wavBuf.readInt16LE(byteOff);
      }
    }
    mono[i] = Math.round(acc / channels);
  }

  // Linear resample to 8000 Hz
  const targetLen = Math.max(160, Math.round((totalSamples * 8000) / sampleRate));
  const resampled = new Int16Array(targetLen);
  const ratio = totalSamples / targetLen;
  for (let i = 0; i < targetLen; i++) {
    const srcPos = i * ratio;
    const idx = Math.min(totalSamples - 1, Math.floor(srcPos));
    const nextIdx = Math.min(totalSamples - 1, idx + 1);
    const frac = srcPos - idx;
    resampled[i] = Math.round(mono[idx] * (1 - frac) + mono[nextIdx] * frac);
  }

  const mulaw = encodePcm16ToMulaw(resampled);
  const frames = [];
  for (let i = 0; i < mulaw.length; i += 160) {
    const slice = mulaw.subarray(i, i + 160);
    if (slice.length === 160) {
      frames.push(slice);
    } else {
      const padded = Buffer.alloc(160, 0xff); // 0xff is PCMU silence
      slice.copy(padded);
      frames.push(padded);
    }
  }
  return {
    frames,
    sampleRate,
    channels,
    bitsPerSample,
    audioFormat,
    durationSec: Number((totalSamples / sampleRate).toFixed(2)),
    resampledSamples: targetLen,
  };
}

export function parseWavTo8kMulawFrames(wavBuf) {
  return inspectWavAndEncode8kMulawFrames(wavBuf).frames;
}

export class SpeechUtteranceBuffer {
  constructor(options = {}) {
    this.rmsThreshold = options.rmsThreshold ?? 420;
    this.hangoverFrames = options.hangoverFrames ?? 42; // ~840ms at 20ms/frame
    this.minSpeechFrames = options.minSpeechFrames ?? 12; // ~240ms minimum speech
    this.maxSpeechFrames = options.maxSpeechFrames ?? 600; // ~12s cap
    this.speaking = false;
    this.silenceCount = 0;
    this.speechFrameCount = 0;
    this.chunks = [];
    this.preRoll = [];
  }

  pushMulawFrame(mulawPayload) {
    const pcm16 = decodeMulawToPcm16(mulawPayload);
    const rms = computeRmsPcm16(pcm16);

    if (!this.speaking) {
      this.preRoll.push(pcm16);
      if (this.preRoll.length > 6) this.preRoll.shift();
      if (rms >= this.rmsThreshold) {
        this.speaking = true;
        this.silenceCount = 0;
        this.speechFrameCount = 1;
        this.chunks = [...this.preRoll];
        this.preRoll = [];
      }
      return null;
    }

    this.chunks.push(pcm16);
    if (rms >= this.rmsThreshold) {
      this.silenceCount = 0;
      this.speechFrameCount += 1;
    } else {
      this.silenceCount += 1;
    }

    if (
      this.silenceCount >= this.hangoverFrames ||
      this.chunks.length >= this.maxSpeechFrames
    ) {
      const valid = this.speechFrameCount >= this.minSpeechFrames;
      const totalSamples = this.chunks.reduce((s, c) => s + c.length, 0);
      const merged = new Int16Array(totalSamples);
      let cursor = 0;
      for (const c of this.chunks) {
        merged.set(c, cursor);
        cursor += c.length;
      }
      this.reset();
      if (!valid) return null;
      return encodePcm16ToWav(merged, 8000);
    }

    return null;
  }

  reset() {
    this.speaking = false;
    this.silenceCount = 0;
    this.speechFrameCount = 0;
    this.chunks = [];
    this.preRoll = [];
  }
}

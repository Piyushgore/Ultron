export interface AudioLevelSample {
  rms: number;
  bars: number[];
}

/**
 * Computes normalized RMS amplitude (0..1) from a Web Audio time-domain byte array (0..255, centered at 128).
 */
export function computeRmsFromTimeDomain(samples: Uint8Array): number {
  if (!samples || samples.length === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const centered = (samples[i] - 128) / 128;
    sumSq += centered * centered;
  }
  const rms = Math.sqrt(sumSq / samples.length);
  // Boost gently for speech dynamics, clamp to 0..1, and snap near-silence to 0
  const scaled = Math.min(1, rms * 3.1);
  return scaled < 0.015 ? 0 : Number(scaled.toFixed(3));
}

/**
 * Extracts `barCount` normalized bars (0..1) from frequency or time-domain bins.
 * Returns all zeros when the overall signal is silent.
 */
export function extractWaveformBars(
  samples: Uint8Array,
  barCount = 24,
  rmsOverride?: number
): number[] {
  const rms = rmsOverride ?? computeRmsFromTimeDomain(samples);
  if (rms <= 0 || !samples || samples.length === 0) {
    return Array.from({ length: barCount }, () => 0);
  }
  const step = Math.max(1, Math.floor(samples.length / barCount));
  const bars: number[] = [];
  for (let i = 0; i < barCount; i++) {
    let peak = 0;
    const start = i * step;
    const end = Math.min(samples.length, start + step);
    for (let j = start; j < end; j++) {
      const mag = Math.abs(samples[j] - 128) / 128;
      if (mag > peak) peak = mag;
    }
    bars.push(Number(Math.min(1, peak * 2.4).toFixed(3)));
  }
  return bars;
}

export interface ActiveAudioMeter {
  stop: () => void;
}

function getAudioContextCtor(): (new () => AudioContext) | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as Record<string, unknown>;
  const Ctor = (win.AudioContext || win.webkitAudioContext) as
    | (new () => AudioContext)
    | undefined;
  return Ctor || null;
}

/**
 * Attaches a Web Audio API AnalyserNode to a live MediaStream (microphone or WebRTC remote track).
 * Stops cleanly and emits zeroed bars on stop().
 */
export function attachStreamAudioMeter(
  stream: MediaStream,
  onSample: (sample: AudioLevelSample) => void,
  options?: { barCount?: number }
): ActiveAudioMeter {
  const barCount = options?.barCount ?? 24;
  const Ctor = getAudioContextCtor();
  if (!Ctor || !stream || stream.getAudioTracks().length === 0) {
    onSample({ rms: 0, bars: Array.from({ length: barCount }, () => 0) });
    return { stop: () => undefined };
  }

  let stopped = false;
  let rafId: number | null = null;
  let ctx: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;

  try {
    ctx = new Ctor();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.68;
    source = ctx.createMediaStreamSource(stream);
    source.connect(analyser);

    const buffer = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (stopped) return;
      analyser.getByteTimeDomainData(buffer);
      const rms = computeRmsFromTimeDomain(buffer);
      const bars = extractWaveformBars(buffer, barCount, rms);
      onSample({ rms, bars });
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
  } catch {
    onSample({ rms: 0, bars: Array.from({ length: barCount }, () => 0) });
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      try {
        source?.disconnect();
      } catch {
        // ignore
      }
      try {
        if (ctx && ctx.state !== "closed") {
          void ctx.close().catch(() => undefined);
        }
      } catch {
        // ignore
      }
      onSample({ rms: 0, bars: Array.from({ length: barCount }, () => 0) });
    },
  };
}

/**
 * Attaches a Web Audio API AnalyserNode to an HTMLAudioElement for real TTS output amplitude.
 * Falls back cleanly to zeroed samples if Web Audio is unavailable.
 */
export function attachAudioElementMeter(
  audioEl: HTMLAudioElement,
  onSample: (sample: AudioLevelSample) => void,
  options?: { barCount?: number }
): ActiveAudioMeter {
  const barCount = options?.barCount ?? 24;
  const Ctor = getAudioContextCtor();
  if (!Ctor || !audioEl) {
    onSample({ rms: 0, bars: Array.from({ length: barCount }, () => 0) });
    return { stop: () => undefined };
  }

  let stopped = false;
  let rafId: number | null = null;
  let ctx: AudioContext | null = null;
  let source: MediaElementAudioSourceNode | null = null;

  try {
    ctx = new Ctor();
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.65;
    source = ctx.createMediaElementSource(audioEl);
    source.connect(analyser);
    analyser.connect(ctx.destination);

    const buffer = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (stopped) return;
      if (audioEl.paused || audioEl.ended) {
        onSample({ rms: 0, bars: Array.from({ length: barCount }, () => 0) });
      } else {
        analyser.getByteTimeDomainData(buffer);
        const rms = computeRmsFromTimeDomain(buffer);
        const bars = extractWaveformBars(buffer, barCount, rms);
        onSample({ rms, bars });
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);
  } catch {
    onSample({ rms: 0, bars: Array.from({ length: barCount }, () => 0) });
  }

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (rafId !== null && typeof window !== "undefined") {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      try {
        source?.disconnect();
      } catch {
        // ignore
      }
      try {
        if (ctx && ctx.state !== "closed") {
          void ctx.close().catch(() => undefined);
        }
      } catch {
        // ignore
      }
      onSample({ rms: 0, bars: Array.from({ length: barCount }, () => 0) });
    },
  };
}

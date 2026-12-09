"""Subtle local mastering for ULTRON Piper WAV output (warmth, clarity, consistent level)."""

import sys
import wave
import numpy as np


def master_pcm(pcm: np.ndarray, sr: int) -> np.ndarray:
    if pcm.size == 0:
        return pcm

    # Remove DC offset
    x = pcm.astype(np.float64) - np.mean(pcm)

    # Smooth frequency-domain EQ (zero phase, artifact-free)
    freqs = np.fft.rfftfreq(len(x), d=1.0 / sr)
    spec = np.fft.rfft(x)

    # 1. Gentle 75 Hz high-pass to remove sub-bass rumble
    hp = 1.0 / np.sqrt(1.0 + (75.0 / np.maximum(freqs, 1.0)) ** 4)
    hp[0] = 0.0

    # 2. Gentle lower-mid warmth (+1.5 dB around 185 Hz)
    warmth_db = 1.5 * np.exp(-0.5 * ((np.log2(np.maximum(freqs, 20.0) / 185.0)) / 0.55) ** 2)
    # 3. Gentle articulation presence (+1.5 dB around 3.2 kHz)
    clarity_db = 1.5 * np.exp(-0.5 * ((np.log2(np.maximum(freqs, 20.0) / 3200.0)) / 0.65) ** 2)

    eq_gain = hp * (10.0 ** ((warmth_db + clarity_db) / 20.0))
    y = np.fft.irfft(spec * eq_gain, n=len(x))

    # 4. Gentle soft-knee compression for consistent spoken authority
    win = max(1, int(0.015 * sr))
    kernel = np.ones(win, dtype=np.float64) / win
    env = np.sqrt(np.convolve(y ** 2, kernel, mode="same") + 1e-12)
    env_db = 20.0 * np.log10(env + 1e-9)

    threshold_db = -16.0
    ratio = 2.2
    over_db = np.maximum(0.0, env_db - threshold_db)
    gain_reduction_db = over_db * (1.0 - 1.0 / ratio)
    comp_gain = 10.0 ** (-gain_reduction_db / 20.0)
    y = y * comp_gain

    # 5. Peak normalize to -1.5 dBFS (0.841)
    peak = float(np.max(np.abs(y)))
    if peak > 1e-6:
        target_peak = 10.0 ** (-1.5 / 20.0)
        y = y * (target_peak / peak)

    return np.clip(y * 32767.0, -32768.0, 32767.0).astype(np.int16)


def main() -> int:
    if len(sys.argv) != 2:
        print("Usage: master_wav.py <wav_path>", file=sys.stderr)
        return 2

    wav_path = sys.argv[1]
    with wave.open(wav_path, "rb") as wf:
        params = wf.getparams()
        if params.sampwidth != 2 or params.nchannels != 1:
            return 0
        raw = wf.readframes(params.nframes)

    pcm = np.frombuffer(raw, dtype=np.int16)
    processed = master_pcm(pcm, params.framerate)

    with wave.open(wav_path, "wb") as wf:
        wf.setparams(params)
        wf.writeframes(processed.tobytes())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

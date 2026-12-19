import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  NarrationPausedError,
  synthesizeSceneNarrationElevenLabs,
} from "../voice/elevenlabs-studio";
import { resolveSafeArtifactPath } from "./storage";
import type { ProductionScene } from "./types";

const execFileAsync = promisify(execFile);

export interface NarrationDeps {
  synthElevenLabsWav?: (
    text: string,
    opts: { signal?: AbortSignal; env?: Record<string, string | undefined> }
  ) => Promise<{ audio: Buffer }>;
  writeFile?: (filePath: string, data: Buffer) => Promise<void>;
  env?: Record<string, string | undefined>;
}

export function readWavDurationSeconds(wav: Buffer): number {
  if (!wav || wav.byteLength < 44) return 0;
  // RIFF byteRate is at offset 28 (4 bytes little-endian), data chunk size at 40
  const byteRate = wav.readUInt32LE(28);
  if (byteRate <= 0) return 0;
  const dataBytes = Math.max(0, wav.byteLength - 44);
  return Number((dataBytes / byteRate).toFixed(2));
}

async function defaultSynthElevenLabsWav(
  text: string,
  opts: { signal?: AbortSignal }
): Promise<{ audio: Buffer }> {
  const res = await synthesizeSceneNarrationElevenLabs({ text });
  const mp3Buf = Buffer.from(res.audioBase64, "base64");
  const ffmpegBin = path.join(
    process.cwd(),
    "node_modules",
    "ffmpeg-static",
    "ffmpeg"
  );
  const tmpMp3 = `/tmp/ultron-el-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp3`;
  const tmpWav = tmpMp3.replace(/\.mp3$/, ".wav");
  await fs.writeFile(tmpMp3, mp3Buf);
  try {
    await execFileAsync(
      ffmpegBin,
      ["-y", "-i", tmpMp3, "-ar", "24000", "-ac", "1", tmpWav],
      { signal: opts.signal }
    );
    const wavBuf = await fs.readFile(tmpWav);
    return { audio: wavBuf };
  } finally {
    await fs.rm(tmpMp3, { force: true }).catch(() => {});
    await fs.rm(tmpWav, { force: true }).catch(() => {});
  }
}

export async function generateSceneNarrations(params: {
  jobId: string;
  scenes: ProductionScene[];
  signal?: AbortSignal;
  deps?: NarrationDeps;
}): Promise<{
  scenes: ProductionScene[];
  providerUsed: "elevenlabs";
}> {
  const env = params.deps?.env ?? process.env;
  const synthElevenLabs =
    params.deps?.synthElevenLabsWav ?? defaultSynthElevenLabsWav;
  const writeFile =
    params.deps?.writeFile ?? ((p, buf) => fs.writeFile(p, buf));

  const updated: ProductionScene[] = [];

  for (const scene of params.scenes) {
    if (params.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }

    let audioBuffer: Buffer;
    try {
      const res = await synthElevenLabs(scene.narrationText, {
        signal: params.signal,
        env,
      });
      audioBuffer = res.audio;
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw err;
      }
      if (err instanceof NarrationPausedError) {
        throw err;
      }
      throw new NarrationPausedError(
        err instanceof Error
          ? `ElevenLabs narration failed: ${err.message}`
          : "ElevenLabs narration failed; pausing without Kokoro/Piper fallback."
      );
    }

    const filename = `narration-${String(scene.index).padStart(2, "0")}.wav`;
    const outputPath = resolveSafeArtifactPath(params.jobId, filename, env);
    await writeFile(outputPath, audioBuffer);

    const actualDuration = Math.max(
      2,
      readWavDurationSeconds(audioBuffer) || scene.durationSeconds
    );

    updated.push({
      ...scene,
      audioAssetRef: filename,
      actualAudioDurationSeconds: actualDuration,
      durationSeconds: Math.max(
        scene.durationSeconds,
        Math.ceil(actualDuration + 0.5)
      ),
    });
  }

  return { scenes: updated, providerUsed: "elevenlabs" };
}

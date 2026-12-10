import { promises as fs } from "node:fs";
import {
  DEFAULT_KOKORO_SPEED,
  DEFAULT_KOKORO_VOICE,
  synthesizeLocalKokoroWav,
} from "@/lib/server/tts/local-kokoro";
import { synthesizeLocalPiperWav } from "@/lib/server/tts/local-piper";
import { resolveSafeArtifactPath } from "./storage";
import type { ProductionScene } from "./types";

export interface NarrationDeps {
  synthKokoro?: typeof synthesizeLocalKokoroWav;
  synthPiper?: typeof synthesizeLocalPiperWav;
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

export async function generateSceneNarrations(params: {
  jobId: string;
  scenes: ProductionScene[];
  signal?: AbortSignal;
  deps?: NarrationDeps;
}): Promise<{
  scenes: ProductionScene[];
  providerUsed: "kokoro_local" | "piper_local";
}> {
  const env = params.deps?.env ?? process.env;
  const synthKokoro = params.deps?.synthKokoro ?? synthesizeLocalKokoroWav;
  const synthPiper = params.deps?.synthPiper ?? synthesizeLocalPiperWav;
  const writeFile =
    params.deps?.writeFile ?? ((p, buf) => fs.writeFile(p, buf));

  let providerUsed: "kokoro_local" | "piper_local" = "kokoro_local";
  const updated: ProductionScene[] = [];

  for (const scene of params.scenes) {
    if (params.signal?.aborted) {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    }

    let audioBuffer: Buffer;
    try {
      const res = await synthKokoro(scene.narrationText, {
        voice: DEFAULT_KOKORO_VOICE,
        rate: DEFAULT_KOKORO_SPEED / DEFAULT_KOKORO_SPEED, // 1.0 -> 0.88 speed
        signal: params.signal,
        env,
      });
      audioBuffer = res.audio;
    } catch (kokoroErr) {
      if (kokoroErr instanceof Error && kokoroErr.name === "AbortError") {
        throw kokoroErr;
      }
      providerUsed = "piper_local";
      const piperRes = await synthPiper(scene.narrationText, {
        rate: 0.95,
        signal: params.signal,
        env,
      });
      audioBuffer = piperRes.audio;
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
      durationSeconds: Math.max(scene.durationSeconds, Math.ceil(actualDuration + 0.5)),
    });
  }

  return { scenes: updated, providerUsed };
}

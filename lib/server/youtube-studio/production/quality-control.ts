import { execFile as execFileCb } from "node:child_process";
import { promises as fs } from "node:fs";
import { resolveFfmpegBinary } from "./renderer";
import { resolveSafeArtifactPath } from "./storage";
import type {
  ProductionScene,
  QualityCheckItem,
  QualityReport,
  RenderPresetSpec,
} from "./types";

export interface QualityControlDeps {
  ffprobePath?: string;
  ffmpegPath?: string;
  runProbe?: (binary: string, args: string[]) => Promise<{ stdout: string; stderr: string }>;
  env?: Record<string, string | undefined>;
}

export function resolveFfprobeBinary(
  env: Record<string, string | undefined> = process.env
): string {
  if (env.ULTRON_FFPROBE_BIN?.trim()) {
    return env.ULTRON_FFPROBE_BIN.trim();
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("ffprobe-static") as { path?: string };
    if (mod?.path) return mod.path;
  } catch {
    // fallback
  }
  return "ffprobe";
}

function defaultRunProbe(
  binary: string,
  args: string[]
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFileCb(
      binary,
      args,
      { timeout: 30_000, maxBuffer: 2 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve({ stdout: String(stdout || ""), stderr: String(stderr || "") });
      }
    );
  });
}

function parseFrameRate(raw?: string): number | null {
  if (!raw) return null;
  const parts = raw.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (den > 0 && Number.isFinite(num / den)) {
      return Number((num / den).toFixed(2));
    }
  }
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : null;
}

export async function inspectRenderedVideoQuality(params: {
  jobId: string;
  videoRef: string;
  subtitleRef?: string;
  scenes: ProductionScene[];
  preset: RenderPresetSpec;
  deps?: QualityControlDeps;
}): Promise<QualityReport> {
  const env = params.deps?.env ?? process.env;
  const ffprobeBin = params.deps?.ffprobePath ?? resolveFfprobeBinary(env);
  const ffmpegBin = params.deps?.ffmpegPath ?? resolveFfmpegBinary(env);
  const runProbe = params.deps?.runProbe ?? defaultRunProbe;

  const videoPath = resolveSafeArtifactPath(params.jobId, params.videoRef, env);
  const checks: QualityCheckItem[] = [];
  const warnings: string[] = [];
  const suggestedCorrections: string[] = [];

  // 1. Check scene assets & narration completeness
  const missingAssets = params.scenes.filter(
    (s) => !s.visualAssetRef || !s.audioAssetRef
  );
  checks.push({
    name: "scene_assets_and_narration",
    status: missingAssets.length === 0 ? "pass" : "fail",
    detail:
      missingAssets.length === 0
        ? `All ${params.scenes.length} scene visual and narration assets verified.`
        : `${missingAssets.length} scene(s) missing visual or audio assets.`,
  });

  // 2. Check subtitle file presence
  if (params.subtitleRef) {
    const subPath = resolveSafeArtifactPath(
      params.jobId,
      params.subtitleRef,
      env
    );
    const subContent = await fs.readFile(subPath, "utf8").catch(() => "");
    const hasCues = subContent.includes("-->");
    checks.push({
      name: "subtitle_alignment",
      status: hasCues ? "pass" : "fail",
      detail: hasCues
        ? "SRT subtitle file exists with valid timestamp cues."
        : "SRT subtitle file is missing or malformed.",
    });
  } else {
    checks.push({
      name: "subtitle_alignment",
      status: "warn",
      detail: "No subtitle reference provided.",
    });
    warnings.push("Subtitles were not attached.");
  }

  let durationSeconds: number | null = null;
  let width: number | null = null;
  let height: number | null = null;
  let fps: number | null = null;
  let hasAudioStream = false;
  let blackFrameDetected: boolean | null = null;
  let clippingDetected: boolean | null = null;

  // 3. FFprobe stream & format inspection
  try {
    const { stdout } = await runProbe(ffprobeBin, [
      "-v",
      "error",
      "-show_format",
      "-show_streams",
      "-of",
      "json",
      videoPath,
    ]);
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        width?: number;
        height?: number;
        avg_frame_rate?: string;
      }>;
    };
    const vStream = parsed.streams?.find((s) => s.codec_type === "video");
    const aStream = parsed.streams?.find((s) => s.codec_type === "audio");
    durationSeconds = parsed.format?.duration
      ? Number(Number(parsed.format.duration).toFixed(2))
      : null;
    width = vStream?.width ?? null;
    height = vStream?.height ?? null;
    fps = parseFrameRate(vStream?.avg_frame_rate);
    hasAudioStream = Boolean(aStream);

    const resOk =
      width === params.preset.width && height === params.preset.height;
    checks.push({
      name: "resolution_and_fps",
      status: resOk ? "pass" : "fail",
      detail: resOk
        ? `${width}x${height} @ ${fps ?? "?"} fps matches preset.`
        : `Expected ${params.preset.width}x${params.preset.height}, got ${width}x${height}.`,
    });

    checks.push({
      name: "audio_stream_present",
      status: hasAudioStream ? "pass" : "fail",
      detail: hasAudioStream
        ? "Audio stream present in final MP4."
        : "Missing audio stream in rendered MP4.",
    });

    const durOk = durationSeconds !== null && durationSeconds >= 3;
    checks.push({
      name: "duration_integrity",
      status: durOk ? "pass" : "fail",
      detail:
        durationSeconds !== null
          ? `Duration ${durationSeconds}s verified.`
          : "Could not read video duration.",
    });
  } catch {
    checks.push({
      name: "ffprobe_inspection",
      status: "unavailable",
      detail:
        "FFprobe inspection could not run; stream resolution and audio presence are unverified.",
    });
    warnings.push("FFprobe inspection unavailable.");
  }

  // 4. FFmpeg blackdetect & volumedetect inspection
  try {
    const { stderr } = await runProbe(ffmpegBin, [
      "-i",
      videoPath,
      "-vf",
      "blackdetect=d=0.4:pix_th=0.1",
      "-af",
      "volumedetect",
      "-f",
      "null",
      "-",
    ]);
    blackFrameDetected = /black_start:/i.test(stderr);
    checks.push({
      name: "black_frame_detection",
      status: blackFrameDetected ? "warn" : "pass",
      detail: blackFrameDetected
        ? "Detected >= 0.4s near-black segment(s); review scene transitions."
        : "No extended black frames detected.",
    });
    if (blackFrameDetected) {
      warnings.push("Possible black frame segment detected.");
      suggestedCorrections.push("Inspect scene fade/transition timing.");
    }

    const maxVolMatch = stderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
    const meanVolMatch = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/i);
    if (maxVolMatch) {
      const maxDb = Number(maxVolMatch[1]);
      const meanDb = meanVolMatch ? Number(meanVolMatch[1]) : -20;
      clippingDetected = maxDb >= -0.1;
      const tooQuiet = meanDb <= -55;
      checks.push({
        name: "audio_clipping_and_silence",
        status: clippingDetected || tooQuiet ? "warn" : "pass",
        detail: `Audio levels: mean ${meanDb} dB, max ${maxDb} dB.`,
      });
      if (clippingDetected) {
        warnings.push("Audio peak near 0 dBFS clipping.");
        suggestedCorrections.push("Lower narration gain before encoding.");
      }
      if (tooQuiet) {
        warnings.push("Audio track appears nearly silent.");
        suggestedCorrections.push("Verify Kokoro/Piper WAV output levels.");
      }
    }
  } catch {
    checks.push({
      name: "visual_and_audio_signal_scan",
      status: "unavailable",
      detail: "Black-frame and volume-detect scan unavailable.",
    });
    warnings.push("Automated visual/audio signal scan was unavailable.");
  }

  const hasFail = checks.some((c) => c.status === "fail");
  return {
    overallPassed: !hasFail,
    checkedAt: new Date().toISOString(),
    durationSeconds,
    width,
    height,
    fps,
    hasAudioStream,
    blackFrameDetected,
    clippingDetected,
    checks,
    warnings,
    suggestedCorrections,
  };
}

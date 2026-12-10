import { execFile as execFileCb } from "node:child_process";
import { constants as fsConstants, promises as fs } from "node:fs";
import { cleanupTempJobFiles, resolveSafeArtifactPath } from "./storage";
import type { ProductionScene, RenderPresetSpec } from "./types";

export interface RendererDeps {
  ffmpegPath?: string;
  runFfmpeg?: (args: {
    binaryPath: string;
    cliArgs: string[];
    signal?: AbortSignal;
  }) => Promise<void>;
  env?: Record<string, string | undefined>;
}

export function resolveFfmpegBinary(
  env: Record<string, string | undefined> = process.env
): string {
  if (env.ULTRON_FFMPEG_BIN?.trim()) {
    return env.ULTRON_FFMPEG_BIN.trim();
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const staticPath = require("ffmpeg-static") as string | null;
    if (staticPath) return staticPath;
  } catch {
    // fallback to PATH
  }
  return "ffmpeg";
}

function defaultRunFfmpeg(args: {
  binaryPath: string;
  cliArgs: string[];
  signal?: AbortSignal;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    execFileCb(
      args.binaryPath,
      args.cliArgs,
      { timeout: 120_000, maxBuffer: 4 * 1024 * 1024, signal: args.signal },
      (error) => {
        if (error) reject(error);
        else resolve();
      }
    );
  });
}

export function buildSceneClipArgs(params: {
  imagePath: string;
  audioPath: string;
  outputPath: string;
  scene: ProductionScene;
  preset: RenderPresetSpec;
}): string[] {
  const frames = Math.max(24, Math.round(params.scene.durationSeconds * params.preset.fps));
  const zoomExpr =
    params.scene.cameraDirection === "slow_pull_out"
      ? "max(1.0,1.08-0.0005*on)"
      : params.scene.cameraDirection === "static_focus"
        ? "1.0"
        : "min(1.08,1.0+0.0005*on)";
  const xExpr =
    params.scene.cameraDirection === "pan_right"
      ? "min(iw-iw/zoom,on*0.5)"
      : "(iw-iw/zoom)/2";

  const vf = [
    `scale=${params.preset.width * 2}:${params.preset.height * 2}`,
    `zoompan=z='${zoomExpr}':x='${xExpr}':y='(ih-ih/zoom)/2':d=${frames}:s=${params.preset.width}x${params.preset.height}:fps=${params.preset.fps}`,
    "format=yuv420p",
  ].join(",");

  return [
    "-y",
    "-loop",
    "1",
    "-i",
    params.imagePath,
    "-i",
    params.audioPath,
    "-vf",
    vf,
    "-af",
    "apad",
    "-t",
    String(params.scene.durationSeconds),
    "-r",
    String(params.preset.fps),
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    String(params.preset.crf),
    "-threads",
    String(params.preset.maxThreads),
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-ar",
    "44100",
    "-ac",
    "2",
    params.outputPath,
  ];
}

export function buildConcatArgs(params: {
  concatListPath: string;
  subtitlePath?: string;
  outputPath: string;
  preset: RenderPresetSpec;
}): string[] {
  const args = [
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    params.concatListPath,
  ];
  if (params.subtitlePath) {
    args.push("-i", params.subtitlePath);
  }
  args.push(
    "-map",
    "0:v:0",
    "-map",
    "0:a:0"
  );
  if (params.subtitlePath) {
    args.push("-map", "1:s:0", "-c:s", "mov_text");
  }
  args.push(
    "-c:v",
    "libx264",
    "-preset",
    "veryfast",
    "-crf",
    String(params.preset.crf),
    "-threads",
    String(params.preset.maxThreads),
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-af",
    "dynaudnorm=f=150:g=15",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    params.outputPath
  );
  return args;
}

export async function renderProductionDraft(params: {
  jobId: string;
  scenes: ProductionScene[];
  preset: RenderPresetSpec;
  subtitleRef?: string;
  signal?: AbortSignal;
  deps?: RendererDeps;
}): Promise<{ videoRef: string }> {
  const env = params.deps?.env ?? process.env;
  const binaryPath = params.deps?.ffmpegPath ?? resolveFfmpegBinary(env);
  const runFfmpeg = params.deps?.runFfmpeg ?? defaultRunFfmpeg;

  if (!params.deps?.runFfmpeg && binaryPath !== "ffmpeg") {
    await fs.access(binaryPath, fsConstants.X_OK).catch(() => {
      throw new Error("FFmpeg binary is not executable or missing.");
    });
  }

  const tempFiles: string[] = [];
  const clipPaths: string[] = [];

  try {
    // 1. Render each scene sequentially (low memory for 4GB RAM i3-6006U)
    for (const scene of params.scenes) {
      if (params.signal?.aborted) {
        const err = new Error("Aborted");
        err.name = "AbortError";
        throw err;
      }
      if (!scene.visualAssetRef || !scene.audioAssetRef) {
        throw new Error(`Scene ${scene.index} is missing visual or audio assets.`);
      }

      const imagePath = resolveSafeArtifactPath(
        params.jobId,
        scene.visualAssetRef,
        env
      );
      const audioPath = resolveSafeArtifactPath(
        params.jobId,
        scene.audioAssetRef,
        env
      );
      const clipName = `clip-${String(scene.index).padStart(2, "0")}.mp4`;
      const clipPath = resolveSafeArtifactPath(params.jobId, clipName, env);
      tempFiles.push(clipName);

      await runFfmpeg({
        binaryPath,
        cliArgs: buildSceneClipArgs({
          imagePath,
          audioPath,
          outputPath: clipPath,
          scene,
          preset: params.preset,
        }),
        signal: params.signal,
      });
      clipPaths.push(clipPath);
    }

    // 2. Write concat demuxer list and assemble final draft.mp4
    const concatName = "concat.txt";
    const concatPath = resolveSafeArtifactPath(params.jobId, concatName, env);
    tempFiles.push(concatName);
    const concatBody = clipPaths
      .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
      .join("\n");
    await fs.writeFile(concatPath, concatBody, "utf8");

    const videoRef = "draft.mp4";
    const outputPath = resolveSafeArtifactPath(params.jobId, videoRef, env);
    const subtitlePath = params.subtitleRef
      ? resolveSafeArtifactPath(params.jobId, params.subtitleRef, env)
      : undefined;

    await runFfmpeg({
      binaryPath,
      cliArgs: buildConcatArgs({
        concatListPath: concatPath,
        subtitlePath,
        outputPath,
        preset: params.preset,
      }),
      signal: params.signal,
    });

    const stat = await fs.stat(outputPath).catch(() => null);
    if (!params.deps?.runFfmpeg && (!stat || stat.size < 1024)) {
      throw new Error("Rendered video file is missing or empty.");
    }

    return { videoRef };
  } finally {
    await cleanupTempJobFiles(params.jobId, tempFiles, env);
  }
}

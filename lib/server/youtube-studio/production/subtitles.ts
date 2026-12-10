import { promises as fs } from "node:fs";
import { resolveSafeArtifactPath } from "./storage";
import type { ProductionScene } from "./types";

function formatSrtTimestamp(totalSeconds: number): string {
  const clamped = Math.max(0, totalSeconds);
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = Math.floor(clamped % 60);
  const millis = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(
    2,
    "0"
  )}:${String(seconds).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
}

export function wrapSubtitleSafeArea(
  text: string,
  maxLineLength = 42
): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  if (words.length === 0 || !words[0]) return "";

  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxLineLength) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
      if (lines.length === 2) break;
    }
  }
  if (current && lines.length < 2) {
    lines.push(current);
  }
  return lines.join("\n");
}

export function buildSrtFromScenes(scenes: ProductionScene[]): {
  srtContent: string;
  cueCount: number;
  totalDurationSeconds: number;
} {
  const blocks: string[] = [];
  let cursor = 0;

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const dur = Math.max(1, scene.actualAudioDurationSeconds || scene.durationSeconds);
    const start = cursor;
    const end = cursor + Math.max(0.8, dur - 0.08);
    const wrapped = wrapSubtitleSafeArea(
      scene.subtitleText || scene.narrationText
    );
    if (wrapped) {
      blocks.push(
        `${blocks.length + 1}\n${formatSrtTimestamp(
          start
        )} --> ${formatSrtTimestamp(end)}\n${wrapped}`
      );
    }
    cursor += scene.durationSeconds;
  }

  return {
    srtContent: blocks.join("\n\n") + (blocks.length > 0 ? "\n" : ""),
    cueCount: blocks.length,
    totalDurationSeconds: cursor,
  };
}

export async function writeJobSubtitles(params: {
  jobId: string;
  scenes: ProductionScene[];
  env?: Record<string, string | undefined>;
}): Promise<{ subtitleRef: string; cueCount: number }> {
  const subtitleRef = "subtitles.srt";
  const { srtContent, cueCount } = buildSrtFromScenes(params.scenes);
  if (!srtContent.trim() || cueCount === 0) {
    throw new Error("Subtitle generation produced no valid cues.");
  }
  const fullPath = resolveSafeArtifactPath(params.jobId, subtitleRef, params.env);
  await fs.writeFile(fullPath, srtContent, "utf8");
  return { subtitleRef, cueCount };
}

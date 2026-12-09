import { execFile as execFileCb } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_PIPER_VOICE_ID = "en_GB-northern_english_male-medium";
export const DEFAULT_PIPER_VOICE_LABEL =
  "ULTRON Neural British Male (en_GB-northern_english_male-medium)";
export const DEFAULT_PIPER_LICENSE = "MIT (rhasspy/piper-voices, OpenSLR SLR83)";

export interface LocalPiperStatus {
  available: boolean;
  provider: "piper_local";
  voiceId: string;
  voiceLabel: string;
  license: string;
  reason?: string;
}

export interface LocalPiperResolvedPaths {
  binaryPath: string;
  modelPath: string;
  configPath: string;
  voiceId: string;
}

export interface LocalPiperDeps {
  access?: (targetPath: string, mode?: number) => Promise<void>;
  readFile?: (targetPath: string) => Promise<Buffer>;
  unlink?: (targetPath: string) => Promise<void>;
  runPiper?: (args: {
    binaryPath: string;
    cliArgs: string[];
    inputText: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }) => Promise<void>;
}

export function resolveLocalPiperPaths(
  env: Record<string, string | undefined> = process.env
): LocalPiperResolvedPaths {
  const home = os.homedir();
  const binaryPath =
    env.ULTRON_PIPER_BIN?.trim() ||
    path.join(home, ".ultron-agent", "venv", "bin", "piper");
  const modelPath =
    env.ULTRON_PIPER_MODEL?.trim() ||
    path.join(
      home,
      ".ultron-agent",
      "voices",
      "piper",
      `${DEFAULT_PIPER_VOICE_ID}.onnx`
    );
  const configPath = `${modelPath}.json`;
  const voiceId = path.basename(modelPath, ".onnx") || DEFAULT_PIPER_VOICE_ID;

  return {
    binaryPath,
    modelPath,
    configPath,
    voiceId,
  };
}

function defaultRunPiper(args: {
  binaryPath: string;
  cliArgs: string[];
  inputText: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = execFileCb(
      args.binaryPath,
      args.cliArgs,
      {
        timeout: args.timeoutMs,
        maxBuffer: 2 * 1024 * 1024,
        signal: args.signal,
      },
      (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      }
    );

    if (child.stdin) {
      child.stdin.write(args.inputText);
      child.stdin.end();
    }
  });
}

export async function getLocalPiperStatus(
  env: Record<string, string | undefined> = process.env,
  deps: LocalPiperDeps = {}
): Promise<LocalPiperStatus> {
  const access = deps.access ?? ((p, mode) => fs.access(p, mode));
  const paths = resolveLocalPiperPaths(env);

  try {
    await access(paths.binaryPath, fsConstants.X_OK);
  } catch {
    return {
      available: false,
      provider: "piper_local",
      voiceId: paths.voiceId,
      voiceLabel: DEFAULT_PIPER_VOICE_LABEL,
      license: DEFAULT_PIPER_LICENSE,
      reason: "Local Piper TTS binary is not installed in the agent venv.",
    };
  }

  try {
    await access(paths.modelPath, fsConstants.R_OK);
    await access(paths.configPath, fsConstants.R_OK);
  } catch {
    return {
      available: false,
      provider: "piper_local",
      voiceId: paths.voiceId,
      voiceLabel: DEFAULT_PIPER_VOICE_LABEL,
      license: DEFAULT_PIPER_LICENSE,
      reason: "Local Piper British male voice model files are not installed.",
    };
  }

  return {
    available: true,
    provider: "piper_local",
    voiceId: paths.voiceId,
    voiceLabel: DEFAULT_PIPER_VOICE_LABEL,
    license: DEFAULT_PIPER_LICENSE,
  };
}

export function clampPiperLengthScale(rate?: number): number {
  const safeRate =
    typeof rate === "number" && Number.isFinite(rate)
      ? Math.min(1.4, Math.max(0.65, rate))
      : 1;
  // Slightly deliberate pacing by default (1.06) for composed authority.
  const scaled = 1.06 / safeRate;
  return Number(Math.min(1.35, Math.max(0.75, scaled)).toFixed(3));
}

export async function synthesizeLocalPiperWav(
  text: string,
  options?: {
    rate?: number;
    signal?: AbortSignal;
    env?: Record<string, string | undefined>;
    deps?: LocalPiperDeps;
  }
): Promise<{ audio: Buffer; voiceId: string; voiceLabel: string }> {
  const cleanText = text.replace(/\s+/g, " ").trim().slice(0, 1200);
  if (!cleanText) {
    throw new Error("Text is required for local Piper speech synthesis.");
  }

  const env = options?.env ?? process.env;
  const deps = options?.deps ?? {};
  const status = await getLocalPiperStatus(env, deps);
  if (!status.available) {
    throw new Error(status.reason || "Local Piper TTS is unavailable.");
  }

  const paths = resolveLocalPiperPaths(env);
  const lengthScale = clampPiperLengthScale(options?.rate);
  const tempWav = path.join(os.tmpdir(), `ultron-piper-${randomUUID()}.wav`);
  const runPiper = deps.runPiper ?? defaultRunPiper;
  const readFile = deps.readFile ?? ((p) => fs.readFile(p));
  const unlink = deps.unlink ?? ((p) => fs.unlink(p));

  try {
    await runPiper({
      binaryPath: paths.binaryPath,
      cliArgs: [
        "--model",
        paths.modelPath,
        "--output_file",
        tempWav,
        "--length_scale",
        String(lengthScale),
        "--noise_scale",
        "0.55",
        "--noise_w",
        "0.7",
      ],
      inputText: cleanText,
      timeoutMs: 15000,
      signal: options?.signal,
    });

    const audio = await readFile(tempWav);
    if (!audio || audio.byteLength < 44) {
      throw new Error("Local Piper synthesis produced an empty audio stream.");
    }

    return {
      audio,
      voiceId: paths.voiceId,
      voiceLabel: status.voiceLabel,
    };
  } finally {
    await unlink(tempWav).catch(() => {});
  }
}

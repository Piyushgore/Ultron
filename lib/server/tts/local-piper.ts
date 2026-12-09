import { execFile as execFileCb } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_PIPER_CANDIDATE_ID,
  PIPER_VOICE_CANDIDATES,
  getPiperCandidateSpec,
  type PiperCandidateId,
} from "./voice-candidates";

export const DEFAULT_PIPER_VOICE_ID = DEFAULT_PIPER_CANDIDATE_ID;
export const DEFAULT_PIPER_VOICE_LABEL =
  getPiperCandidateSpec(DEFAULT_PIPER_CANDIDATE_ID).label;
export const DEFAULT_PIPER_LICENSE =
  getPiperCandidateSpec(DEFAULT_PIPER_CANDIDATE_ID).license;

export interface LocalPiperCandidateStatus {
  id: PiperCandidateId;
  label: string;
  accent: string;
  description: string;
  license: string;
  available: boolean;
}

export interface LocalPiperStatus {
  available: boolean;
  provider: "piper_local";
  voiceId: string;
  voiceLabel: string;
  license: string;
  candidates: LocalPiperCandidateStatus[];
  reason?: string;
}

export interface LocalPiperResolvedPaths {
  binaryPath: string;
  pythonPath: string;
  masterScriptPath: string;
  voicesDir: string;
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
  runMastering?: (args: {
    pythonPath: string;
    scriptPath: string;
    wavPath: string;
    timeoutMs: number;
    signal?: AbortSignal;
  }) => Promise<void>;
}

export function resolveLocalPiperPaths(
  env: Record<string, string | undefined> = process.env,
  candidateId?: string | null
): LocalPiperResolvedPaths {
  const home = os.homedir();
  const spec = getPiperCandidateSpec(candidateId);
  const binaryPath =
    env.ULTRON_PIPER_BIN?.trim() ||
    path.join(home, ".ultron-agent", "venv", "bin", "piper");
  const pythonPath =
    env.ULTRON_PYTHON_BIN?.trim() ||
    path.join(home, ".ultron-agent", "venv", "bin", "python");
  const masterScriptPath = path.join(
    process.cwd(),
    "lib",
    "server",
    "tts",
    "master_wav.py"
  );
  const voicesDir = path.join(home, ".ultron-agent", "voices", "piper");
  const modelPath =
    env.ULTRON_PIPER_MODEL?.trim() || path.join(voicesDir, spec.modelFile);
  const configPath = `${modelPath}.json`;

  return {
    binaryPath,
    pythonPath,
    masterScriptPath,
    voicesDir,
    modelPath,
    configPath,
    voiceId: spec.id,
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

function defaultRunMastering(args: {
  pythonPath: string;
  scriptPath: string;
  wavPath: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    execFileCb(
      args.pythonPath,
      [args.scriptPath, args.wavPath],
      {
        timeout: args.timeoutMs,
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
  });
}

export async function getLocalPiperStatus(
  env: Record<string, string | undefined> = process.env,
  deps: LocalPiperDeps = {}
): Promise<LocalPiperStatus> {
  const access = deps.access ?? ((p, mode) => fs.access(p, mode));
  const defaultPaths = resolveLocalPiperPaths(env, DEFAULT_PIPER_CANDIDATE_ID);

  let binaryReady = true;
  try {
    await access(defaultPaths.binaryPath, fsConstants.X_OK);
  } catch {
    binaryReady = false;
  }

  const candidateStatuses: LocalPiperCandidateStatus[] = await Promise.all(
    PIPER_VOICE_CANDIDATES.map(async (spec) => {
      if (!binaryReady) {
        return {
          id: spec.id,
          label: spec.label,
          accent: spec.accent,
          description: spec.description,
          license: spec.license,
          available: false,
        };
      }
      const paths = resolveLocalPiperPaths(env, spec.id);
      let modelReady = false;
      try {
        await access(paths.modelPath, fsConstants.R_OK);
        await access(paths.configPath, fsConstants.R_OK);
        modelReady = true;
      } catch {
        modelReady = false;
      }
      return {
        id: spec.id,
        label: spec.label,
        accent: spec.accent,
        description: spec.description,
        license: spec.license,
        available: modelReady,
      };
    })
  );

  if (!binaryReady) {
    return {
      available: false,
      provider: "piper_local",
      voiceId: DEFAULT_PIPER_VOICE_ID,
      voiceLabel: DEFAULT_PIPER_VOICE_LABEL,
      license: DEFAULT_PIPER_LICENSE,
      candidates: candidateStatuses,
      reason: "Local Piper TTS binary is not installed in the agent venv.",
    };
  }

  const anyReady = candidateStatuses.find((c) => c.available);
  if (!anyReady) {
    return {
      available: false,
      provider: "piper_local",
      voiceId: DEFAULT_PIPER_VOICE_ID,
      voiceLabel: DEFAULT_PIPER_VOICE_LABEL,
      license: DEFAULT_PIPER_LICENSE,
      candidates: candidateStatuses,
      reason: "Local Piper British male voice model files are not installed.",
    };
  }

  const preferred =
    candidateStatuses.find(
      (c) => c.id === DEFAULT_PIPER_CANDIDATE_ID && c.available
    ) ?? anyReady;

  return {
    available: true,
    provider: "piper_local",
    voiceId: preferred.id,
    voiceLabel: preferred.label,
    license: preferred.license,
    candidates: candidateStatuses,
  };
}

export function clampPiperLengthScale(
  rate?: number,
  baseLengthScale = 1.06
): number {
  const safeRate =
    typeof rate === "number" && Number.isFinite(rate)
      ? Math.min(1.4, Math.max(0.65, rate))
      : 1;
  const scaled = baseLengthScale / safeRate;
  return Number(Math.min(1.35, Math.max(0.75, scaled)).toFixed(3));
}

export async function synthesizeLocalPiperWav(
  text: string,
  options?: {
    rate?: number;
    candidateId?: string | null;
    mastering?: boolean;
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
  const spec = getPiperCandidateSpec(options?.candidateId);
  const status = await getLocalPiperStatus(env, deps);
  if (!status.available) {
    throw new Error(status.reason || "Local Piper TTS is unavailable.");
  }

  const paths = resolveLocalPiperPaths(env, spec.id);
  const lengthScale = clampPiperLengthScale(options?.rate, spec.lengthScale);
  const tempWav = path.join(os.tmpdir(), `ultron-piper-${randomUUID()}.wav`);
  const runPiper = deps.runPiper ?? defaultRunPiper;
  const readFile = deps.readFile ?? ((p) => fs.readFile(p));
  const unlink = deps.unlink ?? ((p) => fs.unlink(p));

  const cliArgs = [
    "--model",
    paths.modelPath,
    "--output_file",
    tempWav,
    "--length_scale",
    String(lengthScale),
    "--noise_scale",
    String(spec.noiseScale),
    "--noise_w",
    String(spec.noiseW),
  ];
  if (spec.speakerId !== null) {
    cliArgs.push("--speaker", String(spec.speakerId));
  }

  const shouldMaster =
    options?.mastering !== false && env.ULTRON_PIPER_MASTERING !== "0";

  try {
    await runPiper({
      binaryPath: paths.binaryPath,
      cliArgs,
      inputText: cleanText,
      timeoutMs: 15000,
      signal: options?.signal,
    });

    if (shouldMaster) {
      const access = deps.access ?? ((p, mode) => fs.access(p, mode));
      const runMastering = deps.runMastering ?? defaultRunMastering;
      try {
        await access(paths.pythonPath, fsConstants.X_OK);
        await access(paths.masterScriptPath, fsConstants.R_OK);
        await runMastering({
          pythonPath: paths.pythonPath,
          scriptPath: paths.masterScriptPath,
          wavPath: tempWav,
          timeoutMs: 8000,
          signal: options?.signal,
        });
      } catch {
        // Subtle mastering is optional; fall back to clean unmastered Piper WAV
      }
    }

    const audio = await readFile(tempWav);
    if (!audio || audio.byteLength < 44) {
      throw new Error("Local Piper synthesis produced an empty audio stream.");
    }

    return {
      audio,
      voiceId: spec.id,
      voiceLabel: spec.label,
    };
  } finally {
    await unlink(tempWav).catch(() => {});
  }
}

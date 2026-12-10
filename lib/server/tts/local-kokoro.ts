import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants as fsConstants, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_KOKORO_VOICE = "am_michael";
export const DEFAULT_KOKORO_LANG = "en-us";
export const DEFAULT_KOKORO_SPEED = 0.88;
export const DEFAULT_KOKORO_SENTENCE_PAUSE = 0.4;
export const DEFAULT_KOKORO_CLAUSE_PAUSE = 0.18;

export interface KokoroVoiceOption {
  id: string;
  label: string;
  accent: string;
  description: string;
}

// Strictly male voices only (no female voices)
export const APPROVED_KOKORO_VOICES: readonly KokoroVoiceOption[] = [
  {
    id: "am_michael",
    label: "ULTRON Cinematic Male (am_michael)",
    accent: "Deep Mature Male (Default)",
    description:
      "Primary ULTRON Kokoro voice: resonant, composed, deliberate pacing.",
  },
  {
    id: "bm_george",
    label: "ULTRON British Male (bm_george)",
    accent: "Refined British Male",
    description: "Warm British male baritone via Kokoro ONNX.",
  },
  {
    id: "bm_lewis",
    label: "ULTRON British Male (bm_lewis)",
    accent: "Articulate British Male",
    description: "Crisp, measured British male delivery via Kokoro ONNX.",
  },
  {
    id: "bm_daniel",
    label: "ULTRON British Male (bm_daniel)",
    accent: "Calm British Male",
    description: "Composed British male voice via Kokoro ONNX.",
  },
  {
    id: "am_adam",
    label: "ULTRON Authoritative Male (am_adam)",
    accent: "Deep Male",
    description: "Lower-register analytical male voice via Kokoro ONNX.",
  },
];

export interface LocalKokoroStatus {
  available: boolean;
  provider: "kokoro_local";
  voiceId: string;
  voiceLabel: string;
  lang: string;
  speed: number;
  sentencePause: number;
  clausePause: number;
  license: string;
  voices: readonly KokoroVoiceOption[];
  reason?: string;
}

export interface LocalKokoroResolvedPaths {
  pythonPath: string;
  modelPath: string;
  voicesPath: string;
  workerScriptPath: string;
}

export interface LocalKokoroDeps {
  access?: (targetPath: string, mode?: number) => Promise<void>;
  readFile?: (targetPath: string) => Promise<Buffer>;
  unlink?: (targetPath: string) => Promise<void>;
  runKokoro?: (args: {
    paths: LocalKokoroResolvedPaths;
    text: string;
    voice: string;
    lang: string;
    speed: number;
    sentencePause: number;
    clausePause: number;
    outputFile: string;
    signal?: AbortSignal;
  }) => Promise<void>;
}

export function resolveLocalKokoroPaths(
  env: Record<string, string | undefined> = process.env
): LocalKokoroResolvedPaths {
  const home = os.homedir();
  const pythonPath =
    env.ULTRON_KOKORO_PYTHON?.trim() ||
    path.join(home, ".ultron-agent", "venvs", "kokoro", "bin", "python");
  const modelPath =
    env.ULTRON_KOKORO_MODEL?.trim() ||
    path.join(home, ".ultron-agent", "voices", "kokoro", "kokoro-v1.0.int8.onnx");
  const voicesPath =
    env.ULTRON_KOKORO_VOICES?.trim() ||
    path.join(home, ".ultron-agent", "voices", "kokoro", "voices.bin");
  const workerScriptPath = path.join(
    process.cwd(),
    "lib",
    "server",
    "tts",
    "kokoro_worker.py"
  );

  return {
    pythonPath,
    modelPath,
    voicesPath,
    workerScriptPath,
  };
}

export function resolveKokoroVoice(requestedVoice?: string | null): KokoroVoiceOption {
  if (requestedVoice) {
    const match = APPROVED_KOKORO_VOICES.find((v) => v.id === requestedVoice);
    if (match) return match;
  }
  return APPROVED_KOKORO_VOICES[0];
}

export function clampKokoroSpeed(rate?: number): number {
  if (typeof rate !== "number" || !Number.isFinite(rate)) {
    return DEFAULT_KOKORO_SPEED;
  }
  // Map UI rate (default 0.95-1.0) gently around approved 0.88 speed
  const scaled = DEFAULT_KOKORO_SPEED * Math.min(1.4, Math.max(0.65, rate));
  return Number(Math.min(1.25, Math.max(0.65, scaled)).toFixed(3));
}

class PersistentKokoroWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private readyPromise: Promise<void> | null = null;
  private key = "";
  private buffer = "";
  private pending = new Map<
    string,
    { resolve: () => void; reject: (err: Error) => void }
  >();

  private reset(reason?: Error): void {
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // ignore kill errors
      }
      this.child = null;
    }
    this.readyPromise = null;
    this.key = "";
    this.buffer = "";
    for (const entry of this.pending.values()) {
      entry.reject(reason || new Error("Kokoro worker exited unexpectedly."));
    }
    this.pending.clear();
  }

  private ensureStarted(paths: LocalKokoroResolvedPaths): Promise<void> {
    const nextKey = `${paths.pythonPath}|${paths.modelPath}|${paths.voicesPath}|${paths.workerScriptPath}`;
    if (this.child && this.readyPromise && this.key === nextKey) {
      return this.readyPromise;
    }
    if (this.child) {
      this.reset(new Error("Kokoro worker restarted with updated configuration."));
    }

    this.key = nextKey;
    const child = spawn(
      paths.pythonPath,
      [paths.workerScriptPath, paths.modelPath, paths.voicesPath],
      {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          ...process.env,
          OMP_NUM_THREADS: "2",
          OPENBLAS_NUM_THREADS: "2",
          MKL_NUM_THREADS: "2",
        },
      }
    );
    this.child = child;
    let stderrTail = "";

    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      let readySettled = false;
      const startupTimer = setTimeout(() => {
        if (!readySettled) {
          readySettled = true;
          const err = new Error("Kokoro worker startup timed out.");
          this.reset(err);
          rejectReady(err);
        }
      }, 60_000);

      child.stderr.on("data", (chunk: Buffer) => {
        stderrTail = `${stderrTail}${chunk.toString()}`.slice(-1000);
      });

      child.stdout.on("data", (chunk: Buffer) => {
        this.buffer += chunk.toString();
        let idx = this.buffer.indexOf("\n");
        while (idx !== -1) {
          const line = this.buffer.slice(0, idx).trim();
          this.buffer = this.buffer.slice(idx + 1);
          idx = this.buffer.indexOf("\n");
          if (!line) continue;

          try {
            const msg = JSON.parse(line) as {
              ready?: boolean;
              id?: string;
              ok?: boolean;
              error?: string;
            };
            if (msg.ready && !readySettled) {
              readySettled = true;
              clearTimeout(startupTimer);
              resolveReady();
              continue;
            }
            if (msg.id && this.pending.has(msg.id)) {
              const handler = this.pending.get(msg.id)!;
              this.pending.delete(msg.id);
              if (msg.ok) {
                handler.resolve();
              } else {
                handler.reject(
                  new Error(msg.error || "Kokoro synthesis failed.")
                );
              }
            }
          } catch {
            // ignore non-JSON stdout lines
          }
        }
      });

      child.on("error", (err) => {
        clearTimeout(startupTimer);
        if (!readySettled) {
          readySettled = true;
          rejectReady(err);
        }
        this.reset(err);
      });

      child.on("exit", (code) => {
        clearTimeout(startupTimer);
        const err = new Error(
          `Kokoro worker exited with code ${code ?? "unknown"}${
            stderrTail ? `: ${stderrTail.trim()}` : ""
          }`
        );
        if (!readySettled) {
          readySettled = true;
          rejectReady(err);
        }
        this.reset(err);
      });
    });

    return this.readyPromise;
  }

  async synthesize(args: {
    paths: LocalKokoroResolvedPaths;
    text: string;
    voice: string;
    lang: string;
    speed: number;
    sentencePause: number;
    clausePause: number;
    outputFile: string;
    signal?: AbortSignal;
  }): Promise<void> {
    if (args.signal?.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    await this.ensureStarted(args.paths);
    if (!this.child || !this.child.stdin.writable) {
      throw new Error("Kokoro worker is not writable.");
    }

    const reqId = randomUUID();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(reqId);
        reject(new Error("Kokoro inference timed out."));
      }, 45_000);

      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(reqId);
        const abortErr = new Error("Aborted");
        abortErr.name = "AbortError";
        reject(abortErr);
      };

      args.signal?.addEventListener("abort", onAbort, { once: true });

      this.pending.set(reqId, {
        resolve: () => {
          clearTimeout(timer);
          args.signal?.removeEventListener("abort", onAbort);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          args.signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      });

      const payload = JSON.stringify({
        id: reqId,
        text: args.text,
        voice: args.voice,
        lang: args.lang,
        speed: args.speed,
        sentence_pause: args.sentencePause,
        clause_pause: args.clausePause,
        output_file: args.outputFile,
      });
      this.child!.stdin.write(`${payload}\n`);
    });
  }
}

const sharedWorker = new PersistentKokoroWorker();
let inferenceQueue: Promise<unknown> = Promise.resolve();

function runSequentially<T>(task: () => Promise<T>): Promise<T> {
  const next = inferenceQueue.then(task, task);
  inferenceQueue = next.catch(() => {});
  return next;
}

async function resolveAccessibleKokoroPaths(
  env: Record<string, string | undefined>,
  access: (targetPath: string, mode?: number) => Promise<void>
): Promise<{
  paths: LocalKokoroResolvedPaths;
  pythonOk: boolean;
  filesOk: boolean;
}> {
  const base = resolveLocalKokoroPaths(env);
  const home = os.homedir();

  const pythonCandidates = env.ULTRON_KOKORO_PYTHON?.trim()
    ? [base.pythonPath]
    : [
        base.pythonPath,
        path.join(home, ".ultron-agent", "venvs", "kokoro", "bin", "python3"),
      ];

  let resolvedPython = base.pythonPath;
  let pythonOk = false;
  for (const candidate of pythonCandidates) {
    try {
      await access(candidate, fsConstants.X_OK);
      resolvedPython = candidate;
      pythonOk = true;
      break;
    } catch {
      // try next candidate
    }
  }

  const workerCandidates = [
    base.workerScriptPath,
    path.join(
      home,
      "Desktop",
      "ultron-app",
      "lib",
      "server",
      "tts",
      "kokoro_worker.py"
    ),
  ];
  let resolvedWorker = base.workerScriptPath;
  let workerOk = false;
  for (const candidate of workerCandidates) {
    try {
      await access(candidate, fsConstants.R_OK);
      resolvedWorker = candidate;
      workerOk = true;
      break;
    } catch {
      // try next candidate
    }
  }

  let filesOk = workerOk;
  if (filesOk) {
    try {
      await access(base.modelPath, fsConstants.R_OK);
      await access(base.voicesPath, fsConstants.R_OK);
    } catch {
      filesOk = false;
    }
  }

  return {
    paths: {
      ...base,
      pythonPath: resolvedPython,
      workerScriptPath: resolvedWorker,
    },
    pythonOk,
    filesOk,
  };
}

export async function getLocalKokoroStatus(
  env: Record<string, string | undefined> = process.env,
  deps: LocalKokoroDeps = {}
): Promise<LocalKokoroStatus> {
  const access = deps.access ?? ((p, mode) => fs.access(p, mode));
  const { pythonOk, filesOk } = await resolveAccessibleKokoroPaths(env, access);
  const defaultVoice = resolveKokoroVoice(DEFAULT_KOKORO_VOICE);

  const baseStatus = {
    provider: "kokoro_local" as const,
    voiceId: defaultVoice.id,
    voiceLabel: defaultVoice.label,
    lang: DEFAULT_KOKORO_LANG,
    speed: DEFAULT_KOKORO_SPEED,
    sentencePause: DEFAULT_KOKORO_SENTENCE_PAUSE,
    clausePause: DEFAULT_KOKORO_CLAUSE_PAUSE,
    license: "Apache 2.0 (Kokoro-82M / kokoro-onnx)",
    voices: APPROVED_KOKORO_VOICES,
  };

  if (!pythonOk) {
    return {
      ...baseStatus,
      available: false,
      reason:
        env.VERCEL === "1"
          ? "Local Kokoro TTS requires running ULTRON locally on the Linux host (unavailable in cloud deployments)."
          : "Local Kokoro Python environment is not installed.",
    };
  }

  if (!filesOk) {
    return {
      ...baseStatus,
      available: false,
      reason: "Local Kokoro ONNX model or voices.bin file is missing.",
    };
  }

  return {
    ...baseStatus,
    available: true,
  };
}

export async function synthesizeLocalKokoroWav(
  text: string,
  options?: {
    voice?: string | null;
    rate?: number;
    signal?: AbortSignal;
    env?: Record<string, string | undefined>;
    deps?: LocalKokoroDeps;
  }
): Promise<{ audio: Buffer; voiceId: string; voiceLabel: string }> {
  const cleanText = text.replace(/\s+/g, " ").trim().slice(0, 1200);
  if (!cleanText) {
    throw new Error("Text is required for Kokoro speech synthesis.");
  }

  const env = options?.env ?? process.env;
  const deps = options?.deps ?? {};
  const access = deps.access ?? ((p, mode) => fs.access(p, mode));
  const { paths, pythonOk, filesOk } = await resolveAccessibleKokoroPaths(env, access);
  if (!pythonOk || !filesOk) {
    const status = await getLocalKokoroStatus(env, deps);
    throw new Error(status.reason || "Local Kokoro TTS is unavailable.");
  }

  const voiceSpec = resolveKokoroVoice(options?.voice);
  const speed = clampKokoroSpeed(options?.rate);
  const runKokoro = deps.runKokoro ?? ((args) => sharedWorker.synthesize(args));
  const readFile = deps.readFile ?? ((p) => fs.readFile(p));
  const unlink = deps.unlink ?? ((p) => fs.unlink(p));

  return runSequentially(async () => {
    if (options?.signal?.aborted) {
      const abortErr = new Error("Aborted");
      abortErr.name = "AbortError";
      throw abortErr;
    }

    const tempWav = path.join(os.tmpdir(), `ultron-kokoro-${randomUUID()}.wav`);
    try {
      await runKokoro({
        paths,
        text: cleanText,
        voice: voiceSpec.id,
        lang: DEFAULT_KOKORO_LANG,
        speed,
        sentencePause: DEFAULT_KOKORO_SENTENCE_PAUSE,
        clausePause: DEFAULT_KOKORO_CLAUSE_PAUSE,
        outputFile: tempWav,
        signal: options?.signal,
      });

      const audio = await readFile(tempWav);
      if (!audio || audio.byteLength < 44) {
        throw new Error("Local Kokoro synthesis produced an empty audio stream.");
      }

      return {
        audio,
        voiceId: voiceSpec.id,
        voiceLabel: voiceSpec.label,
      };
    } finally {
      await unlink(tempWav).catch(() => {});
    }
  });
}

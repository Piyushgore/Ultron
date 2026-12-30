import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { inspectWavAndEncode8kMulawFrames } from "./audio-codec.mjs";

const execFileAsync = promisify(execFile);

const HOME_DIR = os.homedir();
const AGENT_DIR = path.join(HOME_DIR, ".ultron-agent");
const KOKORO_PY = path.join(AGENT_DIR, "venvs", "kokoro", "bin", "python");
const KOKORO_MODEL = path.join(AGENT_DIR, "voices", "kokoro", "kokoro-v1.0.int8.onnx");
const KOKORO_VOICES = path.join(AGENT_DIR, "voices", "kokoro", "voices.bin");
const PIPER_BIN = path.join(AGENT_DIR, "venv", "bin", "piper");
const PIPER_PY = path.join(AGENT_DIR, "venv", "bin", "python");
const PIPER_DIR = path.join(AGENT_DIR, "voices", "piper");

const DEFAULT_KOKORO_TIMEOUT_MS = 30_000;
const DEFAULT_PIPER_TIMEOUT_MS = 20_000;
const KOKORO_COOLDOWN_MS = 5 * 60_000;
const WORKER_IDLE_MS = 5 * 60_000;

const PIPER_CANDIDATE_SPECS = {
  northern_english_male: {
    id: "northern_english_male",
    modelFile: "en_GB-northern_english_male-medium.onnx",
    speakerId: null,
    lengthScale: 0.96,
    noiseScale: 0.5,
    noiseW: 0.65,
  },
  aru_05: {
    id: "aru_05",
    modelFile: "en_GB-aru-medium.onnx",
    speakerId: 7,
    lengthScale: 0.96,
    noiseScale: 0.45,
    noiseW: 0.35,
  },
  aru_01: {
    id: "aru_01",
    modelFile: "en_GB-aru-medium.onnx",
    speakerId: 3,
    lengthScale: 0.96,
    noiseScale: 0.45,
    noiseW: 0.35,
  },
  vctk_p226: {
    id: "vctk_p226",
    modelFile: "en_GB-vctk-medium.onnx",
    speakerId: 95,
    lengthScale: 0.96,
    noiseScale: 0.333,
    noiseW: 0.5,
  },
  vctk_p243: {
    id: "vctk_p243",
    modelFile: "en_GB-vctk-medium.onnx",
    speakerId: 81,
    lengthScale: 0.96,
    noiseScale: 0.333,
    noiseW: 0.5,
  },
};

const PIPER_WORKER_PY = [
  "import json, sys, wave",
  "from piper import PiperVoice, SynthesisConfig",
  "voices = {}",
  "for line in sys.stdin:",
  "    line = line.strip()",
  "    if not line:",
  "        continue",
  "    req = json.loads(line)",
  "    rid = req.get('id')",
  "    try:",
  "        model = req['model']",
  "        if model not in voices:",
  "            voices[model] = PiperVoice.load(model)",
  "        text = req.get('text', '')",
  "        out = req.get('out', '')",
  "        if text and out:",
  "            syn = SynthesisConfig(",
  "                speaker_id=req.get('speakerId'),",
  "                length_scale=req.get('lengthScale', 0.96),",
  "                noise_scale=req.get('noiseScale', 0.5),",
  "                noise_w_scale=req.get('noiseW', 0.65),",
  "                sentence_silence=0.12,",
  "            )",
  "            with wave.open(out, 'wb') as w:",
  "                voices[model].synthesize_wav(text, w, syn_config=syn)",
  "        sys.stdout.write(json.dumps({'id': rid, 'ok': True}) + '\\n')",
  "        sys.stdout.flush()",
  "    except Exception as e:",
  "        sys.stdout.write(json.dumps({'id': rid, 'ok': False, 'error': str(e)[-250:]}) + '\\n')",
  "        sys.stdout.flush()",
].join("\n");

let ttsQueueTail = Promise.resolve();
let kokoroCooldownUntil = 0;
let piperWorker = null;
let piperIdleTimer = null;

function sanitizeSubprocessOutput(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(-300);
}

function classifyExecFailure(err, timeoutMs) {
  const code = err?.code ?? null;
  const signal = err?.signal ?? null;
  const killed = Boolean(err?.killed);
  const timedOut = Boolean((killed && signal === "SIGTERM") || code === "ETIMEDOUT");
  const stderr = sanitizeSubprocessOutput(err?.stderr);
  const stdout = sanitizeSubprocessOutput(err?.stdout);

  let reason = "SUBPROCESS_FAILED";
  if (timedOut) {
    reason = `TIMEOUT_${timeoutMs}MS`;
  } else if (signal === "SIGKILL") {
    reason = "SIGKILL_OOM_OR_KILLED";
  } else if (code === "ENOENT") {
    reason = "BINARY_MISSING";
  } else if (signal) {
    reason = `SIGNAL_${signal}`;
  } else if (typeof code === "number") {
    reason = `EXIT_${code}`;
  }

  return { reason, code, signal, killed, timedOut, stderr, stdout };
}

export function resolvePiperVoiceSpec(candidateId) {
  const key = String(candidateId || "northern_english_male").trim();
  const spec = PIPER_CANDIDATE_SPECS[key] || PIPER_CANDIDATE_SPECS.northern_english_male;
  if (fs.existsSync(PIPER_DIR)) {
    const specPath = path.join(PIPER_DIR, spec.modelFile);
    if (fs.existsSync(specPath)) {
      return { ...spec, modelPath: specPath };
    }
    if (candidateId) {
      const exact = path.join(PIPER_DIR, `${candidateId}.onnx`);
      if (fs.existsSync(exact)) {
        return {
          id: key,
          modelFile: `${candidateId}.onnx`,
          modelPath: exact,
          speakerId: null,
          lengthScale: 0.96,
          noiseScale: 0.5,
          noiseW: 0.65,
        };
      }
    }
    for (const fallbackSpec of [
      PIPER_CANDIDATE_SPECS.northern_english_male,
      PIPER_CANDIDATE_SPECS.aru_05,
      PIPER_CANDIDATE_SPECS.vctk_p226,
    ]) {
      const p = path.join(PIPER_DIR, fallbackSpec.modelFile);
      if (fs.existsSync(p)) {
        return { ...fallbackSpec, modelPath: p };
      }
    }
    const southern = path.join(
      PIPER_DIR,
      "southern-english-male",
      "en_GB-southern_english_male-medium.onnx"
    );
    if (fs.existsSync(southern)) {
      return {
        id: "southern_english_male",
        modelFile: "en_GB-southern_english_male-medium.onnx",
        modelPath: southern,
        speakerId: null,
        lengthScale: 0.96,
        noiseScale: 0.5,
        noiseW: 0.65,
      };
    }
  }
  return null;
}

export function findPiperModel(candidateId) {
  return resolvePiperVoiceSpec(candidateId)?.modelPath || null;
}

export function normalizeHostTtsPreference(rawPref) {
  const pref = String(rawPref || "auto").toLowerCase();
  if (pref === "kokoro" || pref === "kokoro_local") return "kokoro";
  if (pref === "piper" || pref === "piper_local") return "piper";
  return "auto";
}

function stopPiperWorker() {
  if (piperIdleTimer) {
    clearTimeout(piperIdleTimer);
    piperIdleTimer = null;
  }
  if (piperWorker) {
    const w = piperWorker;
    piperWorker = null;
    try {
      w.rl?.close();
    } catch {
      // ignore
    }
    try {
      w.proc.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
}

function schedulePiperIdleShutdown() {
  if (piperIdleTimer) clearTimeout(piperIdleTimer);
  piperIdleTimer = setTimeout(() => {
    stopPiperWorker();
  }, WORKER_IDLE_MS);
  piperIdleTimer.unref?.();
}

function ensurePiperWorker() {
  if (piperWorker && !piperWorker.proc.killed && piperWorker.proc.exitCode === null) {
    schedulePiperIdleShutdown();
    return piperWorker;
  }
  const proc = spawn(PIPER_PY, ["-u", "-c", PIPER_WORKER_PY], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let stderrTail = "";
  proc.stderr.on("data", (chunk) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(-600);
  });
  const pending = new Map();
  const rl = readline.createInterface({ input: proc.stdout });
  rl.on("line", (line) => {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    const entry = pending.get(msg.id);
    if (!entry) return;
    pending.delete(msg.id);
    entry.resolve(msg);
  });
  proc.on("exit", (code, signal) => {
    if (piperWorker?.proc === proc) {
      piperWorker = null;
    }
    for (const entry of pending.values()) {
      const err = new Error("Piper worker exited");
      err.code = code;
      err.signal = signal;
      err.stderr = stderrTail;
      entry.reject(err);
    }
    pending.clear();
  });
  piperWorker = { proc, rl, pending, getStderr: () => stderrTail };
  schedulePiperIdleShutdown();
  return piperWorker;
}

async function runPersistentPiper({ cleanText, piperSpec, timeoutMs, signal }) {
  const worker = ensurePiperWorker();
  const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const tmpWav = cleanText
    ? path.join(os.tmpdir(), `ultron-voip-piper-${process.pid}-${reqId}.wav`)
    : "";

  try {
    await new Promise((resolve, reject) => {
      let timer = null;
      const onAbort = () => {
        if (timer) clearTimeout(timer);
        worker.pending.delete(reqId);
        stopPiperWorker();
        const err = new Error("Aborted");
        err.name = "AbortError";
        reject(err);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });

      timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        worker.pending.delete(reqId);
        stopPiperWorker();
        const err = new Error("Piper worker timed out");
        err.code = "ETIMEDOUT";
        err.killed = true;
        err.signal = "SIGTERM";
        err.stderr = worker.getStderr();
        reject(err);
      }, timeoutMs);

      worker.pending.set(reqId, {
        resolve: (msg) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          if (!msg.ok) {
            const err = new Error(msg.error || "Piper worker error");
            err.code = 1;
            err.stderr = msg.error || worker.getStderr();
            reject(err);
            return;
          }
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
          reject(err);
        },
      });

      worker.proc.stdin.write(
        JSON.stringify({
          id: reqId,
          model: piperSpec.modelPath,
          speakerId: piperSpec.speakerId ?? null,
          lengthScale: piperSpec.lengthScale ?? 0.96,
          noiseScale: piperSpec.noiseScale ?? 0.5,
          noiseW: piperSpec.noiseW ?? 0.65,
          text: cleanText,
          out: tmpWav,
        }) + "\n"
      );
    });

    return tmpWav ? fs.readFileSync(tmpWav) : Buffer.alloc(0);
  } finally {
    if (tmpWav) {
      try {
        fs.unlinkSync(tmpWav);
      } catch {
        // ignore
      }
    }
  }
}

export function resetLocalTtsStateForTests() {
  ttsQueueTail = Promise.resolve();
  kokoroCooldownUntil = 0;
  stopPiperWorker();
}

export function warmupLocalTts(options = {}) {
  const pref = normalizeHostTtsPreference(options.ttsProviderPreference);
  if (pref === "kokoro") return;
  if (!fs.existsSync(PIPER_PY)) return;
  const piperSpec = resolvePiperVoiceSpec(options.piperCandidateId);
  if (!piperSpec) return;
  void enqueueSerializedTts(async () => {
    try {
      await runPersistentPiper({
        cleanText: "",
        piperSpec,
        timeoutMs: DEFAULT_PIPER_TIMEOUT_MS,
        signal: null,
      });
      options.log?.("tts.piper_warmed", {
        callId: options.callId || null,
        voiceId: piperSpec.id,
      });
    } catch {
      // ignore warmup errors; synthesis path will log if real failure occurs
    }
  });
}

async function runDefaultKokoro({ cleanText, kokoroVoiceId, timeoutMs, signal }) {
  if (!fs.existsSync(KOKORO_PY)) {
    const err = new Error("Kokoro Python binary missing");
    err.code = "BINARY_MISSING";
    throw err;
  }
  if (!fs.existsSync(KOKORO_MODEL) || !fs.existsSync(KOKORO_VOICES)) {
    const err = new Error("Kokoro model or voice pack missing");
    err.code = "MODEL_MISSING";
    throw err;
  }
  const tmpWav = path.join(
    os.tmpdir(),
    `ultron-voip-kokoro-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`
  );
  try {
    await execFileAsync(
      KOKORO_PY,
      [
        "-c",
        [
          "import sys, soundfile as sf",
          "from kokoro_onnx import Kokoro",
          "k = Kokoro(sys.argv[1], sys.argv[2])",
          "s, sr = k.create(sys.argv[3], voice=sys.argv[4], speed=0.88, lang='en-us')",
          "sf.write(sys.argv[5], s, sr, format='WAV', subtype='PCM_16')",
        ].join("\n"),
        KOKORO_MODEL,
        KOKORO_VOICES,
        cleanText,
        kokoroVoiceId,
        tmpWav,
      ],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, signal }
    );
    return fs.readFileSync(tmpWav);
  } finally {
    try {
      fs.unlinkSync(tmpWav);
    } catch {
      // ignore cleanup error
    }
  }
}

async function runDefaultPiper({ cleanText, piperCandidateId, timeoutMs, signal }) {
  const piperSpec = resolvePiperVoiceSpec(piperCandidateId);
  if (!piperSpec) {
    const err = new Error("Piper voice model missing");
    err.code = "MODEL_MISSING";
    throw err;
  }
  if (fs.existsSync(PIPER_PY)) {
    return runPersistentPiper({ cleanText, piperSpec, timeoutMs, signal });
  }
  if (!fs.existsSync(PIPER_BIN)) {
    const err = new Error("Piper binary missing");
    err.code = "BINARY_MISSING";
    throw err;
  }
  const tmpWav = path.join(
    os.tmpdir(),
    `ultron-voip-piper-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`
  );
  try {
    await execFileAsync(
      "bash",
      [
        "-lc",
        `printf '%s' "$1" | "$2" --model "$3" --output_file "$4"`,
        "_",
        cleanText,
        PIPER_BIN,
        piperSpec.modelPath,
        tmpWav,
      ],
      { timeout: timeoutMs, maxBuffer: 1024 * 1024, signal }
    );
    return fs.readFileSync(tmpWav);
  } finally {
    try {
      fs.unlinkSync(tmpWav);
    } catch {
      // ignore cleanup error
    }
  }
}

function enqueueSerializedTts(taskFn) {
  const run = ttsQueueTail.then(taskFn, taskFn);
  ttsQueueTail = run.catch(() => {});
  return run;
}

/**
 * Synthesizes assistant speech locally using serialized low-latency Piper-first (or explicit Kokoro)
 * fallback, returning structured WAV metadata or detailed failure diagnostics without logging text/secrets.
 */
export async function synthesizeAssistantSpeechLocalWav(text, options = {}) {
  const cleanText = String(text || "").trim().slice(0, 600);
  if (!cleanText) {
    return { ok: false, reason: "EMPTY_TEXT", errors: [] };
  }
  if (options.signal?.aborted) {
    return { ok: false, cancelled: true, reason: "TTS_CANCELLED", errors: [] };
  }

  return enqueueSerializedTts(async () => {
    if (options.signal?.aborted) {
      return { ok: false, cancelled: true, reason: "TTS_CANCELLED", errors: [] };
    }

    const pref = normalizeHostTtsPreference(options.ttsProviderPreference);
    const kokoroVoiceId = String(options.kokoroVoiceId || "am_michael");
    const kokoroTimeoutMs = Number(options.kokoroTimeoutMs || DEFAULT_KOKORO_TIMEOUT_MS);
    const piperTimeoutMs = Number(options.piperTimeoutMs || DEFAULT_PIPER_TIMEOUT_MS);
    const cooldownMs = Number(options.cooldownMs ?? KOKORO_COOLDOWN_MS);
    const kokoroExec = options.executors?.kokoro || runDefaultKokoro;
    const piperExec = options.executors?.piper || runDefaultPiper;
    const log = typeof options.log === "function" ? options.log : null;

    // For real-time VoIP ('auto'), Piper warm synthesis (~1s) is ~10x faster than Kokoro (~10-25s on CPU).
    // Only try Kokoro first when explicitly requested by preference.
    const order =
      pref === "kokoro"
        ? ["kokoro_local", "piper_local"]
        : ["piper_local", "kokoro_local"];

    const errors = [];

    for (const provider of order) {
      if (options.signal?.aborted) {
        return { ok: false, cancelled: true, reason: "TTS_CANCELLED", errors };
      }

      if (provider === "kokoro_local" && Date.now() < kokoroCooldownUntil) {
        errors.push({
          provider,
          reason: "KOKORO_COOLDOWN_ACTIVE",
          code: null,
          signal: null,
          killed: false,
          timedOut: false,
          stderr: "",
          stdout: "",
        });
        continue;
      }

      const timeoutMs = provider === "kokoro_local" ? kokoroTimeoutMs : piperTimeoutMs;
      const startedAt = Date.now();
      try {
        const wav =
          provider === "kokoro_local"
            ? await kokoroExec({
                cleanText,
                kokoroVoiceId,
                timeoutMs,
                signal: options.signal,
              })
            : await piperExec({
                cleanText,
                piperCandidateId: options.piperCandidateId,
                timeoutMs,
                signal: options.signal,
              });

        const durationMs = Date.now() - startedAt;
        let inspected;
        try {
          inspected = inspectWavAndEncode8kMulawFrames(wav);
        } catch (wavErr) {
          const reason = wavErr instanceof Error ? wavErr.message : "INVALID_WAV";
          const failure = {
            provider,
            reason,
            code: null,
            signal: null,
            killed: false,
            timedOut: false,
            stderr: `wavBytes=${Buffer.isBuffer(wav) ? wav.length : 0}`,
            stdout: "",
          };
          errors.push(failure);
          log?.("tts.wav_invalid", {
            callId: options.callId,
            provider,
            durationMs,
            reason,
          });
          continue;
        }
        if (!inspected?.frames?.length) {
          const failure = {
            provider,
            reason: "EMPTY_PCMU_FRAMES",
            code: null,
            signal: null,
            killed: false,
            timedOut: false,
            stderr: `wavBytes=${Buffer.isBuffer(wav) ? wav.length : 0}`,
            stdout: "",
          };
          errors.push(failure);
          log?.("tts.wav_invalid", {
            callId: options.callId,
            provider,
            durationMs,
            reason: failure.reason,
          });
          continue;
        }

        const metadata = {
          sampleRate: inspected.sampleRate,
          channels: inspected.channels,
          bitsPerSample: inspected.bitsPerSample,
          dataBytes: wav.length,
          audioDurationMs: Math.round((inspected.durationSec || 0) * 1000),
          pcmuFrames: inspected.frames.length,
          pcmuBytes: inspected.frames.length * 160,
        };

        log?.("tts.synth_ok", {
          callId: options.callId,
          provider,
          durationMs,
          ...metadata,
        });

        return {
          ok: true,
          wav,
          provider,
          durationMs,
          metadata,
          errors,
        };
      } catch (err) {
        if (options.signal?.aborted || err?.name === "AbortError") {
          return { ok: false, cancelled: true, reason: "TTS_CANCELLED", errors };
        }
        const durationMs = Date.now() - startedAt;
        const detail =
          err?.code === "BINARY_MISSING" || err?.code === "MODEL_MISSING"
            ? {
                reason: err.code,
                code: err.code,
                signal: null,
                killed: false,
                timedOut: false,
                stderr: sanitizeSubprocessOutput(err.message),
                stdout: "",
              }
            : classifyExecFailure(err, timeoutMs);

        if (
          provider === "kokoro_local" &&
          (detail.signal === "SIGKILL" ||
            detail.timedOut ||
            detail.reason === "BINARY_MISSING" ||
            detail.reason === "MODEL_MISSING")
        ) {
          kokoroCooldownUntil = Date.now() + cooldownMs;
        }

        errors.push({ provider, ...detail });
        log?.("tts.provider_failed", {
          callId: options.callId,
          provider,
          durationMs,
          ...detail,
        });
      }
    }

    return {
      ok: false,
      reason: "ALL_LOCAL_TTS_FAILED",
      errors,
    };
  });
}

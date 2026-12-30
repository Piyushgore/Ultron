import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inspectWavAndEncode8kMulawFrames } from "./audio-codec.mjs";

const execFileAsync = promisify(execFile);

const HOME_DIR = os.homedir();
const AGENT_DIR = path.join(HOME_DIR, ".ultron-agent");
const KOKORO_PY = path.join(AGENT_DIR, "venvs", "kokoro", "bin", "python");
const KOKORO_MODEL = path.join(AGENT_DIR, "voices", "kokoro", "kokoro-v1.0.int8.onnx");
const KOKORO_VOICES = path.join(AGENT_DIR, "voices", "kokoro", "voices.bin");
const PIPER_BIN = path.join(AGENT_DIR, "venv", "bin", "piper");
const PIPER_DIR = path.join(AGENT_DIR, "voices", "piper");

const DEFAULT_KOKORO_TIMEOUT_MS = 30_000;
const DEFAULT_PIPER_TIMEOUT_MS = 20_000;
const KOKORO_COOLDOWN_MS = 5 * 60_000;

let ttsQueueTail = Promise.resolve();
let kokoroCooldownUntil = 0;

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

export function findPiperModel(candidateId) {
  if (!fs.existsSync(PIPER_DIR)) return null;
  if (candidateId) {
    const exact = path.join(PIPER_DIR, `${candidateId}.onnx`);
    if (fs.existsSync(exact)) return exact;
  }
  for (const preferred of [
    "en_GB-aru-medium.onnx",
    "en_GB-cori-medium.onnx",
    "en_GB-northern_english_male-medium.onnx",
  ]) {
    const p = path.join(PIPER_DIR, preferred);
    if (fs.existsSync(p)) return p;
  }
  const files = fs.readdirSync(PIPER_DIR).filter((f) => f.endsWith(".onnx"));
  return files.length > 0 ? path.join(PIPER_DIR, files[0]) : null;
}

export function normalizeHostTtsPreference(rawPref) {
  const pref = String(rawPref || "auto").toLowerCase();
  if (pref === "kokoro" || pref === "kokoro_local") return "kokoro";
  if (pref === "piper" || pref === "piper_local") return "piper";
  return "auto";
}

export function resetLocalTtsStateForTests() {
  ttsQueueTail = Promise.resolve();
  kokoroCooldownUntil = 0;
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
  if (!fs.existsSync(PIPER_BIN)) {
    const err = new Error("Piper binary missing");
    err.code = "BINARY_MISSING";
    throw err;
  }
  const piperModel = findPiperModel(piperCandidateId);
  if (!piperModel) {
    const err = new Error("Piper voice model missing");
    err.code = "MODEL_MISSING";
    throw err;
  }
  const tmpWav = path.join(
    os.tmpdir(),
    `ultron-voip-piper-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.wav`
  );
  try {
    await execFileAsync(
      "bash",
      ["-lc", `printf '%s' "$1" | "$2" --model "$3" --output_file "$4"`, "_", cleanText, PIPER_BIN, piperModel, tmpWav],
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
 * Synthesizes assistant speech locally using serialized Kokoro -> Piper fallback,
 * returning structured WAV metadata or detailed failure diagnostics without logging text/secrets.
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

    const order =
      pref === "piper"
        ? ["piper_local", "kokoro_local"]
        : ["kokoro_local", "piper_local"];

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

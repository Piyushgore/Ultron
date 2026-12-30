import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KOKORO_PY = path.join(os.homedir(), ".ultron-agent", "venvs", "kokoro", "bin", "python");
const KOKORO_MODEL = path.join(os.homedir(), ".ultron-agent", "voices", "kokoro", "kokoro-v1.0.int8.onnx");
const KOKORO_VOICES = path.join(os.homedir(), ".ultron-agent", "voices", "kokoro", "voices.bin");

const PIPER_BIN = path.join(os.homedir(), ".ultron-agent", "venv", "bin", "piper");
const PIPER_DIR = path.join(os.homedir(), ".ultron-agent", "voices", "piper");

function logTts(event, meta = {}) {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      scope: "ultron-voip-tts",
      event,
      ...meta,
    })
  );
}

function findPiperModel(candidateId) {
  if (!fs.existsSync(PIPER_DIR)) return null;
  const files = fs.readdirSync(PIPER_DIR).filter((f) => f.endsWith(".onnx"));
  if (files.length === 0) return null;
  if (candidateId) {
    const exact = files.find((f) => f.includes(candidateId));
    if (exact) return path.join(PIPER_DIR, exact);
  }
  const preferred =
    files.find((f) => f.includes("northern_english_male") || f.includes("aru") || f.includes("alan")) ||
    files[0];
  return path.join(PIPER_DIR, preferred);
}

function normalizeHostTtsPreference(rawPref) {
  if (rawPref === "kokoro_local" || rawPref === "piper_local") {
    return rawPref;
  }
  // Browser/cloud-only preferences (e.g. kokoro_web, browser_speech) map to 'auto' on Linux host
  return "auto";
}

export async function synthesizeAssistantSpeechLocalWav(
  text,
  options = {}
) {
  const cleanText = String(text || "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (!cleanText) return null;

  const pref = normalizeHostTtsPreference(options.ttsProviderPreference);
  const tmpWav = path.join(os.tmpdir(), `ultron-voip-tts-${Date.now()}.wav`);

  if (
    (pref === "auto" || pref === "kokoro_local") &&
    fs.existsSync(KOKORO_PY) &&
    fs.existsSync(KOKORO_MODEL) &&
    fs.existsSync(KOKORO_VOICES)
  ) {
    try {
      const voiceId = options.kokoroVoiceId || "am_michael";
      await new Promise((resolve, reject) => {
        execFile(
          KOKORO_PY,
          [
            "-c",
            `
import soundfile as sf
from kokoro_onnx import Kokoro
k = Kokoro(${JSON.stringify(KOKORO_MODEL)}, ${JSON.stringify(KOKORO_VOICES)})
samples, sr = k.create(${JSON.stringify(cleanText)}, voice=${JSON.stringify(voiceId)}, speed=0.92, lang="en-us")
sf.write(${JSON.stringify(tmpWav)}, samples, sr, subtype="PCM_16")
`,
          ],
          { timeout: 25_000 },
          (err, _stdout, stderr) => {
            if (err) {
              const detail = `${err.message} ${stderr || ""}`.trim().slice(0, 220);
              reject(new Error(detail));
              return;
            }
            resolve();
          }
        );
      });
      if (fs.existsSync(tmpWav)) {
        const buf = fs.readFileSync(tmpWav);
        fs.unlinkSync(tmpWav);
        if (buf.length > 44) {
          logTts("tts.kokoro_ok", { wavBytes: buf.length, voiceId });
          return { wav: buf, provider: "kokoro_local" };
        }
      }
    } catch (err) {
      if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
      logTts("tts.kokoro_failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const piperModel = findPiperModel(options.piperCandidateId);
  if ((pref === "auto" || pref === "piper_local") && fs.existsSync(PIPER_BIN) && piperModel) {
    try {
      await new Promise((resolve, reject) => {
        const child = execFile(
          PIPER_BIN,
          ["--model", piperModel, "--output_file", tmpWav],
          { timeout: 20_000 },
          (err, _stdout, stderr) => {
            if (err) {
              const detail = `${err.message} ${stderr || ""}`.trim().slice(0, 220);
              reject(new Error(detail));
              return;
            }
            resolve();
          }
        );
        child.stdin?.write(cleanText);
        child.stdin?.end();
      });
      if (fs.existsSync(tmpWav)) {
        const buf = fs.readFileSync(tmpWav);
        fs.unlinkSync(tmpWav);
        if (buf.length > 44) {
          logTts("tts.piper_ok", {
            wavBytes: buf.length,
            model: path.basename(piperModel),
          });
          return { wav: buf, provider: "piper_local" };
        }
      }
    } catch (err) {
      if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
      logTts("tts.piper_failed", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  logTts("tts.unavailable", { pref });
  return null;
}

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const KOKORO_PY = path.join(os.homedir(), ".ultron-agent", "venvs", "kokoro", "bin", "python");
const KOKORO_MODEL = path.join(os.homedir(), ".ultron-agent", "voices", "kokoro", "kokoro-v1.0.int8.onnx");
const KOKORO_VOICES = path.join(os.homedir(), ".ultron-agent", "voices", "kokoro", "voices.bin");

const PIPER_BIN = path.join(os.homedir(), ".ultron-agent", "venv", "bin", "piper");
const PIPER_DIR = path.join(os.homedir(), ".ultron-agent", "voices", "piper");

function findPiperModel() {
  if (!fs.existsSync(PIPER_DIR)) return null;
  const files = fs.readdirSync(PIPER_DIR).filter((f) => f.endsWith(".onnx"));
  if (files.length === 0) return null;
  const preferred =
    files.find((f) => f.includes("alba") || f.includes("alan") || f.includes("northern_english_male")) ||
    files[0];
  return path.join(PIPER_DIR, preferred);
}

export async function synthesizeAssistantSpeechLocalWav(
  text,
  options = {}
) {
  const cleanText = String(text || "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (!cleanText) return null;

  const pref = options.ttsProviderPreference || "auto";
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
          { timeout: 15_000 },
          (err) => (err ? reject(err) : resolve())
        );
      });
      if (fs.existsSync(tmpWav)) {
        const buf = fs.readFileSync(tmpWav);
        fs.unlinkSync(tmpWav);
        return { wav: buf, provider: "kokoro_local" };
      }
    } catch {
      if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
    }
  }

  const piperModel = findPiperModel();
  if ((pref === "auto" || pref === "piper_local") && fs.existsSync(PIPER_BIN) && piperModel) {
    try {
      await new Promise((resolve, reject) => {
        const child = execFile(
          PIPER_BIN,
          ["--model", piperModel, "--output_file", tmpWav],
          { timeout: 15_000 },
          (err) => (err ? reject(err) : resolve())
        );
        child.stdin?.write(cleanText);
        child.stdin?.end();
      });
      if (fs.existsSync(tmpWav)) {
        const buf = fs.readFileSync(tmpWav);
        fs.unlinkSync(tmpWav);
        return { wav: buf, provider: "piper_local" };
      }
    } catch {
      if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
    }
  }

  return null;
}

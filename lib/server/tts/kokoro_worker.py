"""Persistent sequential Kokoro ONNX worker for ULTRON local neural TTS."""

import json
import os
import sys

# Limit ONNX Runtime / OpenMP CPU threads before importing onnxruntime
os.environ.setdefault("OMP_NUM_THREADS", "2")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "2")
os.environ.setdefault("MKL_NUM_THREADS", "2")

import onnxruntime as ort
import soundfile as sf
from kokoro_onnx import Kokoro


def main() -> int:
    if len(sys.argv) != 3:
        sys.stderr.write("Usage: kokoro_worker.py <model_path> <voices_path>\n")
        return 2

    model_path = sys.argv[1]
    voices_path = sys.argv[2]

    opts = ort.SessionOptions()
    opts.intra_op_num_threads = 2
    opts.inter_op_num_threads = 1

    session = ort.InferenceSession(
        model_path,
        sess_options=opts,
        providers=["CPUExecutionProvider"],
    )
    kokoro = Kokoro.from_session(session, voices_path)

    sys.stdout.write(json.dumps({"ready": True}) + "\n")
    sys.stdout.flush()

    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        req_id = ""
        try:
            req = json.loads(line)
            req_id = str(req.get("id") or "")
            text = str(req.get("text") or "").strip()
            voice = str(req.get("voice") or "am_michael").strip()
            lang = str(req.get("lang") or "en-us").strip()
            speed = float(req.get("speed") or 0.88)
            sentence_pause = float(req.get("sentence_pause") or 0.4)
            clause_pause = float(req.get("clause_pause") or 0.18)
            output_file = str(req.get("output_file") or "")

            if not text or not output_file:
                raise ValueError("Missing text or output_file")

            samples, sample_rate = kokoro.create(
                text,
                voice=voice,
                speed=speed,
                lang=lang,
                sentence_pause=sentence_pause,
                clause_pause=clause_pause,
            )
            sf.write(output_file, samples, sample_rate, subtype="PCM_16")
            sys.stdout.write(
                json.dumps(
                    {
                        "id": req_id,
                        "ok": True,
                        "sample_rate": int(sample_rate),
                        "duration": round(float(len(samples)) / float(sample_rate), 3),
                    }
                )
                + "\n"
            )
            sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(
                json.dumps({"id": req_id, "ok": False, "error": str(exc)}) + "\n"
            )
            sys.stdout.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

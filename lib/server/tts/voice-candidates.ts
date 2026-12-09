export type PiperCandidateId =
  | "northern_english_male"
  | "aru_05"
  | "aru_01"
  | "vctk_p226"
  | "vctk_p243";

export interface PiperVoiceCandidateSpec {
  id: PiperCandidateId;
  label: string;
  accent: string;
  description: string;
  modelFile: string;
  speakerId: number | null;
  lengthScale: number;
  noiseScale: number;
  noiseW: number;
  license: string;
  medianF0Hz: number;
}

export const DEFAULT_PIPER_CANDIDATE_ID: PiperCandidateId =
  "northern_english_male";

export const PIPER_VOICE_CANDIDATES: readonly PiperVoiceCandidateSpec[] = [
  {
    id: "aru_05",
    label: "ULTRON Refined RP Baritone (ARU-05)",
    accent: "Near-RP British English",
    description:
      "Anechoic British male baritone (~98 Hz), balanced warmth and crisp articulation.",
    modelFile: "en_GB-aru-medium.onnx",
    speakerId: 7,
    lengthScale: 1.06,
    noiseScale: 0.45,
    noiseW: 0.35,
    license: "CC BY 4.0 (University of Liverpool ARU Speech Corpus)",
    medianF0Hz: 98.0,
  },
  {
    id: "aru_01",
    label: "ULTRON Deep RP Authority (ARU-01)",
    accent: "Near-RP British English",
    description:
      "Deeper anechoic British male baritone (~95 Hz) with calm lower-mid authority.",
    modelFile: "en_GB-aru-medium.onnx",
    speakerId: 3,
    lengthScale: 1.06,
    noiseScale: 0.45,
    noiseW: 0.35,
    license: "CC BY 4.0 (University of Liverpool ARU Speech Corpus)",
    medianF0Hz: 95.0,
  },
  {
    id: "vctk_p226",
    label: "ULTRON Southern Surrey (VCTK-p226)",
    accent: "Southern England (Surrey)",
    description:
      "Clean Southern English studio male (~104 Hz) with composed, natural prosody.",
    modelFile: "en_GB-vctk-medium.onnx",
    speakerId: 95,
    lengthScale: 1.05,
    noiseScale: 0.333,
    noiseW: 0.5,
    license: "CC BY 4.0 (CSTR VCTK Corpus 0.92)",
    medianF0Hz: 103.5,
  },
  {
    id: "vctk_p243",
    label: "ULTRON London Studio (VCTK-p243)",
    accent: "London British English",
    description:
      "Articulate London male studio voice (~115 Hz) with clear consonants.",
    modelFile: "en_GB-vctk-medium.onnx",
    speakerId: 81,
    lengthScale: 1.05,
    noiseScale: 0.333,
    noiseW: 0.5,
    license: "CC BY 4.0 (CSTR VCTK Corpus 0.92)",
    medianF0Hz: 114.8,
  },
  {
    id: "northern_english_male",
    label: "ULTRON Northern Baseline",
    accent: "Northern English (Baseline)",
    description:
      "Original ULTRON local neural British male baseline (~109 Hz).",
    modelFile: "en_GB-northern_english_male-medium.onnx",
    speakerId: null,
    lengthScale: 1.06,
    noiseScale: 0.55,
    noiseW: 0.7,
    license: "MIT (rhasspy/piper-voices, OpenSLR SLR83)",
    medianF0Hz: 109.2,
  },
];

export function getPiperCandidateSpec(
  candidateId?: string | null
): PiperVoiceCandidateSpec {
  if (candidateId) {
    const found = PIPER_VOICE_CANDIDATES.find((c) => c.id === candidateId);
    if (found) return found;
  }
  return (
    PIPER_VOICE_CANDIDATES.find((c) => c.id === DEFAULT_PIPER_CANDIDATE_ID) ??
    PIPER_VOICE_CANDIDATES[0]
  );
}

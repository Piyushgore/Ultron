import type { ContentLanguage } from "./language";
import type { ProductionScene, ProductionScript } from "./production/types";

export interface LanguageValidationIssue {
  field: string;
  sceneIndex?: number;
  expectedLanguage: ContentLanguage;
  detectedLanguage: ContentLanguage | "mixed";
  message: string;
}

export interface LanguageValidationResult {
  valid: boolean;
  targetLanguage: ContentLanguage;
  issues: LanguageValidationIssue[];
  normalizedFields: number;
  narrationVerificationNote: string;
}

const DEVANAGARI_CHAR_RE = /[\u0900-\u097F]/g;
const LATIN_WORD_RE = /[A-Za-z]{2,}/g;
const HINGLISH_MARKER_RE =
  /\b(kya|kyon|kyu|kaise|hai|hain|nahi|karo|samjho|seekho|dekho|aur|mein|me|se|ko|ke|ka|ki|liye|bhi|toh|par|ab|yeh|ye|woh|wo|hum|aap|jab|tab|kyunki|lekin|agar|sirf|sabse|pehle|baad|duniya|samay|kahani)\b/i;

const ALLOWED_TECHNICAL_ACRONYMS = new Set([
  "AI",
  "ML",
  "LLM",
  "GPU",
  "CPU",
  "API",
  "SDK",
  "NASA",
  "ISRO",
  "ESA",
  "DNA",
  "RNA",
  "FPS",
  "HD",
  "4K",
  "3D",
  "2D",
  "HTTP",
  "HTTPS",
  "USB",
  "RAM",
  "SSD",
  "CLI",
  "OS",
  "UI",
  "UX",
  "KPI",
  "ROI",
  "GDP",
  "UN",
  "WHO",
  "MIT",
]);

function countDevanagariChars(text: string): number {
  return (text.match(DEVANAGARI_CHAR_RE) || []).length;
}

function extractDisallowedLatinWords(text: string): string[] {
  const words = text.match(LATIN_WORD_RE) || [];
  return words.filter((w) => !ALLOWED_TECHNICAL_ACRONYMS.has(w.toUpperCase()));
}

export function validateTextForLanguage(
  text: string,
  expectedLanguage: ContentLanguage,
  field: string,
  sceneIndex?: number
): LanguageValidationIssue | null {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const devCount = countDevanagariChars(trimmed);
  const latinWords = extractDisallowedLatinWords(trimmed);

  if (expectedLanguage === "hindi") {
    if (devCount === 0) {
      return {
        field,
        sceneIndex,
        expectedLanguage,
        detectedLanguage: HINGLISH_MARKER_RE.test(trimmed)
          ? "hinglish"
          : "english",
        message: `Field '${field}' must be written in Hindi (Devanagari), not Latin script.`,
      };
    }
    // Reject mixed Hindi+English clauses (more than 2 non-acronym Latin words)
    if (latinWords.length > 2) {
      return {
        field,
        sceneIndex,
        expectedLanguage,
        detectedLanguage: "mixed",
        message: `Field '${field}' mixes Hindi with English words (${latinWords.slice(0, 4).join(", ")}).`,
      };
    }
    return null;
  }

  if (expectedLanguage === "english") {
    if (devCount > 0) {
      return {
        field,
        sceneIndex,
        expectedLanguage,
        detectedLanguage: latinWords.length > 0 ? "mixed" : "hindi",
        message: `Field '${field}' contains Devanagari script despite English target language.`,
      };
    }
    if (HINGLISH_MARKER_RE.test(trimmed)) {
      return {
        field,
        sceneIndex,
        expectedLanguage,
        detectedLanguage: "hinglish",
        message: `Field '${field}' contains Hinglish phrasing despite English target language.`,
      };
    }
    return null;
  }

  // hinglish: Latin script only (no Devanagari), natural Hindi-English mix
  if (devCount > 0) {
    return {
      field,
      sceneIndex,
      expectedLanguage,
      detectedLanguage: "mixed",
      message: `Field '${field}' contains Devanagari script; Hinglish captions/narration must use clean Latin script.`,
    };
  }
  return null;
}

export function validateScriptLanguageConsistency(
  script: ProductionScript,
  targetLanguage: ContentLanguage
): LanguageValidationResult {
  const issues: LanguageValidationIssue[] = [];

  const titleIssue = validateTextForLanguage(
    script.title,
    targetLanguage,
    "title"
  );
  if (titleIssue) issues.push(titleIssue);

  const hookIssue = validateTextForLanguage(script.hook, targetLanguage, "hook");
  if (hookIssue) issues.push(hookIssue);

  for (const scene of script.scenes) {
    const narIssue = validateTextForLanguage(
      scene.narrationText,
      targetLanguage,
      "narrationText",
      scene.index
    );
    if (narIssue) issues.push(narIssue);

    const subIssue = validateTextForLanguage(
      scene.subtitleText,
      targetLanguage,
      "subtitleText",
      scene.index
    );
    if (subIssue) issues.push(subIssue);

    if (scene.onScreenText) {
      const ostIssue = validateTextForLanguage(
        scene.onScreenText,
        targetLanguage,
        "onScreenText",
        scene.index
      );
      if (ostIssue) issues.push(ostIssue);
    }
  }

  return {
    valid: issues.length === 0,
    targetLanguage,
    issues,
    normalizedFields: 0,
    narrationVerificationNote:
      "Pre-synthesis script text validated strictly; post-synthesis audio transcription/forced-alignment is not configured on host or worker.",
  };
}

export function enforceScriptLanguageConsistency(
  script: ProductionScript,
  targetLanguage: ContentLanguage
): {
  script: ProductionScript;
  validation: LanguageValidationResult;
} {
  let normalizedFields = 0;

  const normalizedScenes: ProductionScene[] = script.scenes.map((scene) => {
    let subtitleText = scene.subtitleText;
    let onScreenText = scene.onScreenText;

    const narIssue = validateTextForLanguage(
      scene.narrationText,
      targetLanguage,
      "narrationText",
      scene.index
    );
    const subIssue = validateTextForLanguage(
      subtitleText,
      targetLanguage,
      "subtitleText",
      scene.index
    );

    // If subtitleText drifted into the wrong language/script while narrationText is valid,
    // align subtitleText directly with narrationText so captions never mix languages.
    if (subIssue && !narIssue) {
      subtitleText = scene.narrationText;
      normalizedFields += 1;
    }

    if (onScreenText) {
      const ostIssue = validateTextForLanguage(
        onScreenText,
        targetLanguage,
        "onScreenText",
        scene.index
      );
      if (ostIssue) {
        // Derive a concise 2-4 word language-consistent callout from valid subtitle/title
        const source = !narIssue ? scene.narrationText : "";
        const words = source.split(/\s+/).filter(Boolean).slice(0, 3);
        onScreenText = words.length > 0 ? words.join(" ") : undefined;
        normalizedFields += 1;
      }
    }

    return {
      ...scene,
      subtitleText,
      onScreenText,
    };
  });

  let hook = script.hook;
  const hookIssue = validateTextForLanguage(hook, targetLanguage, "hook");
  if (
    hookIssue &&
    normalizedScenes[0] &&
    !validateTextForLanguage(
      normalizedScenes[0].narrationText,
      targetLanguage,
      "narrationText",
      1
    )
  ) {
    hook = normalizedScenes[0].narrationText;
    normalizedFields += 1;
  }

  const candidate: ProductionScript = {
    ...script,
    hook,
    scenes: normalizedScenes,
  };

  const validation = validateScriptLanguageConsistency(
    candidate,
    targetLanguage
  );
  validation.normalizedFields = normalizedFields;

  return {
    script: {
      ...candidate,
      languageValidation: {
        valid: validation.valid,
        targetLanguage,
        issues: validation.issues.map((i) => i.message),
      },
    },
    validation,
  };
}

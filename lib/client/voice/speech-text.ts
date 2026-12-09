/**
 * Derives a clean, natural speech-only representation from an ULTRON assistant
 * message without altering the displayed markdown/text in chat.
 * Preserves factual meaning, capability notices, and safety warnings.
 */
export function prepareSpokenText(rawText: string): string {
  if (!rawText || typeof rawText !== "string") {
    return "";
  }

  let text = rawText;

  // Replace fenced code blocks with a concise spoken cue
  text = text.replace(/```[\s\S]*?```/g, " I have placed the code in the chat. ");

  // Replace raw JSON blocks with a concise cue
  text = text.replace(/\{[\s\S]{40,}\}/g, " ");

  // Convert markdown links [label](url) -> label
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|file:\/\/|\/)[^)]+\)/gi, "$1");

  // Remove bare URLs
  text = text.replace(/https?:\/\/[^\s)]+/gi, "the link provided");

  // Remove citation markers like [1], [2]
  text = text.replace(/\[\d+\]/g, "");

  // Remove internal task/proposal IDs so they aren't read character-by-character
  text = text.replace(/\b(?:cu|prop|lease)-\d+-[a-z0-9-]+\b/gi, "");

  // Strip markdown formatting while preserving content
  text = text
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\|/g, " ");

  // Collapse whitespace
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

/**
 * Checks whether a captured transcript looks like an echo of ULTRON's own
 * currently playing speech (feedback-loop protection).
 */
export function isLikelySelfEcho(
  transcript: string,
  currentlySpokenText: string
): boolean {
  const cleanHeard = transcript
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .trim();
  const cleanSpoken = currentlySpokenText
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .trim();

  if (!cleanHeard || !cleanSpoken) {
    return false;
  }

  if (cleanHeard.length >= 6 && cleanSpoken.includes(cleanHeard)) {
    return true;
  }

  const heardWords = cleanHeard.split(/\s+/).filter(Boolean);
  const spokenSet = new Set(cleanSpoken.split(/\s+/).filter(Boolean));
  if (heardWords.length >= 3) {
    const overlap = heardWords.filter((w) => spokenSet.has(w)).length;
    if (overlap / heardWords.length >= 0.8) {
      return true;
    }
  }

  return false;
}

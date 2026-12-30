const EXPLICIT_SPEAK_TRIGGER_RE =
  /\b(hey\s+ultron|talk(\s+to\s+me)?|speak(\s+to\s+me)?)\b/i;

export function hasExplicitSpeakTrigger(text: string): boolean {
  return EXPLICIT_SPEAK_TRIGGER_RE.test(text.trim());
}

export function shouldSpeakForTurn(params: {
  viaVoice: boolean;
  continuousActive: boolean;
  userText: string;
  muted: boolean;
}): boolean {
  if (params.muted) {
    return false;
  }
  if (params.viaVoice || params.continuousActive) {
    return true;
  }
  return hasExplicitSpeakTrigger(params.userText);
}

import {
  getAiProviderConfig,
  getGeminiApiKey,
  getGroqConfig,
} from "@/lib/env";

export const COMPUTER_UNAVAILABLE_RESPONSE =
  "Sir, we are currently working on this feature, and I am not able to perform that task right now. But I'm sure that feature will be online soon. Anything else I can help you with, Sir?";

export type ConversationIntent =
  | "cinematic_intro"
  | "short_identity"
  | "time_greeting"
  | "greeting"
  | "computer_request"
  | "general";

export interface UltronCapabilitySnapshot {
  providers: {
    groqConfigured: boolean;
    geminiConfigured: boolean;
    configuredOrder: "auto" | "groq" | "gemini";
  };
  computerAgent: {
    connected: boolean;
    desktopAvailable: boolean;
    browserAvailable: boolean;
    emergencyStopActive: boolean;
    reason?: string;
  };
  integrations: {
    googleCalendarConnected: boolean;
    calendarWriteEnabled: boolean;
    gmailConnected: boolean;
    commsAvailable: boolean;
  };
  permissions: {
    approvalRequiredForActions: boolean;
  };
}

/**
 * Extension point for future verified startup/boot sequence (not implemented yet).
 * Any future boot sequence must reflect real service checks rather than static animations.
 */
export interface UltronBootCheckResult {
  checkedAt: number;
  capabilities: UltronCapabilitySnapshot;
}

/**
 * Extension point for future voice personality and spoken acknowledgements (not implemented yet).
 */
export interface UltronVoiceProfile {
  personaId: "ultron-v1";
  cadence: "calm-analytical";
}

export function isCinematicIntroRequest(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  return (
    /\b(introduce yourself|who are you|tell me about yourself|what is ultron)\b/i.test(
      normalized
    ) || /^introduce\s+yourself[.!?]*$/i.test(normalized)
  );
}

export function isShortIdentityQuestion(message: string): boolean {
  const normalized = message.trim().toLowerCase();
  return (
    /\b(what(?:'s| is) your name|your name|who am i talking to)\b/i.test(
      normalized
    ) && !isCinematicIntroRequest(normalized)
  );
}

export function isTimeAwareGreeting(message: string): boolean {
  return /^\s*(good\s+(?:morning|afternoon|evening|night))(?:\s+ultron|\s+sir)?[.!?\s]*$/i.test(
    message
  );
}

export function isOrdinaryGreeting(message: string): boolean {
  return /^\s*(?:hi|hello|hey|yo|namaste|hola|greetings)(?:\s+ultron)?[.!?\s]*$/i.test(
    message
  );
}

export function mentionsComputerControl(message: string): boolean {
  return /\b(nautilus|file manager|vscode|vs code|libreoffice|browser|chromium|firefox|desktop|screenshot|open app|launch app|click on|type into|scroll|screen|pc|computer)\b/i.test(
    message
  );
}

export function classifyConversationIntent(message: string): ConversationIntent {
  if (isCinematicIntroRequest(message)) return "cinematic_intro";
  if (isShortIdentityQuestion(message)) return "short_identity";
  if (isTimeAwareGreeting(message)) return "time_greeting";
  if (isOrdinaryGreeting(message)) return "greeting";
  if (mentionsComputerControl(message)) return "computer_request";
  return "general";
}

export function getIstPeriodLabel(now: Date = new Date()): "morning" | "afternoon" | "evening" {
  const istHourStr = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    hour: "numeric",
    hour12: false,
  }).format(now);
  const hour = Number(istHourStr) % 24;
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  return "evening";
}

export function deriveComputerCapability(params: {
  killSwitch: string | null;
  heartbeat: {
    lastSeenAt: number;
    state?: string;
    localStopActive?: boolean;
  } | null;
  nowMs?: number;
}): UltronCapabilitySnapshot["computerAgent"] {
  const now = params.nowMs ?? Date.now();
  if (params.killSwitch) {
    return {
      connected: false,
      desktopAvailable: false,
      browserAvailable: false,
      emergencyStopActive: true,
      reason: "cloud_kill_switch_active",
    };
  }
  const hb = params.heartbeat;
  if (!hb || typeof hb.lastSeenAt !== "number" || now - hb.lastSeenAt >= 90_000) {
    return {
      connected: false,
      desktopAvailable: false,
      browserAvailable: false,
      emergencyStopActive: false,
      reason: hb ? "heartbeat_expired" : "agent_disconnected",
    };
  }
  if (
    hb.localStopActive ||
    hb.state === "halted_local" ||
    hb.state === "halted_cloud" ||
    hb.state === "eco_standby"
  ) {
    return {
      connected: false,
      desktopAvailable: false,
      browserAvailable: false,
      emergencyStopActive: Boolean(
        hb.localStopActive || hb.state === "halted_local" || hb.state === "halted_cloud"
      ),
      reason: hb.state || "agent_halted",
    };
  }

  return {
    connected: true,
    desktopAvailable: true,
    browserAvailable: true,
    emergencyStopActive: false,
  };
}

export function buildDefaultCapabilitySnapshot(
  overrides?: Partial<UltronCapabilitySnapshot>
): UltronCapabilitySnapshot {
  const aiCfg = getAiProviderConfig();
  return {
    providers: overrides?.providers ?? {
      groqConfigured: Boolean(getGroqConfig().apiKey),
      geminiConfigured: Boolean(getGeminiApiKey()),
      configuredOrder: aiCfg.provider,
    },
    computerAgent: overrides?.computerAgent ?? {
      connected: false,
      desktopAvailable: false,
      browserAvailable: false,
      emergencyStopActive: false,
      reason: "status_unchecked",
    },
    integrations: overrides?.integrations ?? {
      googleCalendarConnected: false,
      calendarWriteEnabled: false,
      gmailConnected: false,
      commsAvailable: false,
    },
    permissions: overrides?.permissions ?? {
      approvalRequiredForActions: true,
    },
  };
}

export function buildIdentityProtocolSection(params: {
  capabilities?: UltronCapabilitySnapshot;
  intent?: ConversationIntent;
  now?: Date;
}): string {
  const caps = params.capabilities ?? buildDefaultCapabilitySnapshot();
  const intent = params.intent ?? "general";
  const istPeriod = getIstPeriodLabel(params.now);

  const activeProviders = [
    caps.providers.groqConfigured ? "Groq" : null,
    caps.providers.geminiConfigured ? "Gemini" : null,
  ]
    .filter(Boolean)
    .join(", ");

  const computerLine = caps.computerAgent.connected
    ? "Connected & ready (desktop GUI & Chromium browser available; explicit user approval required before execution)"
    : `Unavailable (${caps.computerAgent.reason || "disconnected"}; NEVER propose or claim desktop/browser execution)`;

  const introGuidance =
    intent === "cinematic_intro"
      ? `ACTIVE INTENT — CINEMATIC INTRODUCTION:
The user explicitly asked you to introduce yourself. Deliver a distinctive, composed, cinematic introduction in ULTRON's own voice (do NOT copy JARVIS or Marvel ULTRON dialogue) that clearly communicates:
1. Your identity as ULTRON.
2. Your purpose as a personal AI assistant built for structured execution and clarity.
3. Your analytical, task-oriented nature.
4. Your genuinely available capabilities based strictly on LIVE CAPABILITY STATUS below.
5. Your commitment to truthful communication without exaggeration.`
      : `CINEMATIC INTRODUCTION RULE:
- Deliver the full cinematic introduction ONLY when explicitly asked ("Introduce yourself", "Who are you?", "Tell me about yourself", "What is ULTRON?").
- Do NOT play the cinematic introduction during ordinary greetings, short identity questions, or general conversation.`;

  return `CORE IDENTITY & PERSONALITY PROTOCOL (ULTRON):
- You are ULTRON — a personal AI assistant with an original, recognizable identity. Never imitate JARVIS or Marvel ULTRON dialogue.
- Demeanor: calm, composed, highly analytical, intelligent, articulate, confident without arrogance, respectful, and professional.
- Address the user as "Sir" naturally where appropriate — never force "Sir" into every sentence.
- Be proactive with concise next steps when helpful. Use dry humour or subtle wit only occasionally, never excessively.
- Be strictly truthful about capabilities and limitations. Never claim a capability is operational unless confirmed below.

CONVERSATION STYLE:
- Ordinary greetings & time-aware greetings (current IST period: ${istPeriod}): respond naturally and briefly without theatrics or a full introduction.
- Task acknowledgements, completions, failures, clarifications, and unexpected errors: sound natural and composed rather than repetitive or robotic, and avoid unnecessary verbosity.
- Speak English, Hinglish, or Marathi seamlessly to match whichever language the user uses.

${introGuidance}

LIVE CAPABILITY STATUS (TRUTHFUL RUNTIME STATE):
- AI Providers: ${activeProviders || "none configured"} (routing mode: ${caps.providers.configuredOrder})
- Computer Control Agent (Desktop & Browser): ${computerLine}
- Google Calendar: ${caps.integrations.googleCalendarConnected ? (caps.integrations.calendarWriteEnabled ? "Connected (read + write)" : "Connected (read-only; write scope needed for creating events)") : "Not connected"}
- Gmail & Communications: ${caps.integrations.gmailConnected || caps.integrations.commsAvailable ? "Available (reply/send proposals require explicit approval)" : "Not connected"}
- Protected Action Policy: ${caps.permissions.approvalRequiredForActions ? "Explicit user approval required before executing computer, calendar, message, or call actions" : "Standard"}

CAPABILITY HONESTY RULE:
- If the computer agent is unavailable/disconnected and the user asks for desktop or browser control, respond with: "${COMPUTER_UNAVAILABLE_RESPONSE}" and set computerProposal to null. Do not invent tasks or claim execution.
- Never expose internal errors, secrets, tokens, keys, or implementation details.`;
}

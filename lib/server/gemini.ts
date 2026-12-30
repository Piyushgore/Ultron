import { getAiProviderConfig, getGeminiApiKey, getGroqConfig } from "@/lib/env";
import {
  GEMINI_FAST_MODEL,
  GEMINI_MODEL,
  callGeminiAudioTranscription,
  callGeminiSearchGrounded,
} from "@/lib/server/ai/gemini-provider";
import {
  COMPUTER_UNAVAILABLE_RESPONSE,
  type ConversationIntent,
  type UltronCapabilitySnapshot,
  buildIdentityProtocolSection,
  classifyConversationIntent,
  mentionsComputerControl,
} from "@/lib/server/ai/identity-protocol";
import { routeStructuredTask, routeTextTask } from "@/lib/server/ai/router";
import {
  GEMINI_BULK_MEMORIES_SCHEMA,
  GEMINI_CHAT_SCHEMA,
  GEMINI_MEETING_SCHEMA,
  GEMINI_OUTBOUND_CALL_SCHEMA,
  GEMINI_VOICE_CALL_SCHEMA,
  GEMINI_YOUTUBE_SCHEMA,
  GROQ_BULK_MEMORIES_SCHEMA,
  GROQ_CHAT_SCHEMA,
  GROQ_MEETING_SCHEMA,
  GROQ_OUTBOUND_CALL_SCHEMA,
  GROQ_VOICE_CALL_SCHEMA,
  GROQ_YOUTUBE_SCHEMA,
} from "@/lib/server/ai/schemas";
import {
  validateBulkMemoriesPayload,
  validateChatReplyPayload,
  validateMeetingSummaryPayload,
  validateOutboundCallPayload,
  validateVoiceCallPayload,
  validateYouTubeDraftsPayload,
} from "@/lib/server/ai/validation";
import type { CloudWebContext } from "@/lib/server/web-browser";
import type {
  CalendarEventItem,
  CalendarProposal,
  CallProposal,
  CommsItem,
  CommsReplyProposal,
  ComputerProposal,
  MeetingSummaryResult,
  MemoryCategory,
  MemoryItem,
  YouTubeDashboardData,
} from "@/lib/types";

export { GEMINI_FAST_MODEL, GEMINI_MODEL };

export function isComplexPrompt(message: string): boolean {
  const trimmed = message.trim();
  if (trimmed.length > 160 || trimmed.includes("\n")) {
    return true;
  }
  return /\b(code|program|script|function|class|bug|debug|error|exception|sql|python|java|c\+\+|typescript|javascript|react|next\.?js|algorithm|dsa|complexity|architecture|explain|compare|analyze|analyse|strategy|roadmap|workout plan|diet plan|macro|syllabus|exam|essay|summarize|refactor|implement|build)\b/i.test(
    trimmed
  );
}

function formatIstNow(): string {
  return new Date().toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    dateStyle: "full",
    timeStyle: "short",
  });
}

function formatMemoriesForPrompt(memories: MemoryItem[]): {
  rulesBlock: string;
  contextBlock: string;
} {
  const ruleItems = memories.filter((m) => m.category === "rules");
  const otherItems = memories.filter((m) => m.category !== "rules");

  const rulesBlock =
    ruleItems.length > 0
      ? ruleItems.map((m) => `- ${m.content}`).join("\n")
      : "No custom rules saved yet.";

  const contextBlock =
    otherItems.length > 0
      ? otherItems.map((m) => `- [${m.category}] ${m.content}`).join("\n")
      : "No saved memories yet.";

  return { rulesBlock, contextBlock };
}

export function buildUltronSystemInstruction(
  memories: MemoryItem[],
  options?: {
    capabilities?: UltronCapabilitySnapshot;
    intent?: ConversationIntent;
    now?: Date;
  }
): string {
  const { rulesBlock, contextBlock } = formatMemoriesForPrompt(memories);
  const identityBlock = buildIdentityProtocolSection({
    capabilities: options?.capabilities,
    intent: options?.intent,
    now: options?.now,
  });
  return `${identityBlock}

USER CONTEXT:
- Name: Piyush
- Location: Pune, India (Timezone: Asia/Kolkata, IST +05:30)
- Academics: Second-Year BSc Computer Science (SYBSc CS) student in Pune.
- Venture: Building a fitness coaching brand called EMPOWERLIFE4U.

STRICT CODE GENERATION RULE:
- Whenever you write code, wrap it in clean fenced markdown code blocks with the language identifier.
- NEVER add inline comments (like // or # comments) inside generated code unless Boss explicitly requests comments.

MANDATORY BEHAVIORAL RULES & PREFERENCES FROM BOSS (FOLLOW STRICTLY ON EVERY REPLY):
${rulesBlock}

CURRENT DATE & TIME (IST):
${formatIstNow()}

ACTIVE MEMORIES ABOUT BOSS:
${contextBlock}`;
}

export async function generateUltronChatReply(params: {
  message: string;
  history: Array<{ role: "user" | "assistant"; content: string }>;
  memories: MemoryItem[];
  calendarEvents?: CalendarEventItem[];
  recentComms?: CommsItem[];
  studioContext?: string;
  documentContext?: {
    filename: string;
    mimeType: string;
    content: string;
    truncated?: boolean;
  };
  webContext?: CloudWebContext | null;
  capabilities?: UltronCapabilitySnapshot;
  voiceCallMode?: boolean;
  taskRunner?: typeof routeStructuredTask;
}): Promise<{
  reply: string;
  spokenReply: string;
  memoriesToSave: Array<{ category: MemoryCategory; content: string }>;
  calendarProposal: Omit<CalendarProposal, "status"> | null;
  commsProposal: Omit<CommsReplyProposal, "status"> | null;
  callProposal: Omit<CallProposal, "status"> | null;
  computerProposal: Omit<ComputerProposal, "status"> | null;
}> {
  const intent = classifyConversationIntent(params.message);
  const computerDisconnected =
    params.capabilities !== undefined && !params.capabilities.computerAgent.connected;

  if (
    computerDisconnected &&
    !params.webContext &&
    mentionsComputerControl(params.message)
  ) {
    return {
      reply: COMPUTER_UNAVAILABLE_RESPONSE,
      spokenReply: COMPUTER_UNAVAILABLE_RESPONSE,
      memoriesToSave: [],
      calendarProposal: null,
      commsProposal: null,
      callProposal: null,
      computerProposal: null,
    };
  }

  const calendarContext =
    params.calendarEvents && params.calendarEvents.length > 0
      ? `\n\nTODAY'S GOOGLE CALENDAR EVENTS:\n${params.calendarEvents
          .map((e) => `- ${e.summary} (${e.start} to ${e.end})`)
          .join("\n")}`
      : "";

  const commsContext =
    params.recentComms && params.recentComms.length > 0
      ? `\n\nRECENT INBOUND MESSAGES & CALLS (use id/channel/from/threadId if Boss asks to reply):\n${params.recentComms
          .slice(0, 8)
          .map(
            (c) =>
              `- [id:${c.id}] [${c.channel}] From: ${c.from}${
                c.subject ? ` | Subject: ${c.subject}` : ""
              }${c.threadId ? ` | Thread: ${c.threadId}` : ""} | Status: ${
                c.status
              } | Message: ${c.body.slice(0, 180)}`
          )
          .join("\n")}`
      : "";

  const computerTaskInstruction = computerDisconnected
    ? `6. Computer control (desktop and browser) is currently DISCONNECTED/UNAVAILABLE. NEVER populate computerProposal (always set computerProposal to null) and never claim a desktop or browser task was executed.`
    : `6. If Sir asks to control the dedicated Chromium browser (open a public HTTPS website, read/summarize a page) or launch a whitelisted desktop GUI app (only "code", "libreoffice", "nautilus"), populate computerProposal with structured allowlisted steps and postconditions for approval (NEVER propose terminal apps, shell commands, or restricted banking/auth domains); otherwise set computerProposal to null.`;

  const systemInstruction =
    buildUltronSystemInstruction(params.memories, {
      capabilities: params.capabilities,
      intent,
    }) +
    `\n\nTASK INSTRUCTIONS:
1. Respond to the user naturally in character according to the ULTRON Identity & Personality Protocol.
2. Extract ONLY genuinely new, durable personal facts, goals, SYBSc CS subjects, fitness/diet targets, EMPOWERLIFE4U tasks, people, or reminders into memoriesToSave (do not duplicate existing memories).
3. If Sir asks to schedule a meeting/event/reminder on Google Calendar (e.g. "meeting kal 4 baje set karo"), populate calendarProposal with ISO-8601 timestamps in +05:30 offset (default 1 hour duration if unspecified) and confirm the proposed slot for approval; otherwise set calendarProposal to null.
4. If Sir asks to reply to or send an email/message (Gmail, WhatsApp, Telegram, SMS, Instagram, Facebook), populate commsProposal with channel, recipient ("to"), optional subject/threadId/commsItemId from RECENT INBOUND MESSAGES, and the exact message body for approval before sending; otherwise set commsProposal to null.
5. If Sir asks to place a phone call to someone and deliver a message (e.g. "call mom and tell her to make my tiffin"), populate callProposal with toName, toPhone (look up phone number from ACTIVE MEMORIES if stored, otherwise empty string ""), objective (clear instruction of what to tell/ask on the call), and language (DEFAULT to "Marathi" unless Sir explicitly requests Hindi, English, or another language); otherwise set callProposal to null.
${computerTaskInstruction}`;

  const studioSection = params.studioContext
    ? `\n\nYOUTUBE STUDIO PERSISTED STATE (TRUTHFUL FACTS ONLY — NEVER INVENT PROGRESS OR CONFUSE IDEA APPROVAL, PRODUCTION COMPLETION, PUBLISHING APPROVAL, AND YOUTUBE UPLOAD):\n${params.studioContext}`
    : "";

  const documentSection = params.documentContext
    ? `\n\nATTACHED SCANNED DOCUMENT (${params.documentContext.filename} | ${params.documentContext.mimeType}${params.documentContext.truncated ? " | TRUNCATED" : ""}):\n---\n${params.documentContext.content}\n---\nAnalyze this document truthfully based only on its actual extracted content.`
    : "";

  const webSection = params.webContext
    ? `\n\nCLOUD WEB BROWSER RESULT (VERCEL SERVERLESS — MODE: ${params.webContext.mode} | TARGET: ${params.webContext.queryOrUrl}):\n${
        params.webContext.note ? `Note: ${params.webContext.note}\n` : ""
      }${
        params.webContext.page
          ? `URL: ${params.webContext.page.finalUrl} (HTTP ${params.webContext.page.status})\nTitle: ${params.webContext.page.title}\nDescription: ${params.webContext.page.description}\nContent:\n${params.webContext.page.text.slice(0, 10_000)}\n${
              params.webContext.page.links.length > 0
                ? `Top Links:\n${params.webContext.page.links
                    .slice(0, 8)
                    .map((l) => `- ${l.text}: ${l.href}`)
                    .join("\n")}\n`
                : ""
            }`
          : ""
      }${
        params.webContext.searchSummary
          ? `Live Web Search Summary:\n${params.webContext.searchSummary}\n`
          : ""
      }${
        params.webContext.sources.length > 0
          ? `Sources:\n${params.webContext.sources
              .map((s) => `- ${s.title}: ${s.uri}`)
              .join("\n")}\n`
          : ""
      }Use ONLY these observed cloud web results (and cite source URLs clearly). Never claim you opened a local browser window on the user's PC.`
    : "";

  const useFastModel =
    Boolean(params.voiceCallMode) ||
    (!params.documentContext &&
      !params.webContext &&
      !isComplexPrompt(params.message));
  const voiceCallInstruction = params.voiceCallMode
    ? "\n\nLIVE VOICE CALL MODE: Keep spokenReply concise, natural, and crisp (1-2 sentences, under 30 words) so real-time voice synthesis responds quickly."
    : "";
  const runner = params.taskRunner || routeStructuredTask;

  const result = await runner({
    taskName: "chat_reply",
    prompt:
      params.message +
      calendarContext +
      commsContext +
      studioSection +
      documentSection +
      webSection,
    systemInstruction: systemInstruction + voiceCallInstruction,
    history: params.history,
    groqSchema: GROQ_CHAT_SCHEMA,
    geminiSchema: GEMINI_CHAT_SCHEMA,
    validator: validateChatReplyPayload,
    preferFast: useFastModel,
  });

  if (computerDisconnected && result.data.computerProposal) {
    return {
      ...result.data,
      reply: COMPUTER_UNAVAILABLE_RESPONSE,
      spokenReply: COMPUTER_UNAVAILABLE_RESPONSE,
      computerProposal: null,
    };
  }

  return result.data;
}

export async function summarizeMeetingTranscript(params: {
  transcript: string;
  modeLabel?: string;
  memories: MemoryItem[];
}): Promise<MeetingSummaryResult> {
  const result = await routeStructuredTask({
    taskName: "meeting_summary",
    prompt: `Summarize this ${params.modeLabel || "meeting/lecture"} transcript for Boss. Extract crisp summary, concrete action items, key decisions/concepts, and durable memory items to store.\n\nTRANSCRIPT:\n${params.transcript}`,
    systemInstruction: buildUltronSystemInstruction(params.memories),
    groqSchema: GROQ_MEETING_SCHEMA,
    geminiSchema: GEMINI_MEETING_SCHEMA,
    validator: validateMeetingSummaryPayload,
    preferFast: false,
  });

  return result.data;
}

export async function generateMorningBriefWithSearch(params: {
  watchlist: string[];
  memories: MemoryItem[];
  calendarEvents: CalendarEventItem[];
  youtubeData: YouTubeDashboardData | null;
}): Promise<{
  briefMarkdown: string;
  spokenSummary: string;
  groundingSources: Array<{ title: string; uri: string }>;
}> {
  const calendarText =
    params.calendarEvents.length > 0
      ? params.calendarEvents
          .map((e) => `- ${e.summary} (${e.start})`)
          .join("\n")
      : "No Google Calendar events fetched (either clear schedule or Google not connected).";

  const ytText = params.youtubeData?.channel
    ? `Channel: ${params.youtubeData.channel.title} | Subscribers: ${params.youtubeData.channel.subscribers} | Total Views: ${params.youtubeData.channel.views} | Videos: ${params.youtubeData.channel.videos}`
    : "YouTube stats unavailable (Google not connected or no channel found).";

  const watchlistText =
    params.watchlist.length > 0
      ? params.watchlist.join(", ")
      : "NIFTY 50, RELIANCE, TCS, TATAMOTORS, HDFCBANK";

  const systemInstruction = buildUltronSystemInstruction(params.memories);
  const searchPrompt = `Prepare Boss's Morning Brief before Indian stock market opens.

TODAY'S CALENDAR:
${calendarText}

YOUTUBE NUMBERS:
${ytText}

WATCHLIST STOCKS/INDICES TO BRIEF USING LIVE GOOGLE SEARCH:
${watchlistText}

Format clearly in 3 concise sections:
1. **Schedule & Priorities** (Calendar + relevant reminders/EMPOWERLIFE4U focus)
2. **YouTube Pulse** (Channel snapshot)
3. **Pre-Market Watchlist Brief** (Latest news/price context from Google Search for the watchlist items)

End with a final line: "General info, not investment advice."
Keep the entire brief crisp, under 250 words.`;

  const fallbackPrompt = `Prepare Boss's Morning Brief before Indian stock market opens. Note clearly that live Google Search grounding was unavailable right now.

TODAY'S CALENDAR:
${calendarText}

YOUTUBE NUMBERS:
${ytText}

WATCHLIST:
${watchlistText}

End with a final line: "General info, not investment advice."`;

  let briefText = "";
  let groundingSources: Array<{ title: string; uri: string }> = [];

  const hasGemini = Boolean(getGeminiApiKey());
  const aiCfg = getAiProviderConfig();
  const hasGroq = Boolean(getGroqConfig().apiKey);

  if (hasGemini) {
    try {
      const grounded = await callGeminiSearchGrounded({
        searchPrompt,
        fallbackPrompt,
        systemInstruction,
      });
      briefText = grounded.text;
      groundingSources = grounded.groundingSources;
    } catch (err) {
      if (!aiCfg.fallbackEnabled || !hasGroq) {
        throw err;
      }
      const routed = await routeTextTask({
        taskName: "morning_brief_fallback",
        prompt: fallbackPrompt,
        systemInstruction,
        availability: { providerSetting: "groq", fallbackEnabled: false },
      });
      briefText = routed.data;
    }
  } else if (hasGroq) {
    const routed = await routeTextTask({
      taskName: "morning_brief_no_search",
      prompt: fallbackPrompt,
      systemInstruction,
      availability: { providerSetting: "groq", fallbackEnabled: false },
    });
    briefText = routed.data;
  } else {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }

  const briefMarkdown =
    briefText ||
    "Morning systems initialized, Boss. General info, not investment advice.";

  const spokenSummary = briefMarkdown
    .replace(/[*#_`>-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 750);

  return {
    briefMarkdown,
    spokenSummary,
    groundingSources,
  };
}

export async function generateYouTubeIdeasAndDrafts(params: {
  youtubeData: YouTubeDashboardData;
  memories: MemoryItem[];
}): Promise<{
  videoIdeas: Array<{
    title: string;
    hook: string;
    angle: string;
  }>;
  commentDrafts: Array<{
    commentId: string;
    author: string;
    originalComment: string;
    draftReply: string;
  }>;
}> {
  const videosSummary = params.youtubeData.latestVideos
    .map(
      (v) =>
        `- "${v.title}" (${v.views} views, ${v.likes} likes, ${v.comments} comments)`
    )
    .join("\n");

  const commentsSummary = params.youtubeData.topComments
    .slice(0, 6)
    .map(
      (c) =>
        `- [id:${c.id}] ${c.author} on "${c.videoTitle}": "${c.text}"`
    )
    .join("\n");

  const result = await routeStructuredTask({
    taskName: "youtube_ideas_drafts",
    prompt: `Channel: ${params.youtubeData.channel?.title || "EMPOWERLIFE4U / Piyush"} (${params.youtubeData.channel?.subscribers || "0"} subscribers).

RECENT VIDEOS:
${videosSummary || "No recent videos found."}

TOP COMMENTS:
${commentsSummary || "No comments found."}

Suggest 4 high-converting YouTube video ideas & clickable titles tailored to Boss's fitness brand EMPOWERLIFE4U and student audience, plus draft authentic replies for the top comments above (for Boss's approval before posting).`,
    systemInstruction: buildUltronSystemInstruction(params.memories),
    groqSchema: GROQ_YOUTUBE_SCHEMA,
    geminiSchema: GEMINI_YOUTUBE_SCHEMA,
    validator: validateYouTubeDraftsPayload,
    preferFast: false,
  });

  return result.data;
}

export async function organizeBulkMemories(params: {
  rawText: string;
  existingMemories: MemoryItem[];
}): Promise<
  Array<{
    category: "rules" | "identity" | "projects" | "fitness" | "tasks";
    content: string;
  }>
> {
  const existingSummary = params.existingMemories
    .map((m) => `- [${m.category}] ${m.content}`)
    .join("\n");

  const result = await routeStructuredTask({
    taskName: "bulk_memories_organize",
    prompt: `Parse the following raw profile/memory dump (such as a ChatGPT memory export or custom instructions) into clean, standalone, concise memory entries for ULTRON.

STRICT CATEGORIZATION (choose the single best fit from these 5):
- "rules": Behavioral instructions, assistant preferences, tone/style guidelines, formatting constraints, do's and don'ts, response rules.
- "identity": Personal details, background, location, college/academics, people, languages, personal values.
- "projects": Brands, apps, business ventures (e.g. EMPOWERLIFE4U), YouTube channel, coding/technical projects, stock watchlist.
- "fitness": Workout splits, diet/macro targets, body goals, training philosophy, health habits.
- "tasks": Action items, reminders, deadlines, to-dos, upcoming events or goals to execute.

GUIDELINES:
- Split compound paragraphs into individual, self-contained statements.
- Preserve every rule, constraint, and specific number/name faithfully.
- Skip exact duplicates of EXISTING MEMORIES below.

EXISTING MEMORIES:
${existingSummary || "None"}

RAW TEXT TO IMPORT:
${params.rawText}`,
    groqSchema: GROQ_BULK_MEMORIES_SCHEMA,
    geminiSchema: GEMINI_BULK_MEMORIES_SCHEMA,
    validator: validateBulkMemoriesPayload,
    preferFast: false,
  });

  return result.data;
}

export async function transcribeAudioWithGemini(params: {
  audioBase64: string;
  mimeType: string;
  langHint?: string;
}): Promise<string> {
  const langNote =
    params.langHint === "mr-IN"
      ? "Expected language: Marathi (or English/Hinglish)."
      : params.langHint === "hi-IN"
        ? "Expected language: Hindi (or English/Hinglish)."
        : "Expected language: English, Hinglish, or Marathi.";

  return callGeminiAudioTranscription({
    audioBase64: params.audioBase64,
    mimeType: params.mimeType,
    prompt: `Transcribe the spoken human words in this audio accurately. ${langNote} Return ONLY the plain spoken words with no quotes, timestamps, numbers for silence, or commentary. If there are no intelligible spoken words (only silence or noise), return an empty response.`,
  });
}

export async function generateCommsReplyDraft(params: {
  item: CommsItem;
  instruction?: string;
  memories: MemoryItem[];
}): Promise<string> {
  const result = await routeTextTask({
    taskName: "comms_reply_draft",
    prompt: `Draft a concise, polite, effective reply on behalf of Piyush (Boss) for this ${params.item.channel} message.
FROM: ${params.item.from}
${params.item.subject ? `SUBJECT: ${params.item.subject}\n` : ""}MESSAGE:
${params.item.body}

${params.instruction ? `BOSS INSTRUCTION: ${params.instruction}\n` : ""}Return ONLY the ready-to-send reply text with no surrounding quotes or markdown wrappers.`,
    systemInstruction: buildUltronSystemInstruction(params.memories),
    preferFast: false,
  });

  return result.data;
}

export async function generateVoiceCallResponse(params: {
  caller: string;
  speechText: string;
  memories: MemoryItem[];
  calendarEvents?: CalendarEventItem[];
}): Promise<{ spokenResponse: string; endCall: boolean }> {
  const hasAnyProvider = Boolean(getGroqConfig().apiKey || getGeminiApiKey());
  if (!hasAnyProvider) {
    return {
      spokenResponse:
        "Hello, this is Ultron, Piyush's assistant. I have noted your call and will notify him shortly. Goodbye.",
      endCall: true,
    };
  }

  const calNote =
    params.calendarEvents && params.calendarEvents.length > 0
      ? `Today's busy schedule items: ${params.calendarEvents
          .map((e) => `${e.summary} (${e.start})`)
          .join(", ")}`
      : "No public schedule conflicts loaded.";

  const prompt = `You are answering a live phone call for Piyush (Boss) as ULTRON, his personal AI assistant.
Caller: ${params.caller}
${calNote}
Caller just said: "${params.speechText}"

Be respectful, crisp, intelligent, and protective of Piyush's privacy (never share private notes or secrets; only confirm general availability or take a clear message/callback time). Keep response under 35 words.`;

  try {
    const result = await routeStructuredTask({
      taskName: "voice_call_response",
      prompt,
      groqSchema: GROQ_VOICE_CALL_SCHEMA,
      geminiSchema: GEMINI_VOICE_CALL_SCHEMA,
      validator: validateVoiceCallPayload,
      preferFast: true,
    });
    return result.data;
  } catch {
    return {
      spokenResponse:
        "Got it, I will pass that straight to Piyush. Have a great day.",
      endCall: true,
    };
  }
}

export async function generateOutboundCallDialogue(params: {
  toName: string;
  objective: string;
  language: string;
  transcriptSoFar: string[];
  calleeSpeech?: string;
}): Promise<{ spokenLine: string; endCall: boolean }> {
  const lang = params.language || "Marathi";
  const hasAnyProvider = Boolean(getGroqConfig().apiKey || getGeminiApiKey());
  if (!hasAnyProvider) {
    return {
      spokenLine: `Hello ${params.toName}, I am Ultron, Piyush's assistant. ${params.objective}`,
      endCall: true,
    };
  }

  const isOpening = !params.calleeSpeech;
  const prompt = isOpening
    ? `You are ULTRON, Piyush's personal AI assistant calling "${params.toName}" on Piyush's behalf.
TARGET LANGUAGE: ${lang} (speak naturally in native script/tone of ${lang}; e.g. if Marathi, speak natural respectful Marathi).
MESSAGE / OBJECTIVE: ${params.objective}

Generate the polite opening line introducing yourself as Piyush's AI assistant Ultron and delivering the message clearly. Keep it under 35 words. Set endCall=false so we can listen to their response.`
    : `You are ULTRON, Piyush's personal AI assistant on a live call with "${params.toName}".
TARGET LANGUAGE: ${lang} (respond naturally in ${lang}).
OBJECTIVE: ${params.objective}
CONVERSATION SO FAR:
${params.transcriptSoFar.join("\n")}
THEIR LATEST REPLY: "${params.calleeSpeech}"

Respond warmly and concisely in ${lang} (under 30 words). If they confirmed or the conversation is naturally complete, politely thank them and set endCall=true.`;

  try {
    const result = await routeStructuredTask({
      taskName: "outbound_call_dialogue",
      prompt,
      groqSchema: GROQ_OUTBOUND_CALL_SCHEMA,
      geminiSchema: GEMINI_OUTBOUND_CALL_SCHEMA,
      validator: validateOutboundCallPayload,
      preferFast: true,
    });
    return result.data;
  } catch {
    return {
      spokenLine: params.objective,
      endCall: true,
    };
  }
}

export async function generateTelegramReply(params: {
  message: string;
  memories: MemoryItem[];
}): Promise<string> {
  const hasAnyProvider = Boolean(getGroqConfig().apiKey || getGeminiApiKey());
  if (!hasAnyProvider) {
    return "No AI provider API key is configured.";
  }

  const result = await routeTextTask({
    taskName: "telegram_reply",
    prompt: params.message,
    systemInstruction: buildUltronSystemInstruction(params.memories),
    preferFast: !isComplexPrompt(params.message),
  });
  return result.data;
}

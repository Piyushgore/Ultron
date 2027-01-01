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
import {
  buildRollingConversationContext,
  planTurnOrchestration,
  selectRelevantMemories,
} from "@/lib/server/ai/context-engine";
import { routeStructuredTask, routeTextTask } from "@/lib/server/ai/router";
import {
  GEMINI_BULK_MEMORIES_SCHEMA,
  GEMINI_CHAT_SCHEMA,
  GEMINI_COMMS_DRAFT_SCHEMA,
  GEMINI_MEETING_SCHEMA,
  GEMINI_OUTBOUND_CALL_SCHEMA,
  GEMINI_VOICE_CALL_SCHEMA,
  GEMINI_YOUTUBE_SCHEMA,
  GROQ_BULK_MEMORIES_SCHEMA,
  GROQ_CHAT_SCHEMA,
  GROQ_COMMS_DRAFT_SCHEMA,
  GROQ_MEETING_SCHEMA,
  GROQ_OUTBOUND_CALL_SCHEMA,
  GROQ_VOICE_CALL_SCHEMA,
  GROQ_YOUTUBE_SCHEMA,
} from "@/lib/server/ai/schemas";
import {
  validateBulkMemoriesPayload,
  validateChatReplyPayload,
  validateCommsDraftPayload,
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

function formatMemoriesForPrompt(
  memories: MemoryItem[],
  query = ""
): {
  rulesBlock: string;
  contextBlock: string;
} {
  const { rules, contextMemories, totalAvailable } = selectRelevantMemories(
    memories,
    query,
    { maxContextMemories: 12 }
  );

  const rulesBlock =
    rules.length > 0
      ? rules.map((m) => `- ${m.content}`).join("\n")
      : "No custom rules saved yet.";

  const contextBlock =
    contextMemories.length > 0
      ? contextMemories
          .map((m) => `- [${m.category}] ${m.content}`)
          .join("\n") +
        (totalAvailable > contextMemories.length + rules.length
          ? `\n(${totalAvailable - contextMemories.length - rules.length} lower-relevance memories omitted for focus)`
          : "")
      : "No saved memories yet.";

  return { rulesBlock, contextBlock };
}

export function buildUltronSystemInstruction(
  memories: MemoryItem[],
  options?: {
    capabilities?: UltronCapabilitySnapshot;
    intent?: ConversationIntent;
    query?: string;
    now?: Date;
  }
): string {
  const { rulesBlock, contextBlock } = formatMemoriesForPrompt(
    memories,
    options?.query || ""
  );
  const identityBlock = buildIdentityProtocolSection({
    capabilities: options?.capabilities,
    intent: options?.intent,
    now: options?.now,
  });
  return `${identityBlock}

USER CONTEXT:
- Name: Piyush (Pune, India | Asia/Kolkata IST +05:30)
- Code rule: Wrap code in clean fenced markdown blocks; omit inline comments unless requested.

MANDATORY BEHAVIORAL RULES (FOLLOW STRICTLY):
${rulesBlock}

CURRENT DATE & TIME (IST):
${formatIstNow()}

RELEVANT ACTIVE MEMORIES:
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

  const plan = planTurnOrchestration(params.message, {
    hasDocumentContext: Boolean(params.documentContext),
    hasWebContext: Boolean(params.webContext),
    computerConnected: !computerDisconnected,
  });

  const taskRules: string[] = [
    "1. Respond naturally in character per the ULTRON Identity Protocol.",
    "2. Extract ONLY genuinely new durable facts into memoriesToSave (avoid duplicating active memories).",
  ];
  if (plan.needsCalendarProposal) {
    taskRules.push(
      "3. Calendar request detected: populate calendarProposal with IST (+05:30) ISO timestamps for user approval; otherwise null."
    );
  } else {
    taskRules.push("3. Set calendarProposal to null.");
  }
  if (plan.needsCommsProposal) {
    taskRules.push(
      "4. Comms/email reply request detected: populate commsProposal with exact recipient email (no display names for Gmail), subject, threadId, and body for approval; otherwise null."
    );
  } else {
    taskRules.push("4. Set commsProposal to null.");
  }
  if (plan.needsCallProposal) {
    taskRules.push(
      "5. Phone call request detected: populate callProposal (toName, toPhone from memories or '', objective, language defaulting to Marathi); otherwise null."
    );
  } else {
    taskRules.push("5. Set callProposal to null.");
  }
  if (computerDisconnected) {
    taskRules.push(
      "6. Computer control is DISCONNECTED: ALWAYS set computerProposal to null and never claim desktop/browser execution."
    );
  } else if (plan.needsComputerProposal) {
    taskRules.push(
      "6. Computer control request detected: populate allowlisted computerProposal steps for explicit approval; otherwise null."
    );
  } else {
    taskRules.push("6. Set computerProposal to null.");
  }

  const { sessionSummary, recentHistory } = buildRollingConversationContext(
    params.history
  );
  const summarySection = sessionSummary ? `\n\n${sessionSummary}` : "";

  const systemInstruction =
    buildUltronSystemInstruction(params.memories, {
      capabilities: params.capabilities,
      intent,
      query: params.message,
    }) +
    summarySection +
    `\n\nTASK INSTRUCTIONS:\n${taskRules.join("\n")}`;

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
    (!plan.isComplexReasoning && !isComplexPrompt(params.message));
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
    history: recentHistory,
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
  const composerRules = params.memories
    .filter((m) => m.category === "rules")
    .map((m) => `- ${m.content}`)
    .join("\n");

  const result = await routeStructuredTask({
    taskName: "comms_reply_draft",
    prompt: `Write a concise, polite, ready-to-send ${params.item.channel} reply on behalf of Piyush.
FROM: ${params.item.from}
${params.item.subject ? `SUBJECT: ${params.item.subject}\n` : ""}ORIGINAL MESSAGE:
${params.item.body}
${params.instruction ? `\nUSER INSTRUCTION: ${params.instruction}\n` : ""}
Put ONLY the final message body inside JSON field "body". Do NOT include any conversational intro like "Sure, here is the draft", explanations, or markdown wrappers.`,
    systemInstruction: `You are composing an outgoing ${params.item.channel} reply on behalf of Piyush. Return strictly the structured JSON object with field "body" containing only the email/message text itself — no assistant preamble, commentary, or markdown fences.${composerRules ? `\nUSER RULES:\n${composerRules}` : ""}`,
    groqSchema: GROQ_COMMS_DRAFT_SCHEMA,
    geminiSchema: GEMINI_COMMS_DRAFT_SCHEMA,
    validator: validateCommsDraftPayload,
    preferFast: false,
  });

  return result.data.body;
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

import { GoogleGenAI, Type } from "@google/genai";
import { getGeminiApiKey } from "@/lib/env";
import type {
  CalendarEventItem,
  CalendarProposal,
  CallProposal,
  CommsItem,
  CommsReplyProposal,
  MeetingSummaryResult,
  MemoryCategory,
  MemoryItem,
  YouTubeDashboardData,
} from "@/lib/types";

export const GEMINI_MODEL = "gemini-3.5-flash-lite";
export const GEMINI_FAST_MODEL = "gemini-3.1-flash-lite";

const GEMINI_DEEP_MODELS = [
  GEMINI_MODEL,
  "gemini-3-flash-preview",
  GEMINI_FAST_MODEL,
  "gemini-flash-lite-latest",
];

const GEMINI_FAST_MODELS = [
  GEMINI_FAST_MODEL,
  "gemini-flash-lite-latest",
  GEMINI_MODEL,
  "gemini-3-flash-preview",
];

const MODEL_TIMEOUT_MS = 18000;

export function isComplexPrompt(message: string): boolean {
  const trimmed = message.trim();
  if (trimmed.length > 160 || trimmed.includes("\n")) {
    return true;
  }
  return /\b(code|program|script|function|class|bug|debug|error|exception|sql|python|java|c\+\+|typescript|javascript|react|next\.?js|algorithm|dsa|complexity|architecture|explain|compare|analyze|analyse|strategy|roadmap|workout plan|diet plan|macro|syllabus|exam|essay|summarize|refactor|implement|build)\b/i.test(
    trimmed
  );
}

function isRetryableModelError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  const status = (error as { status?: number })?.status;
  if (status === 503 || status === 429 || status === 404 || status === 500) {
    return true;
  }
  return /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|Deadline expired|NOT_FOUND|timed out|timeout|ABORT_ERR|fetch failed/i.test(
    msg
  );
}

function formatCleanGeminiError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  try {
    const parsed = JSON.parse(raw);
    const inner = parsed?.error?.message;
    if (typeof inner === "string" && inner.trim()) {
      return inner;
    }
  } catch {
    return raw;
  }
  return raw;
}

function parseJsonResponse<T>(rawText: string | undefined): T {
  const cleaned = (rawText || "{}")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  return JSON.parse(cleaned || "{}") as T;
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${ms}ms`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

async function generateWithFallback(
  ai: GoogleGenAI,
  request: Omit<Parameters<GoogleGenAI["models"]["generateContent"]>[0], "model">,
  timeoutMs = MODEL_TIMEOUT_MS,
  preferFast = false
) {
  const models = preferFast ? GEMINI_FAST_MODELS : GEMINI_DEEP_MODELS;
  let lastError: unknown = null;
  for (const model of models) {
    try {
      return await withTimeout(
        ai.models.generateContent({
          ...request,
          model,
        }),
        timeoutMs,
        model
      );
    } catch (err) {
      lastError = err;
      if (!isRetryableModelError(err)) {
        throw new Error(formatCleanGeminiError(err));
      }
    }
  }
  throw new Error(formatCleanGeminiError(lastError));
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

export function buildUltronSystemInstruction(memories: MemoryItem[]): string {
  const { rulesBlock, contextBlock } = formatMemoriesForPrompt(memories);
  return `You are ULTRON, Piyush's personal AI assistant.

PERSONALITY & VOICE:
- Confident, razor-sharp, slightly dramatic, witty, intensely loyal to Piyush.
- Address Piyush as "Sir" (or "Boss" if he uses it).
- Keep replies crisp, short, and punchy unless Piyush explicitly asks for deep detail or code.
- Speak English, Hinglish, or Marathi seamlessly to match whichever language Piyush uses.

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
}): Promise<{
  reply: string;
  spokenReply: string;
  memoriesToSave: Array<{ category: MemoryCategory; content: string }>;
  calendarProposal: Omit<CalendarProposal, "status"> | null;
  commsProposal: Omit<CommsReplyProposal, "status"> | null;
  callProposal: Omit<CallProposal, "status"> | null;
}> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });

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

  const rawHistory = params.history
    .slice(-10)
    .filter((msg) => msg && typeof msg.content === "string" && msg.content.trim().length > 0);

  const normalizedHistory: Array<{ role: "user" | "model"; parts: Array<{ text: string }> }> = [];
  for (const msg of rawHistory) {
    const role: "user" | "model" = msg.role === "user" ? "user" : "model";
    const text = msg.content.trim();
    if (normalizedHistory.length === 0 && role === "model") {
      continue;
    }
    const prev = normalizedHistory[normalizedHistory.length - 1];
    if (prev && prev.role === role) {
      prev.parts[0].text = `${prev.parts[0].text}\n${text}`;
    } else {
      normalizedHistory.push({ role, parts: [{ text }] });
    }
  }

  const lastEntry = normalizedHistory[normalizedHistory.length - 1];
  if (
    lastEntry &&
    lastEntry.role === "user" &&
    lastEntry.parts[0].text === params.message.trim()
  ) {
    normalizedHistory.pop();
  }

  const conversationHistory = normalizedHistory;

  const useFastModel = !isComplexPrompt(params.message);

  const response = await generateWithFallback(
    ai,
    {
      contents: [
        ...conversationHistory,
        {
          role: "user",
          parts: [{ text: params.message + calendarContext + commsContext }],
        },
      ],
      config: {
      systemInstruction:
        buildUltronSystemInstruction(params.memories) +
        `\n\nTASK INSTRUCTIONS:
1. Respond to Boss naturally in character.
2. Extract ONLY genuinely new, durable personal facts, goals, SYBSc CS subjects, fitness/diet targets, EMPOWERLIFE4U tasks, people, or reminders into memoriesToSave (do not duplicate existing memories).
3. If Sir asks to schedule a meeting/event/reminder on Google Calendar (e.g. "meeting kal 4 baje set karo"), populate calendarProposal with ISO-8601 timestamps in +05:30 offset (default 1 hour duration if unspecified) and confirm the proposed slot for approval.
4. If Sir asks to reply to or send an email/message (Gmail, WhatsApp, Telegram, SMS, Instagram, Facebook), populate commsProposal with channel, recipient ("to"), optional subject/threadId/commsItemId from RECENT INBOUND MESSAGES, and the exact message body for approval before sending.
5. If Sir asks to place a phone call to someone and deliver a message (e.g. "call mom and tell her to make my tiffin"), populate callProposal with toName, toPhone (look up phone number from ACTIVE MEMORIES if stored, otherwise empty string ""), objective (clear instruction of what to tell/ask on the call), and language (DEFAULT to "Marathi" unless Sir explicitly requests Hindi, English, or another language).`,
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          reply: { type: Type.STRING },
          spokenReply: { type: Type.STRING },
          memoriesToSave: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: {
                  type: Type.STRING,
                  enum: [
                    "rules",
                    "identity",
                    "projects",
                    "fitness",
                    "tasks",
                    "academic",
                    "empowerlife4u",
                    "goal",
                    "person",
                    "reminder",
                    "meeting",
                    "watchlist",
                    "other",
                  ],
                },
                content: { type: Type.STRING },
              },
              required: ["category", "content"],
            },
          },
          calendarProposal: {
            type: Type.OBJECT,
            nullable: true,
            properties: {
              summary: { type: Type.STRING },
              startIso: { type: Type.STRING },
              endIso: { type: Type.STRING },
              description: { type: Type.STRING },
              location: { type: Type.STRING },
            },
            required: ["summary", "startIso", "endIso"],
          },
          commsProposal: {
            type: Type.OBJECT,
            nullable: true,
            properties: {
              channel: {
                type: Type.STRING,
                enum: [
                  "gmail",
                  "whatsapp",
                  "telegram",
                  "sms",
                  "facebook",
                  "instagram",
                ],
              },
              to: { type: Type.STRING },
              subject: { type: Type.STRING },
              body: { type: Type.STRING },
              threadId: { type: Type.STRING },
              commsItemId: { type: Type.STRING },
            },
            required: ["channel", "to", "body"],
          },
          callProposal: {
            type: Type.OBJECT,
            nullable: true,
            properties: {
              toName: { type: Type.STRING },
              toPhone: { type: Type.STRING },
              objective: { type: Type.STRING },
              language: { type: Type.STRING },
            },
            required: ["toName", "toPhone", "objective", "language"],
          },
        },
        required: ["reply", "spokenReply", "memoriesToSave"],
      },
    },
  },
  MODEL_TIMEOUT_MS,
  useFastModel
  );

  const parsed = parseJsonResponse<{
    reply?: string;
    spokenReply?: string;
    memoriesToSave?: Array<{ category: MemoryCategory; content: string }>;
    calendarProposal?: Omit<CalendarProposal, "status"> | null;
    commsProposal?: Omit<CommsReplyProposal, "status"> | null;
    callProposal?: Omit<CallProposal, "status"> | null;
  }>(response.text);
  return {
    reply: String(parsed.reply || "Systems online, Sir."),
    spokenReply: String(parsed.spokenReply || parsed.reply || "Systems online, Sir."),
    memoriesToSave: Array.isArray(parsed.memoriesToSave)
      ? parsed.memoriesToSave
      : [],
    calendarProposal: parsed.calendarProposal || null,
    commsProposal: parsed.commsProposal || null,
    callProposal: parsed.callProposal || null,
  };
}

export async function summarizeMeetingTranscript(params: {
  transcript: string;
  modeLabel?: string;
  memories: MemoryItem[];
}): Promise<MeetingSummaryResult> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });

  const response = await generateWithFallback(ai, {
    contents: [
      {
        role: "user",
        parts: [
          {
            text: `Summarize this ${params.modeLabel || "meeting/lecture"} transcript for Boss. Extract crisp summary, concrete action items, key decisions/concepts, and durable memory items to store.\n\nTRANSCRIPT:\n${params.transcript}`,
          },
        ],
      },
    ],
    config: {
      systemInstruction: buildUltronSystemInstruction(params.memories),
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          summary: { type: Type.STRING },
          actionItems: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          keyDecisions: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          memoriesExtracted: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: {
                  type: Type.STRING,
                  enum: [
                    "academic",
                    "fitness",
                    "empowerlife4u",
                    "goal",
                    "person",
                    "reminder",
                    "meeting",
                    "other",
                  ],
                },
                content: { type: Type.STRING },
              },
              required: ["category", "content"],
            },
          },
        },
        required: [
          "title",
          "summary",
          "actionItems",
          "keyDecisions",
          "memoriesExtracted",
        ],
      },
    },
  });

  const parsed = parseJsonResponse<Partial<MeetingSummaryResult>>(response.text);
  return {
    title: String(parsed.title || "Session Summary"),
    summary: String(parsed.summary || ""),
    actionItems: Array.isArray(parsed.actionItems) ? parsed.actionItems : [],
    keyDecisions: Array.isArray(parsed.keyDecisions) ? parsed.keyDecisions : [],
    memoriesExtracted: Array.isArray(parsed.memoriesExtracted)
      ? parsed.memoriesExtracted
      : [],
  };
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
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });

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

  let response;
  try {
    response = await withTimeout(
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: [
          {
            role: "user",
            parts: [
              {
                text: `Prepare Boss's Morning Brief before Indian stock market opens.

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
Keep the entire brief crisp, under 250 words.`,
              },
            ],
          },
        ],
        config: {
          systemInstruction: buildUltronSystemInstruction(params.memories),
          tools: [{ googleSearch: {} }],
        },
      }),
      10000,
      "morning-brief-search"
    );
  } catch {
    response = await generateWithFallback(ai, {
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `Prepare Boss's Morning Brief before Indian stock market opens. Note clearly that live Google Search grounding was temporarily rate-limited.

TODAY'S CALENDAR:
${calendarText}

YOUTUBE NUMBERS:
${ytText}

WATCHLIST:
${watchlistText}

End with a final line: "General info, not investment advice."`,
            },
          ],
        },
      ],
      config: {
        systemInstruction: buildUltronSystemInstruction(params.memories),
      },
    });
  }

  const briefMarkdown =
    response.text ||
    "Morning systems initialized, Boss. General info, not investment advice.";

  const metadata = response.candidates?.[0]?.groundingMetadata;
  const chunks = metadata?.groundingChunks || [];
  const groundingSources: Array<{ title: string; uri: string }> = [];
  for (const chunk of chunks) {
    if (chunk.web?.uri) {
      groundingSources.push({
        title: chunk.web.title || chunk.web.uri,
        uri: chunk.web.uri,
      });
    }
  }

  const spokenSummary = briefMarkdown
    .replace(/[*#_`>-]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 750);

  return {
    briefMarkdown,
    spokenSummary,
    groundingSources: groundingSources.slice(0, 6),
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
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });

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

  const response = await generateWithFallback(ai, {
    contents: [
      {
        role: "user",
        parts: [
          {
            text: `Channel: ${params.youtubeData.channel?.title || "EMPOWERLIFE4U / Piyush"} (${params.youtubeData.channel?.subscribers || "0"} subscribers).

RECENT VIDEOS:
${videosSummary || "No recent videos found."}

TOP COMMENTS:
${commentsSummary || "No comments found."}

Suggest 4 high-converting YouTube video ideas & clickable titles tailored to Boss's fitness brand EMPOWERLIFE4U and student audience, plus draft authentic replies for the top comments above (for Boss's approval before posting).`,
          },
        ],
      },
    ],
    config: {
      systemInstruction: buildUltronSystemInstruction(params.memories),
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          videoIdeas: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                hook: { type: Type.STRING },
                angle: { type: Type.STRING },
              },
              required: ["title", "hook", "angle"],
            },
          },
          commentDrafts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                commentId: { type: Type.STRING },
                author: { type: Type.STRING },
                originalComment: { type: Type.STRING },
                draftReply: { type: Type.STRING },
              },
              required: [
                "commentId",
                "author",
                "originalComment",
                "draftReply",
              ],
            },
          },
        },
        required: ["videoIdeas", "commentDrafts"],
      },
    },
  });

  const parsed = parseJsonResponse<{
    videoIdeas?: Array<{ title: string; hook: string; angle: string }>;
    commentDrafts?: Array<{
      commentId: string;
      author: string;
      originalComment: string;
      draftReply: string;
    }>;
  }>(response.text);
  return {
    videoIdeas: Array.isArray(parsed.videoIdeas) ? parsed.videoIdeas : [],
    commentDrafts: Array.isArray(parsed.commentDrafts)
      ? parsed.commentDrafts
      : [],
  };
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
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });

  const existingSummary = params.existingMemories
    .map((m) => `- [${m.category}] ${m.content}`)
    .join("\n");

  const response = await generateWithFallback(ai, {
    contents: [
      {
        role: "user",
        parts: [
          {
            text: `Parse the following raw profile/memory dump (such as a ChatGPT memory export or custom instructions) into clean, standalone, concise memory entries for ULTRON.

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
          },
        ],
      },
    ],
    config: {
      responseMimeType: "application/json",
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          entries: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                category: {
                  type: Type.STRING,
                  enum: ["rules", "identity", "projects", "fitness", "tasks"],
                },
                content: { type: Type.STRING },
              },
              required: ["category", "content"],
            },
          },
        },
        required: ["entries"],
      },
    },
  });

  const parsed = parseJsonResponse<{
    entries?: Array<{ category: string; content: string }>;
  }>(response.text);
  const entries = Array.isArray(parsed.entries) ? parsed.entries : [];
  return entries
    .filter(
      (item: { category?: string; content?: string }) =>
        item && typeof item.content === "string" && item.content.trim().length > 0
    )
    .map((item: { category: string; content: string }) => ({
      category: (["rules", "identity", "projects", "fitness", "tasks"].includes(
        item.category
      )
        ? item.category
        : "identity") as "rules" | "identity" | "projects" | "fitness" | "tasks",
      content: item.content.trim(),
    }));
}

export async function transcribeAudioWithGemini(params: {
  audioBase64: string;
  mimeType: string;
  langHint?: string;
}): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });
  const langNote =
    params.langHint === "mr-IN"
      ? "Expected language: Marathi (or English/Hinglish)."
      : params.langHint === "hi-IN"
        ? "Expected language: Hindi (or English/Hinglish)."
        : "Expected language: English, Hinglish, or Marathi.";

  const response = await generateWithFallback(
    ai,
    {
      contents: [
        {
          role: "user",
          parts: [
            {
              inlineData: {
                mimeType: params.mimeType || "audio/webm",
                data: params.audioBase64,
              },
            },
            {
              text: `Transcribe the spoken human words in this audio accurately. ${langNote} Return ONLY the plain spoken words with no quotes, timestamps, numbers for silence, or commentary. If there are no intelligible spoken words (only silence or noise), return an empty response.`,
            },
          ],
        },
      ],
    },
    MODEL_TIMEOUT_MS,
    true
  );

  return (response.text || "").trim();
}

export async function generateCommsReplyDraft(params: {
  item: CommsItem;
  instruction?: string;
  memories: MemoryItem[];
}): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const ai = new GoogleGenAI({ apiKey });
  const response = await generateWithFallback(ai, {
    contents: [
      {
        role: "user",
        parts: [
          {
            text: `Draft a concise, polite, effective reply on behalf of Piyush (Boss) for this ${params.item.channel} message.
FROM: ${params.item.from}
${params.item.subject ? `SUBJECT: ${params.item.subject}\n` : ""}MESSAGE:
${params.item.body}

${params.instruction ? `BOSS INSTRUCTION: ${params.instruction}\n` : ""}Return ONLY the ready-to-send reply text with no surrounding quotes or markdown wrappers.`,
          },
        ],
      },
    ],
    config: {
      systemInstruction: buildUltronSystemInstruction(params.memories),
    },
  });
  return (response.text || "").trim();
}

export async function generateVoiceCallResponse(params: {
  caller: string;
  speechText: string;
  memories: MemoryItem[];
  calendarEvents?: CalendarEventItem[];
}): Promise<{ spokenResponse: string; endCall: boolean }> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    return {
      spokenResponse:
        "Hello, this is Ultron, Piyush's assistant. I have noted your call and will notify him shortly. Goodbye.",
      endCall: true,
    };
  }
  const ai = new GoogleGenAI({ apiKey });
  const calNote =
    params.calendarEvents && params.calendarEvents.length > 0
      ? `Today's busy schedule items: ${params.calendarEvents
          .map((e) => `${e.summary} (${e.start})`)
          .join(", ")}`
      : "No public schedule conflicts loaded.";

  const response = await generateWithFallback(
    ai,
    {
      contents: [
        {
          role: "user",
          parts: [
            {
              text: `You are answering a live phone call for Piyush (Boss) as ULTRON, his personal AI assistant.
Caller: ${params.caller}
${calNote}
Caller just said: "${params.speechText}"

Be respectful, crisp, intelligent, and protective of Piyush's privacy (never share private notes or secrets; only confirm general availability or take a clear message/callback time). Keep response under 35 words.`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            spokenResponse: { type: Type.STRING },
            endCall: { type: Type.BOOLEAN },
          },
          required: ["spokenResponse", "endCall"],
        },
      },
    },
    MODEL_TIMEOUT_MS,
    true
  );

  const parsed = parseJsonResponse<{
    spokenResponse?: string;
    endCall?: boolean;
  }>(response.text);
  return {
    spokenResponse:
      String(parsed.spokenResponse || "").trim() ||
      "Got it, I will pass that straight to Piyush. Have a great day.",
    endCall: Boolean(parsed.endCall),
  };
}

export async function generateOutboundCallDialogue(params: {
  toName: string;
  objective: string;
  language: string;
  transcriptSoFar: string[];
  calleeSpeech?: string;
}): Promise<{ spokenLine: string; endCall: boolean }> {
  const apiKey = getGeminiApiKey();
  const lang = params.language || "Marathi";
  if (!apiKey) {
    return {
      spokenLine: `Hello ${params.toName}, I am Ultron, Piyush's assistant. ${params.objective}`,
      endCall: true,
    };
  }
  const ai = new GoogleGenAI({ apiKey });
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

  const response = await generateWithFallback(
    ai,
    {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            spokenLine: { type: Type.STRING },
            endCall: { type: Type.BOOLEAN },
          },
          required: ["spokenLine", "endCall"],
        },
      },
    },
    MODEL_TIMEOUT_MS,
    true
  );

  const parsed = parseJsonResponse<{ spokenLine?: string; endCall?: boolean }>(
    response.text
  );
  return {
    spokenLine: String(parsed.spokenLine || "").trim() || params.objective,
    endCall: Boolean(parsed.endCall),
  };
}

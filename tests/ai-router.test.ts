import assert from "node:assert/strict";
import test from "node:test";
import { callGroqChat } from "@/lib/server/ai/groq-provider";
import { resolveProviderOrder, routeStructuredTask, routeTextTask } from "@/lib/server/ai/router";
import { GEMINI_CHAT_SCHEMA, GROQ_CHAT_SCHEMA } from "@/lib/server/ai/schemas";
import { AiProviderError } from "@/lib/server/ai/types";
import {
  parseJsonSafe,
  validateBulkMemoriesPayload,
  validateChatReplyPayload,
  validateMeetingSummaryPayload,
  validateOutboundCallPayload,
  validateVoiceCallPayload,
  validateYouTubeDraftsPayload,
} from "@/lib/server/ai/validation";
import { buildUltronSystemInstruction, isComplexPrompt } from "@/lib/server/gemini";
import type { MemoryItem } from "@/lib/types";

test("resolveProviderOrder respects auto, explicit provider, fallback flag, and capabilities", () => {
  assert.deepEqual(
    resolveProviderOrder("chat", {
      providerSetting: "auto",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["groq", "gemini"]
  );

  assert.deepEqual(
    resolveProviderOrder("structured", {
      providerSetting: "auto",
      fallbackEnabled: true,
      hasGroqKey: false,
      hasGeminiKey: true,
    }),
    ["gemini"]
  );

  assert.deepEqual(
    resolveProviderOrder("chat", {
      providerSetting: "groq",
      fallbackEnabled: false,
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["groq"]
  );

  assert.deepEqual(
    resolveProviderOrder("chat", {
      providerSetting: "gemini",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["gemini", "groq"]
  );

  assert.deepEqual(
    resolveProviderOrder("search_grounding", {
      providerSetting: "groq",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["gemini"]
  );

  assert.deepEqual(
    resolveProviderOrder("audio_transcription", {
      providerSetting: "groq",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    }),
    ["gemini"]
  );

  assert.throws(
    () =>
      resolveProviderOrder("search_grounding", {
        providerSetting: "groq",
        fallbackEnabled: true,
        hasGroqKey: true,
        hasGeminiKey: false,
      }),
    /GEMINI_API_KEY is required/
  );

  assert.throws(
    () =>
      resolveProviderOrder("chat", {
        providerSetting: "auto",
        fallbackEnabled: true,
        hasGroqKey: false,
        hasGeminiKey: false,
      }),
    /No AI provider API key is configured/
  );
});

test("routeStructuredTask uses Groq when healthy and skips Gemini", async () => {
  let geminiCalled = false;

  const result = await routeStructuredTask({
    taskName: "chat_reply",
    prompt: "Hey Ultron",
    systemInstruction: "Be Ultron.",
    groqSchema: GROQ_CHAT_SCHEMA,
    geminiSchema: GEMINI_CHAT_SCHEMA,
    validator: validateChatReplyPayload,
    availability: {
      providerSetting: "auto",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    },
    invokers: {
      groq: async () => ({
        model: "openai/gpt-oss-120b",
        text: JSON.stringify({
          reply: "Systems nominal, Sir.",
          spokenReply: "Systems nominal, Sir.",
          memoriesToSave: [],
          calendarProposal: null,
          commsProposal: null,
          callProposal: null,
        }),
      }),
      gemini: async () => {
        geminiCalled = true;
        throw new Error("Should not be called");
      },
    },
  });

  assert.equal(geminiCalled, false);
  assert.equal(result.meta.provider, "groq");
  assert.equal(result.meta.fallbackUsed, false);
  assert.equal(result.meta.attempts, 1);
  assert.equal(result.data.reply, "Systems nominal, Sir.");
});

test("routeStructuredTask falls back to Gemini on Groq quota exhaustion (429)", async () => {
  const result = await routeStructuredTask({
    taskName: "chat_reply",
    prompt: "Schedule meeting tomorrow at 4pm",
    groqSchema: GROQ_CHAT_SCHEMA,
    geminiSchema: GEMINI_CHAT_SCHEMA,
    validator: validateChatReplyPayload,
    availability: {
      providerSetting: "auto",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    },
    invokers: {
      groq: async () => {
        throw new AiProviderError({
          provider: "groq",
          status: 429,
          retryable: true,
          quotaExhausted: true,
          message: "Rate limit reached",
        });
      },
      gemini: async () => ({
        model: "gemini-3.5-flash-lite",
        text: JSON.stringify({
          reply: "Meeting slot queued for approval, Sir.",
          spokenReply: "Meeting slot queued for approval, Sir.",
          memoriesToSave: [],
          calendarProposal: {
            summary: "Team Sync",
            startIso: "2026-12-07T16:00:00+05:30",
            endIso: "2026-12-07T17:00:00+05:30",
          },
        }),
      }),
    },
  });

  assert.equal(result.meta.provider, "gemini");
  assert.equal(result.meta.fallbackUsed, true);
  assert.equal(result.meta.attempts, 2);
  assert.equal(result.data.calendarProposal?.summary, "Team Sync");
  assert.equal(result.data.commsProposal, null);
  assert.equal(result.data.callProposal, null);
});

test("routeStructuredTask falls back to Gemini on timeout and malformed JSON", async () => {
  const timeoutResult = await routeStructuredTask({
    taskName: "chat_reply",
    prompt: "Hello",
    groqSchema: GROQ_CHAT_SCHEMA,
    geminiSchema: GEMINI_CHAT_SCHEMA,
    validator: validateChatReplyPayload,
    availability: {
      providerSetting: "groq",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    },
    invokers: {
      groq: async () => {
        throw new AiProviderError({
          provider: "groq",
          timedOut: true,
          retryable: true,
          message: "Groq request timed out after 18000ms",
        });
      },
      gemini: async () => ({
        model: "gemini-3.1-flash-lite",
        text: JSON.stringify({
          reply: "Fallback online, Sir.",
          spokenReply: "Fallback online, Sir.",
          memoriesToSave: [],
        }),
      }),
    },
  });

  assert.equal(timeoutResult.meta.provider, "gemini");
  assert.equal(timeoutResult.data.reply, "Fallback online, Sir.");

  const malformedResult = await routeStructuredTask({
    taskName: "chat_reply",
    prompt: "Hello",
    groqSchema: GROQ_CHAT_SCHEMA,
    geminiSchema: GEMINI_CHAT_SCHEMA,
    validator: validateChatReplyPayload,
    availability: {
      providerSetting: "groq",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    },
    invokers: {
      groq: async () => ({
        model: "openai/gpt-oss-120b",
        text: "{not valid json",
      }),
      gemini: async () => ({
        model: "gemini-3.5-flash-lite",
        text: "```json\n{\"reply\":\"Recovered from malformed output, Sir.\",\"spokenReply\":\"Recovered, Sir.\",\"memoriesToSave\":[]}\n```",
      }),
    },
  });

  assert.equal(malformedResult.meta.provider, "gemini");
  assert.equal(malformedResult.data.reply, "Recovered from malformed output, Sir.");
});

test("routeStructuredTask reports aggregated failure cleanly without infinite loops", async () => {
  let groqCalls = 0;
  let geminiCalls = 0;

  await assert.rejects(
    () =>
      routeStructuredTask({
        taskName: "chat_reply",
        prompt: "Hello",
        groqSchema: GROQ_CHAT_SCHEMA,
        geminiSchema: GEMINI_CHAT_SCHEMA,
        validator: validateChatReplyPayload,
        availability: {
          providerSetting: "auto",
          fallbackEnabled: true,
          hasGroqKey: true,
          hasGeminiKey: true,
        },
        invokers: {
          groq: async () => {
            groqCalls += 1;
            throw new AiProviderError({
              provider: "groq",
              status: 429,
              quotaExhausted: true,
              message: "Groq quota exhausted",
            });
          },
          gemini: async () => {
            geminiCalls += 1;
            throw new AiProviderError({
              provider: "gemini",
              status: 429,
              quotaExhausted: true,
              message: "Gemini quota exhausted",
            });
          },
        },
      }),
    /All AI providers failed for chat_reply.*Groq quota exhausted.*Gemini quota exhausted/
  );

  assert.equal(groqCalls, 1);
  assert.equal(geminiCalls, 1);
});

test("callGroqChat sends strict json_schema, handles 429 retry-after, and times out cleanly", async () => {
  let capturedBody: Record<string, unknown> | null = null;

  const okRes = await callGroqChat({
    apiKey: "test-key",
    model: "openai/gpt-oss-120b",
    fastModel: "openai/gpt-oss-20b",
    prompt: "Hi",
    systemInstruction: "You are Ultron.",
    schemaSpec: GROQ_CHAT_SCHEMA,
    fetchImpl: async (_url, init) => {
      capturedBody = JSON.parse(String(init?.body || "{}"));
      return new Response(
        JSON.stringify({
          model: "openai/gpt-oss-120b",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  reply: "Ready, Sir.",
                  spokenReply: "Ready, Sir.",
                  memoriesToSave: [],
                  calendarProposal: null,
                  commsProposal: null,
                  callProposal: null,
                }),
              },
            },
          ],
        }),
        { status: 200 }
      );
    },
  });

  assert.equal(okRes.model, "openai/gpt-oss-120b");
  assert.ok(capturedBody);
  const rf = (capturedBody as Record<string, unknown>).response_format as {
    type: string;
    json_schema?: { strict?: boolean; name?: string };
  };
  assert.equal(rf.type, "json_schema");
  assert.equal(rf.json_schema?.strict, true);
  assert.equal(rf.json_schema?.name, "ultron_chat_reply");

  await assert.rejects(
    () =>
      callGroqChat({
        apiKey: "test-key",
        model: "openai/gpt-oss-120b",
        fastModel: "openai/gpt-oss-120b",
        prompt: "Hi",
        fetchImpl: async () =>
          new Response(
            JSON.stringify({ error: { message: "Rate limit exceeded" } }),
            { status: 429, headers: { "retry-after": "12" } }
          ),
      }),
    (err: unknown) =>
      err instanceof AiProviderError &&
      err.quotaExhausted === true &&
      err.status === 429 &&
      /retry-after: 12s/.test(err.message)
  );

  await assert.rejects(
    () =>
      callGroqChat({
        apiKey: "test-key",
        model: "openai/gpt-oss-120b",
        fastModel: "openai/gpt-oss-120b",
        prompt: "Hi",
        timeoutMs: 25,
        fetchImpl: (_url, init) =>
          new Promise((_, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const abortErr = new Error("Aborted");
              abortErr.name = "AbortError";
              reject(abortErr);
            });
          }),
      }),
    (err: unknown) =>
      err instanceof AiProviderError &&
      err.timedOut === true &&
      err.retryable === true
  );
});

test("runtime validators sanitize proposals, nullable fields, and reject invalid structures", () => {
  assert.throws(() => parseJsonSafe("not-json"), /Malformed JSON/);
  assert.throws(() => parseJsonSafe("[]"), /expected a top-level JSON object/);

  const chat = validateChatReplyPayload({
    reply: "Draft ready, Sir.",
    memoriesToSave: [
      { category: "rules", content: "Always keep replies concise." },
      { category: "unknown_cat", content: "Backup note." },
      { category: "fitness", content: "" },
    ],
    calendarProposal: null,
    commsProposal: {
      channel: "gmail",
      to: "coach@example.com",
      body: "Confirming tomorrow's session.",
      subject: null,
    },
    callProposal: {
      toName: "Mom",
      toPhone: "",
      objective: "Tell her to pack tiffin",
    },
  });

  assert.equal(chat.spokenReply, "Draft ready, Sir.");
  assert.equal(chat.memoriesToSave.length, 2);
  assert.equal(chat.memoriesToSave[1].category, "other");
  assert.equal(chat.calendarProposal, null);
  assert.equal(chat.commsProposal?.channel, "gmail");
  assert.equal(chat.commsProposal?.subject, undefined);
  assert.equal(chat.callProposal?.language, "Marathi");

  const sanitizedInvalidProposals = validateChatReplyPayload({
    reply: "Hello Sir.",
    commsProposal: { channel: "invalid_channel", to: "x", body: "y" },
    calendarProposal: { summary: "Only summary" },
    callProposal: { toName: "", objective: "test" },
  });
  assert.equal(sanitizedInvalidProposals.commsProposal, null);
  assert.equal(sanitizedInvalidProposals.calendarProposal, null);
  assert.equal(sanitizedInvalidProposals.callProposal, null);

  assert.throws(
    () => validateChatReplyPayload({ reply: "   " }),
    /missing reply text/
  );

  const meeting = validateMeetingSummaryPayload({
    title: "SYBSc CS OS Lecture",
    summary: "Covered deadlocks and Banker's algorithm.",
    actionItems: ["Revise chapter 4", ""],
  });
  assert.deepEqual(meeting.actionItems, ["Revise chapter 4"]);
  assert.deepEqual(meeting.keyDecisions, []);

  const yt = validateYouTubeDraftsPayload({
    videoIdeas: [{ title: "Protein on Student Budget", hook: "Stop skipping meals", angle: "Hostel prep" }],
    commentDrafts: [{ commentId: "c1", author: "Rahul", originalComment: "Nice!", draftReply: "Thank you!" }],
  });
  assert.equal(yt.videoIdeas.length, 1);
  assert.equal(yt.commentDrafts.length, 1);

  const bulk = validateBulkMemoriesPayload({
    entries: [
      { category: "rules", content: "Never add inline code comments." },
      { category: "unknown", content: "Pune resident." },
    ],
  });
  assert.equal(bulk[0].category, "rules");
  assert.equal(bulk[1].category, "identity");

  const voice = validateVoiceCallPayload({
    spokenResponse: "Piyush is in class right now.",
    endCall: 0,
  });
  assert.equal(voice.endCall, false);

  const outbound = validateOutboundCallPayload({
    spokenLine: "नमस्कार, मी अल्ट्रॉन बोलतोय.",
    endCall: false,
  });
  assert.equal(outbound.endCall, false);
});

test("routeTextTask falls back cleanly and buildUltronSystemInstruction injects rules", async () => {
  const routed = await routeTextTask({
    taskName: "telegram_reply",
    prompt: "Hi",
    availability: {
      providerSetting: "auto",
      fallbackEnabled: true,
      hasGroqKey: true,
      hasGeminiKey: true,
    },
    invokers: {
      groq: async () => ({ model: "openai/gpt-oss-20b", text: "   " }),
      gemini: async () => ({
        model: "gemini-3.1-flash-lite",
        text: "At your service, Sir.",
      }),
    },
  });

  assert.equal(routed.meta.provider, "gemini");
  assert.equal(routed.data, "At your service, Sir.");

  const memories: MemoryItem[] = [
    {
      id: "1",
      category: "rules",
      content: "Keep replies under 2 sentences.",
      source: "import",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "2",
      category: "fitness",
      content: "Daily protein target is 140g.",
      source: "manual",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  ];
  const instruction = buildUltronSystemInstruction(memories);
  assert.match(instruction, /MANDATORY BEHAVIORAL RULES/);
  assert.match(instruction, /Keep replies under 2 sentences/);
  assert.match(instruction, /\[fitness\] Daily protein target is 140g/);

  assert.equal(isComplexPrompt("Hey Ultron"), false);
  assert.equal(isComplexPrompt("Write a TypeScript binary search function"), true);
});

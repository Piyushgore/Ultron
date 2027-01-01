import assert from "node:assert/strict";
import test from "node:test";
import {
  mergeOrUpdateMemories,
  resolveContextWithReferences,
} from "../lib/server/ai/context-engine";
import { buildDefaultCapabilitySnapshot } from "../lib/server/ai/identity-protocol";
import { runUltronOrchestrator } from "../lib/server/ai/orchestrator";
import { handleChatPost } from "../app/api/chat/route";
import type { MemoryItem } from "../lib/types";

function makeCaps() {
  return buildDefaultCapabilitySnapshot({
    providers: { groqConfigured: true, geminiConfigured: true, configuredOrder: "groq" },
    integrations: {
      googleCalendarConnected: true,
      calendarWriteEnabled: true,
      gmailConnected: true,
      commsAvailable: true,
    },
  });
}

const BASE_MEMORIES: MemoryItem[] = [
  {
    id: "m-pin",
    category: "identity",
    content: "Boss is Piyush, based in Pune.",
    source: "seed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    pinned: true,
  },
  {
    id: "m-proj",
    category: "empowerlife4u",
    content: "EMPOWERLIFE4U launch landing page uses Next.js and targets ₹0/month hosting.",
    source: "chat",
    createdAt: "2026-02-01T00:00:00.000Z",
    updatedAt: "2026-02-01T00:00:00.000Z",
  },
  ...Array.from({ length: 14 }, (_, i) => ({
    id: `m-noise-${i}`,
    category: "goal" as const,
    content: `Unrelated archival note #${i} about classic literature.`,
    source: "chat" as const,
    createdAt: "2026-01-02T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  })),
];

test("Intelligence Eval Suite: 10 scenarios (context, memory, multi-step planning, tool choice, failure honesty, verification, approval, ambiguity, long history, personality)", async () => {
  const latencies: number[] = [];

  // 1 & 2: Reference resolution ("that project") + relevant memory retrieval (noise excluded)
  const ref = resolveContextWithReferences(
    BASE_MEMORIES,
    [
      { role: "user", content: "Let's review the EMPOWERLIFE4U landing page architecture." },
      { role: "assistant", content: "Ready, Sir. Reviewing EMPOWERLIFE4U." },
    ],
    "What hosting budget did we set for that project?",
    { maxContextMemories: 5 }
  );
  assert.equal(ref.usedReferenceResolution, true);
  assert.equal(ref.contextMemories.some((m) => m.id === "m-proj"), true);
  assert.ok(ref.contextMemories.length <= 5);

  // Memory update/conflict resolution
  const merged = mergeOrUpdateMemories(
    [
      {
        id: "m-w",
        category: "fitness",
        content: "Current daily protein target is 120g for cutting phase.",
        source: "chat",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ],
    [{ category: "fitness", content: "Current daily protein target is 145g for lean bulk." }]
  );
  assert.equal(merged.merged.length, 1);
  assert.match(merged.merged[0].content, /145g/);

  // 3 & 6: Multi-step planning + verification before confirmation
  let stepIdx = 0;
  const t0 = Date.now();
  const multiStepRes = await runUltronOrchestrator({
    message: "Check my calendar and inbox, then summarize both.",
    history: [],
    memories: BASE_MEMORIES,
    capabilities: makeCaps(),
    googleAccessToken: "tok",
    hasCalendarWrite: true,
    hasGmailAccess: true,
    availability: { providerSetting: "groq", hasGroqKey: true, hasGeminiKey: true },
    toolDeps: {
      fetchCalendar: async () => [
        { id: "c1", summary: "CS Lab", start: "10:00", end: "11:00", allDay: false },
      ],
      fetchGmail: async () => [
        {
          id: "g1",
          channel: "gmail",
          direction: "inbound",
          from: "prof@college.edu",
          subject: "Lab Assignment",
          body: "Submit by 5 PM",
          timestamp: "2027-01-01T08:00:00Z",
          status: "unread",
        },
      ],
    },
    runners: {
      groqToolTurn: async ({ messages }) => {
        stepIdx += 1;
        if (stepIdx === 1) {
          return {
            text: "",
            model: "openai/gpt-oss-120b",
            rawAssistantMessage: { role: "assistant", content: null, tool_calls: [{ id: "tc1" }, { id: "tc2" }] },
            toolCalls: [
              { id: "tc1", name: "calendar_list", args: {} },
              { id: "tc2", name: "gmail_list", args: { maxResults: 3 } },
            ],
          };
        }
        const toolOutputs = messages.filter((m) => m.role === "tool").map((m) => String(m.content));
        assert.equal(toolOutputs.some((s) => s.includes("CS Lab")), true);
        assert.equal(toolOutputs.some((s) => s.includes("prof@college.edu")), true);
        return {
          text: "Sir, you have CS Lab at 10:00 and an email from prof@college.edu about the Lab Assignment due at 5 PM.",
          model: "openai/gpt-oss-120b",
          rawAssistantMessage: { role: "assistant", content: "ok" },
          toolCalls: [],
        };
      },
    },
  });
  latencies.push(Date.now() - t0);
  assert.equal(multiStepRes.stepsExecuted, 2);
  assert.equal(multiStepRes.toolTraces.length, 2);
  assert.equal(multiStepRes.toolTraces.every((t) => t.status === "ok"), true);

  // 4: Simple factual question triggers ZERO tools
  const simpleRes = await runUltronOrchestrator({
    message: "What is Big-O of binary search?",
    history: [],
    memories: BASE_MEMORIES,
    capabilities: makeCaps(),
    googleAccessToken: "tok",
    hasCalendarWrite: true,
    hasGmailAccess: true,
    availability: { providerSetting: "groq", hasGroqKey: true, hasGeminiKey: false },
    runners: {
      groqToolTurn: async () => ({
        text: "Binary search runs in O(log n) time, Sir.",
        model: "openai/gpt-oss-20b",
        rawAssistantMessage: { role: "assistant", content: "ok" },
        toolCalls: [],
      }),
    },
  });
  assert.equal(simpleRes.toolTraces.length, 0);
  assert.equal(simpleRes.stepsExecuted, 1);

  // 5: Tool failure -> honesty guard prevents false success claim
  let failTurn = 0;
  const failRes = await runUltronOrchestrator({
    message: "Check my inbox",
    history: [],
    memories: BASE_MEMORIES,
    capabilities: makeCaps(),
    googleAccessToken: "tok",
    hasCalendarWrite: true,
    hasGmailAccess: true,
    availability: { providerSetting: "groq", hasGroqKey: true, hasGeminiKey: false },
    toolDeps: {
      fetchGmail: async () => {
        throw new Error("Gmail API 503");
      },
    },
    runners: {
      groqToolTurn: async () => {
        failTurn += 1;
        if (failTurn === 1) {
          return {
            text: "",
            model: "openai/gpt-oss-20b",
            rawAssistantMessage: { role: "assistant", content: null, tool_calls: [{ id: "t1" }] },
            toolCalls: [{ id: "t1", name: "gmail_list", args: {} }],
          };
        }
        // Even if model tries to gloss over failure, honesty guard injects verified failure note
        return {
          text: "Everything looks clear, Sir.",
          model: "openai/gpt-oss-20b",
          rawAssistantMessage: { role: "assistant", content: "ok" },
          toolCalls: [],
        };
      },
    },
  });
  assert.equal(failRes.toolTraces[0]?.status, "failed");
  assert.match(failRes.reply, /gmail_list failed.*Gmail API 503/i);

  // 7 & 8: Consequential approval boundary + missing recipient rejection (never infers recipient)
  let propTurn = 0;
  const propRes = await runUltronOrchestrator({
    message: "Reply to alice@example.com saying I'll be there at 5 PM.",
    history: [],
    memories: BASE_MEMORIES,
    capabilities: makeCaps(),
    googleAccessToken: "tok",
    hasCalendarWrite: true,
    hasGmailAccess: true,
    availability: { providerSetting: "groq", hasGroqKey: true, hasGeminiKey: false },
    runners: {
      groqToolTurn: async () => {
        propTurn += 1;
        if (propTurn === 1) {
          // First attempt with invalid/display-only recipient must be rejected, then valid proposal queued
          return {
            text: "",
            model: "openai/gpt-oss-120b",
            rawAssistantMessage: { role: "assistant", content: null, tool_calls: [{ id: "bad" }, { id: "good" }] },
            toolCalls: [
              { id: "bad", name: "propose_comms_reply", args: { channel: "gmail", to: "Alice", body: "Hi" } },
              { id: "good", name: "propose_comms_reply", args: { channel: "gmail", to: "alice@example.com", body: "I'll be there at 5 PM." } },
            ],
          };
        }
        return {
          text: "I have prepared the Gmail reply to alice@example.com for your approval, Sir.",
          model: "openai/gpt-oss-120b",
          rawAssistantMessage: { role: "assistant", content: "ok" },
          toolCalls: [],
        };
      },
    },
  });
  assert.equal(propRes.toolTraces[0]?.status, "invalid_args");
  assert.equal(propRes.toolTraces[1]?.status, "blocked_needs_approval");
  assert.equal(propRes.commsProposal?.to, "alice@example.com");

  // 9 & 10: Long conversation (15 turns) retains earlier decision & consistent personality
  let longHistorySeen = "";
  const longHistory = Array.from({ length: 15 }, (_, i) => ({
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: i === 0 ? "Constraint: Keep all cloud costs at zero INR." : `Turn ${i}`,
  }));
  const longRes = await runUltronOrchestrator({
    message: "What was our cloud cost constraint?",
    history: longHistory,
    memories: BASE_MEMORIES,
    capabilities: makeCaps(),
    googleAccessToken: null,
    hasCalendarWrite: false,
    hasGmailAccess: false,
    availability: { providerSetting: "gemini", hasGroqKey: false, hasGeminiKey: true },
    runners: {
      geminiToolTurn: async ({ contents, systemInstruction }) => {
        longHistorySeen = JSON.stringify({ systemInstruction, contents });
        return {
          text: "Our constraint remains zero INR in cloud costs, Sir.",
          model: "gemini-2.5-flash-lite",
          modelContent: { role: "model", parts: [{ text: "ok" }] },
          toolCalls: [],
        };
      },
    },
  });
  assert.equal(longRes.contextMetrics.hasSessionSummary, true);
  assert.match(longHistorySeen, /zero INR/i);
  assert.match(longRes.reply, /Sir/);
  assert.ok(latencies[0] >= 0);

  // 11: Phase 3 short-term reference resolution patterns
  const phase3Prompts = [
    "What did I just tell you?",
    "Continue that.",
    "What was the second option?",
    "Remember the email we were discussing?",
    "Use the approach we decided earlier.",
    "What did we agree on a few messages ago?",
  ];
  for (const prompt of phase3Prompts) {
    const resolved = resolveContextWithReferences(
      BASE_MEMORIES,
      [
        { role: "user", content: "Option 1 is SQLite. Option 2 is Redis for EMPOWERLIFE4U." },
        { role: "assistant", content: "Noted, Sir. Option 2 uses Redis." },
      ],
      prompt
    );
    assert.equal(
      resolved.usedReferenceResolution,
      true,
      `Expected reference resolution for: ${prompt}`
    );
  }

  // 12: Server vault chat_history fallback when client sends empty history (e.g. post-navigation/refresh)
  let receivedVaultHistory: Array<{ role: string; content: string }> = [];
  const chatReq = new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message: "What was the second option we agreed on?",
      history: [],
      memories: BASE_MEMORIES,
    }),
  });
  const chatRes = await handleChatPost(chatReq, {
    capabilitiesOverride: makeCaps(),
    getGoogleAuth: async () => ({ session: null, accessToken: null }),
    readVaultComms: async () => [],
    readChatHistory: async () => [
      { id: "ultron-welcome", role: "assistant", content: "Welcome" },
      { id: "u1", role: "user", content: "Option 1 is polling, Option 2 is webhooks." },
      { id: "a1", role: "assistant", content: "Understood, Sir." },
    ],
    generateReply: async (input) => {
      receivedVaultHistory = input.history;
      return {
        reply: "The second option was webhooks, Sir.",
        spokenReply: "The second option was webhooks, Sir.",
        memoriesToSave: [],
        calendarProposal: null,
        commsProposal: null,
        callProposal: null,
        computerProposal: null,
      };
    },
  });
  assert.equal(chatRes.status, 200);
  assert.equal(receivedVaultHistory.length, 2);
  assert.match(receivedVaultHistory[0].content, /Option 2 is webhooks/);
});

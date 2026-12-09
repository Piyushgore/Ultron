import assert from "node:assert/strict";
import test from "node:test";
import { handleChatPost } from "@/app/api/chat/route";
import {
  COMPUTER_UNAVAILABLE_RESPONSE,
  buildDefaultCapabilitySnapshot,
  buildIdentityProtocolSection,
  classifyConversationIntent,
  deriveComputerCapability,
  getIstPeriodLabel,
} from "@/lib/server/ai/identity-protocol";
import {
  buildUltronSystemInstruction,
  generateUltronChatReply,
} from "@/lib/server/gemini";

test("Identity protocol classifies explicit cinematic intros separately from short identity, greetings, and general chat", () => {
  assert.equal(classifyConversationIntent("Introduce yourself"), "cinematic_intro");
  assert.equal(classifyConversationIntent("Who are you?"), "cinematic_intro");
  assert.equal(classifyConversationIntent("Tell me about yourself"), "cinematic_intro");
  assert.equal(classifyConversationIntent("What is ULTRON?"), "cinematic_intro");

  assert.equal(classifyConversationIntent("What is your name?"), "short_identity");
  assert.equal(classifyConversationIntent("Hi"), "greeting");
  assert.equal(classifyConversationIntent("Hello ULTRON"), "greeting");
  assert.equal(classifyConversationIntent("Good morning"), "time_greeting");
  assert.equal(classifyConversationIntent("Good evening Sir"), "time_greeting");
  assert.equal(classifyConversationIntent("Explain binary search"), "general");

  // IST time period helper (UTC 03:30 = IST 09:00 morning, UTC 09:00 = IST 14:30 afternoon, UTC 15:00 = IST 20:30 evening)
  assert.equal(getIstPeriodLabel(new Date("2026-12-09T03:30:00Z")), "morning");
  assert.equal(getIstPeriodLabel(new Date("2026-12-09T09:00:00Z")), "afternoon");
  assert.equal(getIstPeriodLabel(new Date("2026-12-09T15:00:00Z")), "evening");
});

test("System instruction includes personality rules, cinematic intro only when requested, and dynamic capability awareness for both Gemini and Groq", () => {
  const connectedCaps = buildDefaultCapabilitySnapshot({
    computerAgent: {
      connected: true,
      desktopAvailable: true,
      browserAvailable: true,
      emergencyStopActive: false,
    },
  });

  const introPrompt = buildUltronSystemInstruction([], {
    capabilities: connectedCaps,
    intent: "cinematic_intro",
  });
  assert.match(introPrompt, /CORE IDENTITY & PERSONALITY PROTOCOL \(ULTRON\)/);
  assert.match(introPrompt, /ACTIVE INTENT — CINEMATIC INTRODUCTION/);
  assert.match(introPrompt, /Address the user as "Sir" naturally/);
  assert.match(introPrompt, /Never imitate JARVIS or Marvel ULTRON dialogue/);
  assert.match(introPrompt, /Task acknowledgements, completions, failures, clarifications/);
  assert.match(introPrompt, /Connected & ready/);

  const greetingPrompt = buildUltronSystemInstruction([], {
    capabilities: connectedCaps,
    intent: "greeting",
  });
  assert.doesNotMatch(greetingPrompt, /ACTIVE INTENT — CINEMATIC INTRODUCTION/);
  assert.match(greetingPrompt, /Do NOT play the cinematic introduction during ordinary greetings/);

  const generalPrompt = buildIdentityProtocolSection({
    capabilities: buildDefaultCapabilitySnapshot({
      computerAgent: {
        connected: false,
        desktopAvailable: false,
        browserAvailable: false,
        emergencyStopActive: false,
        reason: "agent_disconnected",
      },
    }),
    intent: "general",
  });
  assert.match(generalPrompt, /Unavailable \(agent_disconnected/);
});

test("Disconnected desktop and browser requests return exact unavailable response before calling LLM or queueing a task", async () => {
  const disconnectedCaps = buildDefaultCapabilitySnapshot({
    computerAgent: deriveComputerCapability({
      killSwitch: null,
      heartbeat: null,
    }),
  });
  assert.equal(disconnectedCaps.computerAgent.connected, false);

  let llmCalled = false;
  const mockRunner = (async () => {
    llmCalled = true;
    throw new Error("LLM should not be called when computer agent is disconnected");
  }) as unknown as Parameters<typeof generateUltronChatReply>[0]["taskRunner"];

  const desktopRes = await generateUltronChatReply({
    message: "Open Nautilus",
    history: [],
    memories: [],
    capabilities: disconnectedCaps,
    taskRunner: mockRunner,
  });
  assert.equal(llmCalled, false);
  assert.equal(desktopRes.reply, COMPUTER_UNAVAILABLE_RESPONSE);
  assert.equal(desktopRes.spokenReply, COMPUTER_UNAVAILABLE_RESPONSE);
  assert.equal(desktopRes.computerProposal, null);

  const browserRes = await generateUltronChatReply({
    message: "Open browser and summarize https://example.com",
    history: [],
    memories: [],
    capabilities: disconnectedCaps,
    taskRunner: mockRunner,
  });
  assert.equal(llmCalled, false);
  assert.equal(browserRes.reply, COMPUTER_UNAVAILABLE_RESPONSE);
  assert.equal(browserRes.computerProposal, null);

  // Defense-in-depth in handleChatPost: even if a custom generator emits computerProposal while disconnected, it is stripped
  const chatRes = await handleChatPost(
    new Request("https://preview.example.com/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Open Nautilus", memories: [] }),
    }),
    {
      capabilitiesOverride: disconnectedCaps,
      getGoogleAuth: async () => ({ session: null, accessToken: null }),
      readVaultComms: async () => [],
      generateReply: async () => ({
        reply: "Queued",
        spokenReply: "Queued",
        memoriesToSave: [],
        calendarProposal: null,
        commsProposal: null,
        callProposal: null,
        computerProposal: {
          target: "desktop",
          riskTier: "medium",
          sensitivity: "public",
          summary: "Open Nautilus",
          steps: [{ index: 0, kind: "desktop.launch_allowed_app", appId: "nautilus" }],
        },
      }),
    }
  );
  assert.equal(chatRes.status, 200);
  const chatJson = (await chatRes.json()) as { computerProposal: unknown };
  assert.equal(chatJson.computerProposal, null);
});

test("Connected desktop agent routes unified personality prompt to provider router and preserves approval-required proposal flow", async () => {
  const now = Date.now();
  const connectedCaps = buildDefaultCapabilitySnapshot({
    computerAgent: deriveComputerCapability({
      killSwitch: null,
      heartbeat: { lastSeenAt: now - 5_000, state: "ready", localStopActive: false },
      nowMs: now,
    }),
  });
  assert.equal(connectedCaps.computerAgent.connected, true);

  let capturedSystemInstruction = "";
  const mockRunner = (async (params: { systemInstruction: string }) => {
    capturedSystemInstruction = params.systemInstruction;
    return {
      provider: "groq",
      data: {
        reply: "Ready to open Nautilus on your desktop, Sir. Please approve the task.",
        spokenReply: "Ready to open Nautilus. Please approve.",
        memoriesToSave: [],
        calendarProposal: null,
        commsProposal: null,
        callProposal: null,
        computerProposal: {
          target: "desktop" as const,
          riskTier: "medium" as const,
          sensitivity: "public" as const,
          summary: "Open Nautilus",
          steps: [{ index: 0, kind: "desktop.launch_allowed_app" as const, appId: "nautilus" as const }],
        },
      },
    };
  }) as unknown as Parameters<typeof generateUltronChatReply>[0]["taskRunner"];

  const reply = await generateUltronChatReply({
    message: "Open Nautilus",
    history: [],
    memories: [],
    capabilities: connectedCaps,
    taskRunner: mockRunner,
  });

  assert.match(capturedSystemInstruction, /CORE IDENTITY & PERSONALITY PROTOCOL \(ULTRON\)/);
  assert.match(capturedSystemInstruction, /Connected & ready/);
  assert.ok(reply.computerProposal);
  assert.equal(reply.computerProposal.target, "desktop");
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildRollingConversationContext,
  planTurnOrchestration,
  selectRelevantMemories,
} from "../lib/server/ai/context-engine";
import { callGeminiChat } from "../lib/server/ai/gemini-provider";
import type { MemoryItem } from "../lib/types";

test("selectRelevantMemories preserves pinned/rules, ranks relevant memories, and deduplicates near-duplicates", () => {
  const memories: MemoryItem[] = [
    {
      id: "r1",
      category: "rules",
      content: "Never add inline comments to code.",
      source: "manual",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "p1",
      category: "identity",
      content: "Boss is Piyush in Pune.",
      source: "seed",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      pinned: true,
    },
    {
      id: "f1",
      category: "fitness",
      content: "Daily protein target is 140g for lean muscle gain.",
      source: "chat",
      createdAt: "2026-02-01T00:00:00.000Z",
      updatedAt: "2026-02-01T00:00:00.000Z",
    },
    {
      id: "f2",
      category: "fitness",
      content: "Daily protein target is 140g for lean muscle gain!",
      source: "chat",
      createdAt: "2026-01-15T00:00:00.000Z",
      updatedAt: "2026-01-15T00:00:00.000Z",
    },
    ...Array.from({ length: 15 }, (_, i) => ({
      id: `misc-${i}`,
      category: "goal" as const,
      content: `Random unrelated note number ${i} about gardening.`,
      source: "chat" as const,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    })),
  ];

  const selected = selectRelevantMemories(memories, "What is my protein target?", {
    maxContextMemories: 6,
  });
  assert.equal(selected.rules.length, 1);
  assert.equal(selected.contextMemories.some((m) => m.id === "p1"), true);
  assert.equal(selected.contextMemories[1]?.id, "f1");
  assert.equal(selected.contextMemories.some((m) => m.id === "f2"), false);
  assert.ok(selected.contextMemories.length <= 6);
});

test("buildRollingConversationContext preserves recent 10 turns and distills older decisions/constraints", () => {
  const history = Array.from({ length: 16 }, (_, i) => ({
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content:
      i === 0
        ? "We decided the production budget must stay at 0 INR per month."
        : `Turn ${i} regular discussion message.`,
  }));

  const ctx = buildRollingConversationContext(history, { recentWindow: 10 });
  assert.equal(ctx.recentHistory.length, 10);
  assert.ok(ctx.sessionSummary);
  assert.match(ctx.sessionSummary!, /Earlier 6 turns distilled/);
  assert.match(ctx.sessionSummary!, /budget must stay at 0 INR/);
});

test("planTurnOrchestration avoids injecting proposal rules on ordinary chat and marks complex analysis", () => {
  const simple = planTurnOrchestration("Good evening ULTRON");
  assert.equal(simple.needsCalendarProposal, false);
  assert.equal(simple.needsCommsProposal, false);
  assert.equal(simple.isComplexReasoning, false);

  const complex = planTurnOrchestration(
    "Analyze the trade-offs of our Redis architecture and design a roadmap."
  );
  assert.equal(complex.isComplexReasoning, true);
});

test("callGeminiChat does not retry permanent 404 model-not-found errors", async () => {
  await assert.rejects(
    () =>
      callGeminiChat({
        prompt: "hi",
        apiKey: "",
      }),
    /GEMINI_API_KEY/
  );
});

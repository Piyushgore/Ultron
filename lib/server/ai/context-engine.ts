import type { AiConversationMessage } from "@/lib/server/ai/types";
import type { MemoryCategory, MemoryItem } from "@/lib/types";

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "from",
  "your",
  "about",
  "what",
  "when",
  "where",
  "which",
  "will",
  "have",
  "has",
  "had",
  "are",
  "was",
  "were",
  "been",
  "being",
  "into",
  "just",
  "like",
  "please",
  "ultron",
  "sir",
  "can",
  "could",
  "would",
  "should",
  "how",
  "why",
  "who",
]);

function tokenize(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOPWORDS.has(w));
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

const CATEGORY_HINT_KEYWORDS: Partial<Record<MemoryCategory, RegExp>> = {
  academic: /\b(exam|study|syllabus|college|bsc|sybsc|cs|subject|notes|assignment|lecture)\b/i,
  empowerlife4u: /\b(empowerlife4u|fitness|client|coach|workout|diet|protein|gym|youtube|brand)\b/i,
  fitness: /\b(workout|diet|calories|weight|gym|cardio|protein|sleep|steps|run)\b/i,
  watchlist: /\b(stock|nifty|reliance|tcs|tatamotors|hdfcbank|market|share|invest)\b/i,
  goal: /\b(goal|plan|target|milestone|deadline|roadmap|habit)\b/i,
  person: /\b(call|mom|dad|friend|bro|sir|contact|phone|email|message)\b/i,
};

/**
 * Selects pinned, rule, identity, and query-relevant memories while
 * deduplicating semantically near-identical items.
 */
export function selectRelevantMemories(
  memories: MemoryItem[],
  query: string,
  options?: { maxContextMemories?: number }
): {
  rules: MemoryItem[];
  contextMemories: MemoryItem[];
  totalAvailable: number;
} {
  const maxContext = Math.max(4, options?.maxContextMemories ?? 12);
  const rules: MemoryItem[] = [];
  const candidates: MemoryItem[] = [];

  for (const mem of memories) {
    if (!mem?.content?.trim()) continue;
    if (mem.category === "rules") {
      rules.push(mem);
    } else {
      candidates.push(mem);
    }
  }

  // Sort newest first so semantic deduplication keeps the latest memory
  const sortedByRecency = [...candidates].sort((a, b) => {
    const ta = Date.parse(a.updatedAt || a.createdAt || "") || 0;
    const tb = Date.parse(b.updatedAt || b.createdAt || "") || 0;
    return tb - ta;
  });

  const deduplicated: Array<{ item: MemoryItem; tokens: Set<string> }> = [];
  for (const item of sortedByRecency) {
    const tokens = tokenize(item.content);
    const isNearDup = deduplicated.some(
      (existing) =>
        existing.item.category === item.category &&
        jaccardSimilarity(existing.tokens, tokens) >= 0.78 &&
        !item.pinned
    );
    if (!isNearDup) {
      deduplicated.push({ item, tokens });
    }
  }

  const queryTokens = tokenize(query);
  const scored = deduplicated.map(({ item, tokens }) => {
    let score = 0;
    if (item.pinned) score += 100;
    if (item.category === "identity") score += 60;

    let overlap = 0;
    for (const qt of queryTokens) {
      if (tokens.has(qt)) overlap += 1;
    }
    score += overlap * 25;

    const hintRe = CATEGORY_HINT_KEYWORDS[item.category];
    if (hintRe && hintRe.test(query)) {
      score += 20;
    }

    const ageDays = Math.max(
      0,
      (Date.now() - (Date.parse(item.updatedAt || item.createdAt || "") || 0)) /
        (1000 * 60 * 60 * 24)
    );
    score += Math.max(0, 10 - Math.min(10, ageDays * 0.2));

    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);

  // Always retain all pinned memories plus top relevant non-pinned up to maxContext
  const pinned = scored.filter((s) => s.item.pinned).map((s) => s.item);
  const nonPinned = scored
    .filter((s) => !s.item.pinned)
    .slice(0, Math.max(2, maxContext - pinned.length))
    .map((s) => s.item);

  return {
    rules,
    contextMemories: [...pinned, ...nonPinned],
    totalAvailable: memories.length,
  };
}

const SUMMARY_PREFIX = "[CONVERSATION_SESSION_SUMMARY]";

/**
 * Keeps the most recent turns verbatim and deterministically distills older turns
 * into a bounded rolling summary retaining decisions, commitments, constraints, and open tasks.
 */
export function buildRollingConversationContext(
  history: AiConversationMessage[],
  options?: { recentWindow?: number; maxSummaryChars?: number }
): {
  sessionSummary: string | null;
  recentHistory: AiConversationMessage[];
} {
  const recentWindow = Math.max(4, options?.recentWindow ?? 10);
  const maxSummaryChars = Math.max(300, options?.maxSummaryChars ?? 1200);

  const clean = (history || []).filter(
    (m) =>
      m &&
      typeof m.content === "string" &&
      m.content.trim().length > 0 &&
      !m.content.startsWith(SUMMARY_PREFIX)
  );

  if (clean.length <= recentWindow) {
    return {
      sessionSummary: null,
      recentHistory: clean,
    };
  }

  const older = clean.slice(0, clean.length - recentWindow);
  const recentHistory = clean.slice(-recentWindow);

  const highlights: string[] = [];
  const seen = new Set<string>();
  const keySignalRe =
    /\b(decided|decision|agreed|will|must|need to|constraint|budget|deadline|scheduled|approved|rejected|goal|target|error|bug|fix|todo|pending|remember|prefer|always|never)\b/i;

  // Iterate newest-older first so recent constraints/decisions win budget
  for (let i = older.length - 1; i >= 0; i--) {
    const turn = older[i];
    const singleLine = turn.content.replace(/\s+/g, " ").trim();
    const roleLabel = turn.role === "user" ? "User" : "ULTRON";
    const isSignal = keySignalRe.test(singleLine) || /\d/.test(singleLine);
    const snippet = singleLine.slice(0, isSignal ? 160 : 95);
    const line = `- ${roleLabel}: ${snippet}${singleLine.length > snippet.length ? "..." : ""}`;
    const norm = line.toLowerCase();
    if (!seen.has(norm)) {
      seen.add(norm);
      highlights.push(line);
    }
    if (highlights.join("\n").length >= maxSummaryChars - 80) {
      break;
    }
  }

  highlights.reverse();
  const summaryBody = highlights.join("\n").slice(0, maxSummaryChars).trim();
  return {
    sessionSummary: summaryBody
      ? `${SUMMARY_PREFIX} Earlier ${older.length} turns distilled:\n${summaryBody}`
      : null,
    recentHistory,
  };
}

export interface TurnOrchestrationPlan {
  needsCalendarProposal: boolean;
  needsCommsProposal: boolean;
  needsCallProposal: boolean;
  needsComputerProposal: boolean;
  isComplexReasoning: boolean;
}

export function planTurnOrchestration(
  message: string,
  options?: {
    hasDocumentContext?: boolean;
    hasWebContext?: boolean;
    computerConnected?: boolean;
  }
): TurnOrchestrationPlan {
  const m = message.trim();
  const needsCalendarProposal =
    /\b(schedule|calendar|meeting|event|remind|reminder|appointment|reschedule|book a slot|set a meeting)\b/i.test(
      m
    );
  const needsCommsProposal =
    /\b(reply|respond|send|draft|email|gmail|whatsapp|telegram|sms|dm|message)\b/i.test(
      m
    );
  const needsCallProposal =
    /\b(call|ring|phone)\b/i.test(m) &&
    !/\b(call me|ring me|call my phone|ring my phone|call my android)\b/i.test(m);
  const needsComputerProposal =
    Boolean(options?.computerConnected) &&
    /\b(open|launch|click|type|scroll|navigate|browse|nautilus|code|libreoffice|browser|desktop|screen)\b/i.test(
      m
    );

  const isComplexReasoning =
    Boolean(options?.hasDocumentContext || options?.hasWebContext) ||
    m.length > 220 ||
    /\b(analyze|architecture|audit|compare|debug|design|explain in detail|implement|plan|refactor|roadmap|strategy|trade[- ]?off|verify|why)\b/i.test(
      m
    );

  return {
    needsCalendarProposal,
    needsCommsProposal,
    needsCallProposal,
    needsComputerProposal,
    isComplexReasoning,
  };
}

const ANAPHORA_RE =
  /\b(that project|this project|the project|that email|the email|remember the email|that message|that task|that file|that video|continue what we discussed|what we talked about|what did i just tell you|just told you|just said|continue that|second option|first option|third option|last option|approach we decided|a few messages ago|we agreed|previous|yesterday|earlier|it|them|those)\b/i;

/**
 * Expands the retrieval query with key entities from recent turns when the user
 * uses anaphoric references ("that project", "continue what we discussed", etc.).
 */
export function resolveContextWithReferences(
  memories: MemoryItem[],
  history: AiConversationMessage[],
  message: string,
  options?: { maxContextMemories?: number }
): {
  expandedQuery: string;
  usedReferenceResolution: boolean;
  rules: MemoryItem[];
  contextMemories: MemoryItem[];
  totalAvailable: number;
} {
  const needsRef = ANAPHORA_RE.test(message);
  let expandedQuery = message;
  if (needsRef && history.length > 0) {
    const recentSnippets = history
      .slice(-4)
      .map((h) => h.content.slice(0, 200))
      .join(" ");
    expandedQuery = `${message} ${recentSnippets}`;
  }
  const selected = selectRelevantMemories(memories, expandedQuery, options);
  return {
    expandedQuery,
    usedReferenceResolution: needsRef && history.length > 0,
    ...selected,
  };
}

/**
 * Merges incoming memories into existing ones, updating outdated conflicting facts
 * in the same category when subject token overlap is high instead of duplicating.
 */
export function mergeOrUpdateMemories(
  existing: MemoryItem[],
  incoming: Array<{ category: MemoryCategory; content: string }>,
  nowIso = new Date().toISOString()
): { merged: MemoryItem[]; addedOrUpdated: MemoryItem[] } {
  const next = [...existing];
  const addedOrUpdated: MemoryItem[] = [];

  for (const item of incoming) {
    const cleanContent = item.content.trim();
    if (!cleanContent) continue;
    const norm = cleanContent.toLowerCase();
    if (next.some((m) => m.content.toLowerCase().trim() === norm)) {
      continue;
    }

    const incTokens = tokenize(cleanContent);
    const conflictIdx = next.findIndex((m) => {
      if (m.category !== item.category || m.pinned) return false;
      const existingTokens = tokenize(m.content);
      let shared = 0;
      for (const t of incTokens) {
        if (existingTokens.has(t)) shared += 1;
      }
      const sim = jaccardSimilarity(existingTokens, incTokens);
      return sim >= 0.6 || (shared >= 3 && sim >= 0.4);
    });

    if (conflictIdx >= 0) {
      const updated: MemoryItem = {
        ...next[conflictIdx],
        content: cleanContent,
        updatedAt: nowIso,
      };
      next[conflictIdx] = updated;
      addedOrUpdated.push(updated);
    } else {
      const created: MemoryItem = {
        id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        category: item.category,
        content: cleanContent,
        source: "chat",
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      next.push(created);
      addedOrUpdated.push(created);
    }
  }

  return { merged: next, addedOrUpdated };
}

export interface ContextMetrics {
  estimatedSystemTokens: number;
  estimatedHistoryTokens: number;
  estimatedPromptTokens: number;
  totalEstimatedTokens: number;
  selectedMemoriesCount: number;
  totalMemoriesAvailable: number;
  recentHistoryTurns: number;
  hasSessionSummary: boolean;
}

export function estimateContextMetrics(params: {
  systemInstruction: string;
  history: AiConversationMessage[];
  prompt: string;
  selectedMemoriesCount: number;
  totalMemoriesAvailable: number;
  hasSessionSummary: boolean;
}): ContextMetrics {
  const est = (s: string) => Math.ceil((s || "").length / 4);
  const sysTok = est(params.systemInstruction);
  const histTok = params.history.reduce((sum, m) => sum + est(m.content), 0);
  const promptTok = est(params.prompt);
  return {
    estimatedSystemTokens: sysTok,
    estimatedHistoryTokens: histTok,
    estimatedPromptTokens: promptTok,
    totalEstimatedTokens: sysTok + histTok + promptTok,
    selectedMemoriesCount: params.selectedMemoriesCount,
    totalMemoriesAvailable: params.totalMemoriesAvailable,
    recentHistoryTurns: params.history.length,
    hasSessionSummary: params.hasSessionSummary,
  };
}

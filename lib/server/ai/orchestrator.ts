import {
  buildRollingConversationContext,
  estimateContextMetrics,
  planTurnOrchestration,
  resolveContextWithReferences,
  type ContextMetrics,
} from "@/lib/server/ai/context-engine";
import { callGeminiToolTurn } from "@/lib/server/ai/gemini-provider";
import { callGroqToolTurn } from "@/lib/server/ai/groq-provider";
import {
  COMPUTER_UNAVAILABLE_RESPONSE,
  classifyConversationIntent,
  mentionsComputerControl,
  type UltronCapabilitySnapshot,
} from "@/lib/server/ai/identity-protocol";
import {
  resolveProviderOrder,
  type ProviderAvailability,
} from "@/lib/server/ai/router";
import {
  getActiveToolDefinitions,
  type ToolExecutionContext,
  type ToolExecutionResult,
  type ToolRiskTier,
  type UltronToolDefinition,
} from "@/lib/server/ai/tool-registry";
import type { AiConversationMessage, AiProviderName } from "@/lib/server/ai/types";
import { buildUltronSystemInstruction } from "@/lib/server/gemini";
import type { CloudWebContext } from "@/lib/server/web-browser";
import type {
  CalendarEventItem,
  CalendarProposal,
  CallProposal,
  CommsItem,
  CommsReplyProposal,
  MemoryCategory,
  MemoryItem,
} from "@/lib/types";

export interface ToolTraceEntry {
  step: number;
  toolName: string;
  riskTier: ToolRiskTier;
  status: ToolExecutionResult["status"];
  durationMs: number;
  verifiedSummary: string;
  error?: string;
}

export interface OrchestratorToolRunner {
  groqToolTurn?: typeof callGroqToolTurn;
  geminiToolTurn?: typeof callGeminiToolTurn;
}

export interface OrchestratorResult {
  reply: string;
  spokenReply: string;
  memoriesToSave: Array<{ category: MemoryCategory; content: string }>;
  calendarProposal: Omit<CalendarProposal, "status"> | null;
  commsProposal: Omit<CommsReplyProposal, "status"> | null;
  callProposal: Omit<CallProposal, "status"> | null;
  computerProposal: null;
  providerUsed: AiProviderName | "local_guard";
  modelUsed: string;
  stepsExecuted: number;
  toolTraces: ToolTraceEntry[];
  contextMetrics: ContextMetrics;
  usedReferenceResolution: boolean;
}

function stableArgsKey(toolName: string, args: Record<string, unknown>): string {
  const sortedKeys = Object.keys(args).sort();
  const normalized: Record<string, unknown> = {};
  for (const k of sortedKeys) normalized[k] = args[k];
  return `${toolName}:${JSON.stringify(normalized)}`;
}

async function runWithTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`${label} timed out after ${ms}ms`)),
          ms
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function executeValidatedToolCall(params: {
  step: number;
  name: string;
  rawArgs: Record<string, unknown>;
  registryMap: Map<string, UltronToolDefinition>;
  ctx: ToolExecutionContext;
  calledSignatures: Set<string>;
}): Promise<{ result: ToolExecutionResult; trace: ToolTraceEntry }> {
  const startedAt = Date.now();
  const tool = params.registryMap.get(params.name);
  if (!tool) {
    const res: ToolExecutionResult = {
      ok: false,
      status: "failed",
      verifiedSummary: `Unknown or unauthorized tool "${params.name}".`,
      error: `Tool "${params.name}" is not available.`,
    };
    return {
      result: res,
      trace: {
        step: params.step,
        toolName: params.name,
        riskTier: "read_only",
        status: "failed",
        durationMs: Date.now() - startedAt,
        verifiedSummary: res.verifiedSummary,
        error: res.error,
      },
    };
  }

  const validation = tool.validateArgs(params.rawArgs);
  if (!validation.ok) {
    const res: ToolExecutionResult = {
      ok: false,
      status: "invalid_args",
      verifiedSummary: `Invalid arguments for ${tool.name}: ${validation.error}`,
      error: validation.error,
    };
    return {
      result: res,
      trace: {
        step: params.step,
        toolName: tool.name,
        riskTier: tool.riskTier,
        status: "invalid_args",
        durationMs: Date.now() - startedAt,
        verifiedSummary: res.verifiedSummary,
        error: res.error,
      },
    };
  }

  const sig = stableArgsKey(tool.name, validation.args);
  if (params.calledSignatures.has(sig)) {
    const res: ToolExecutionResult = {
      ok: false,
      status: "failed",
      verifiedSummary: `Skipped duplicate ${tool.name} call with identical arguments.`,
      error: "Duplicate action prevented.",
    };
    return {
      result: res,
      trace: {
        step: params.step,
        toolName: tool.name,
        riskTier: tool.riskTier,
        status: "failed",
        durationMs: Date.now() - startedAt,
        verifiedSummary: res.verifiedSummary,
        error: res.error,
      },
    };
  }
  params.calledSignatures.add(sig);

  try {
    const result = await runWithTimeout(
      tool.execute(validation.args, params.ctx),
      tool.timeoutMs,
      tool.name
    );
    return {
      result,
      trace: {
        step: params.step,
        toolName: tool.name,
        riskTier: tool.riskTier,
        status: result.status,
        durationMs: Date.now() - startedAt,
        verifiedSummary: result.verifiedSummary,
        ...(result.error ? { error: result.error } : {}),
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : `${tool.name} failed.`;
    const result: ToolExecutionResult = {
      ok: false,
      status: "failed",
      verifiedSummary: `${tool.name} failed: ${msg}`,
      error: msg,
    };
    return {
      result,
      trace: {
        step: params.step,
        toolName: tool.name,
        riskTier: tool.riskTier,
        status: "failed",
        durationMs: Date.now() - startedAt,
        verifiedSummary: result.verifiedSummary,
        error: msg,
      },
    };
  }
}

function buildSpokenReply(reply: string): string {
  const clean = reply
    .replace(/```[\s\S]*?```/g, "Code snippet provided on screen.")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= 320) return clean;
  const sentences = clean.match(/[^.!?]+[.!?]+/g);
  if (sentences && sentences.length > 0) {
    let out = "";
    for (const s of sentences) {
      if ((out + " " + s).trim().length > 320) break;
      out = (out + " " + s).trim();
    }
    if (out) return out;
  }
  return clean.slice(0, 317) + "...";
}

export async function runUltronOrchestrator(params: {
  message: string;
  history: AiConversationMessage[];
  memories: MemoryItem[];
  capabilities: UltronCapabilitySnapshot;
  googleAccessToken: string | null;
  hasCalendarWrite: boolean;
  hasGmailAccess: boolean;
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
  maxSteps?: number;
  maxTotalMs?: number;
  signal?: AbortSignal;
  availability?: ProviderAvailability;
  runners?: OrchestratorToolRunner;
  toolDeps?: ToolExecutionContext["deps"];
}): Promise<OrchestratorResult> {
  const startedAt = Date.now();
  const maxSteps = Math.min(6, Math.max(1, params.maxSteps ?? 4));
  const maxTotalMs = Math.min(40_000, Math.max(3000, params.maxTotalMs ?? 24_000));
  const intent = classifyConversationIntent(params.message);

  const refContext = resolveContextWithReferences(
    params.memories,
    params.history,
    params.message,
    { maxContextMemories: 12 }
  );
  const { sessionSummary, recentHistory } = buildRollingConversationContext(
    params.history,
    { recentWindow: 10, maxSummaryChars: 1200 }
  );

  const computerDisconnected = !params.capabilities.computerAgent.connected;
  const plan = planTurnOrchestration(params.message, {
    hasDocumentContext: Boolean(params.documentContext),
    hasWebContext: Boolean(params.webContext),
    computerConnected: !computerDisconnected,
  });

  const baseSystem = buildUltronSystemInstruction(
    [...refContext.rules, ...refContext.contextMemories],
    {
      capabilities: params.capabilities,
      intent,
      query: refContext.expandedQuery,
    }
  );

  const orchestrationRules = [
    "AUTONOMOUS ORCHESTRATION RULES:",
    "- Respond directly in natural, composed ULTRON prose (do NOT output raw JSON).",
    "- Use tools ONLY when the request genuinely requires live data, memory lookup, or preparing an action. Simple factual or conversational questions need zero tool calls.",
    "- If an essential detail is missing or ambiguous (e.g., unclear email recipient or meeting time), ask ONE concise clarification instead of guessing.",
    "- Never claim an action succeeded unless a tool verified it. For consequential actions (sending emails, creating calendar events, placing calls), use the propose_* tool and clearly ask Sir for approval.",
    "- Do not repeat greetings or robotic acknowledgements across turns.",
  ].join("\n");

  const contextAdditions = [
    sessionSummary ? `\n\n${sessionSummary}` : "",
    params.calendarEvents?.length
      ? `\n\nPRELOADED CALENDAR EVENTS:\n${params.calendarEvents
          .map((e) => `- ${e.summary} (${e.start} to ${e.end})`)
          .join("\n")}`
      : "",
    params.recentComms?.length
      ? `\n\nPRELOADED RECENT COMMS:\n${params.recentComms
          .slice(0, 6)
          .map((c) => `- [id:${c.id}] [${c.channel}] From: ${c.from}${c.subject ? ` | Subject: ${c.subject}` : ""}${c.threadId ? ` | Thread: ${c.threadId}` : ""} | ${c.body.slice(0, 140)}`)
          .join("\n")}`
      : "",
    params.studioContext ? `\n\nYOUTUBE STUDIO STATE:\n${params.studioContext}` : "",
    params.documentContext
      ? `\n\nSCANNED DOCUMENT (${params.documentContext.filename}):\n${params.documentContext.content}`
      : "",
    params.webContext
      ? `\n\nPUBLIC WEB RESULT (${params.webContext.queryOrUrl}):\n${params.webContext.page?.text || params.webContext.searchSummary || params.webContext.note || ""}`
      : "",
  ]
    .filter(Boolean)
    .join("");

  const systemInstruction = `${baseSystem}\n\n${orchestrationRules}`;
  const fullUserPrompt = `${params.message}${contextAdditions}`;

  const contextMetrics = estimateContextMetrics({
    systemInstruction,
    history: recentHistory,
    prompt: fullUserPrompt,
    selectedMemoriesCount:
      refContext.rules.length + refContext.contextMemories.length,
    totalMemoriesAvailable: refContext.totalAvailable,
    hasSessionSummary: Boolean(sessionSummary),
  });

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
      providerUsed: "local_guard",
      modelUsed: "capability_guard",
      stepsExecuted: 0,
      toolTraces: [],
      contextMetrics,
      usedReferenceResolution: refContext.usedReferenceResolution,
    };
  }

  const toolCtx: ToolExecutionContext = {
    memories: params.memories,
    capabilities: params.capabilities,
    googleAccessToken: params.googleAccessToken,
    hasCalendarWrite: params.hasCalendarWrite,
    hasGmailAccess: params.hasGmailAccess,
    memoriesToSave: [],
    calendarProposal: null,
    commsProposal: null,
    callProposal: null,
    deps: params.toolDeps,
  };

  const activeTools = getActiveToolDefinitions(toolCtx);
  const registryMap = new Map(activeTools.map((t) => [t.name, t]));
  const toolSpecs = activeTools.map((t) => ({
    name: t.name,
    description: `[${t.riskTier}] ${t.description}`,
    parameters: t.parameters as unknown as Record<string, unknown>,
  }));

  const order = resolveProviderOrder("chat", params.availability);
  const groqRunner = params.runners?.groqToolTurn || callGroqToolTurn;
  const geminiRunner = params.runners?.geminiToolTurn || callGeminiToolTurn;
  const preferFast = !plan.isComplexReasoning;

  const calledSignatures = new Set<string>();
  const toolTraces: ToolTraceEntry[] = [];
  let lastError: unknown = null;

  for (const provider of order) {
    let stepsExecuted = 0;
    let modelUsed = "";
    const groqMessages: Array<Record<string, unknown>> = [
      { role: "system", content: systemInstruction },
      ...recentHistory.map((m) => ({ role: m.role, content: m.content })),
      { role: "user", content: fullUserPrompt },
    ];
    const geminiContents: Array<Record<string, unknown>> = [
      ...recentHistory
        .filter((m, idx) => !(idx === 0 && m.role === "assistant"))
        .map((m) => ({
          role: m.role === "assistant" ? "model" : "user",
          parts: [{ text: m.content }],
        })),
      { role: "user", parts: [{ text: fullUserPrompt }] },
    ];

    try {
      let finalReply = "";
      for (let step = 1; step <= maxSteps; step++) {
        if (params.signal?.aborted) {
          throw new Error("Orchestration cancelled.");
        }
        if (Date.now() - startedAt >= maxTotalMs) {
          break;
        }
        stepsExecuted = step;
        const allowToolsThisStep = step < maxSteps;

        const turn =
          provider === "groq"
            ? await groqRunner({
                messages: groqMessages,
                tools: allowToolsThisStep ? toolSpecs : [],
                preferFast,
              })
            : await geminiRunner({
                contents: geminiContents,
                systemInstruction,
                tools: allowToolsThisStep ? toolSpecs : [],
                preferFast,
              });

        modelUsed = turn.model;

        if (!turn.toolCalls.length || !allowToolsThisStep) {
          finalReply = turn.text;
          break;
        }

        if (provider === "groq" && "rawAssistantMessage" in turn) {
          groqMessages.push(turn.rawAssistantMessage);
        } else if (provider === "gemini" && "modelContent" in turn) {
          geminiContents.push(turn.modelContent);
        }

        // Partition read-only tools (safe in parallel) vs state-changing/approval tools (sequential)
        const readOnlyCalls = turn.toolCalls.filter(
          (tc) => registryMap.get(tc.name)?.riskTier === "read_only"
        );
        const sequentialCalls = turn.toolCalls.filter(
          (tc) => registryMap.get(tc.name)?.riskTier !== "read_only"
        );

        const executedMap = new Map<
          string,
          { result: ToolExecutionResult; trace: ToolTraceEntry }
        >();

        if (readOnlyCalls.length > 0) {
          const parallelResults = await Promise.all(
            readOnlyCalls.map((tc) =>
              executeValidatedToolCall({
                step,
                name: tc.name,
                rawArgs: tc.args,
                registryMap,
                ctx: toolCtx,
                calledSignatures,
              }).then((r) => ({ id: tc.id, ...r }))
            )
          );
          for (const r of parallelResults) {
            executedMap.set(r.id, { result: r.result, trace: r.trace });
          }
        }

        for (const tc of sequentialCalls) {
          const r = await executeValidatedToolCall({
            step,
            name: tc.name,
            rawArgs: tc.args,
            registryMap,
            ctx: toolCtx,
            calledSignatures,
          });
          executedMap.set(tc.id, r);
        }

        const geminiResponseParts: Array<Record<string, unknown>> = [];
        for (const tc of turn.toolCalls) {
          const outcome = executedMap.get(tc.id)!;
          toolTraces.push(outcome.trace);

          if (provider === "groq") {
            groqMessages.push({
              role: "tool",
              tool_call_id: tc.id,
              content: JSON.stringify(outcome.result),
            });
          } else {
            geminiResponseParts.push({
              functionResponse: {
                name: tc.name,
                response: outcome.result,
              },
            });
          }
        }

        if (provider === "gemini" && geminiResponseParts.length > 0) {
          geminiContents.push({
            role: "user",
            parts: geminiResponseParts,
          });
        }
      }

      if (!finalReply) {
        const failedTraces = toolTraces.filter((t) => t.status === "failed");
        finalReply =
          failedTraces.length > 0
            ? `I encountered an issue while checking that, Sir: ${failedTraces
                .map((f) => f.error || f.verifiedSummary)
                .join("; ")}.`
            : "I have completed the requested checks, Sir. How would you like to proceed?";
      }

      // Honesty guard: if a tool failed and the reply didn't surface any caveat, append verified error
      const failed = toolTraces.filter((t) => t.status === "failed");
      if (
        failed.length > 0 &&
        !/fail|error|unable|could not|unavailable|issue|offline/i.test(finalReply)
      ) {
        finalReply = `${finalReply}\n\nNote: ${failed
          .map((f) => `${f.toolName} failed (${f.error || "unavailable"})`)
          .join("; ")}.`;
      }

      return {
        reply: finalReply,
        spokenReply: buildSpokenReply(finalReply),
        memoriesToSave: toolCtx.memoriesToSave,
        calendarProposal: toolCtx.calendarProposal,
        commsProposal: toolCtx.commsProposal,
        callProposal: toolCtx.callProposal,
        computerProposal: null,
        providerUsed: provider,
        modelUsed,
        stepsExecuted,
        toolTraces,
        contextMetrics,
        usedReferenceResolution: refContext.usedReferenceResolution,
      };
    } catch (err) {
      lastError = err;
      // Only fall back to next provider if no side-effecting/consequential proposal was already mutated,
      // or reset ctx state cleanly before trying the backup provider.
      toolCtx.memoriesToSave = [];
      toolCtx.calendarProposal = null;
      toolCtx.commsProposal = null;
      toolCtx.callProposal = null;
      toolTraces.length = 0;
      calledSignatures.clear();
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("All AI providers failed during orchestration.");
}

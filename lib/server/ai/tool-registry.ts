import type { UltronCapabilitySnapshot } from "@/lib/server/ai/identity-protocol";
import { selectRelevantMemories } from "@/lib/server/ai/context-engine";
import { sanitizeEmailDraftBody } from "@/lib/server/ai/validation";
import { readCommsVault } from "@/lib/server/comms-vault";
import {
  fetchRecentGmailMessages,
  fetchTodayCalendarEvents,
  normalizeGmailToHeader,
} from "@/lib/server/google-apis";
import { browsePublicWebForChat } from "@/lib/server/web-browser";
import { enqueueOutboundCall, getVoipHostHealth } from "@/lib/server/voip/outbound-queue";
import { buildStudioContextSummary } from "@/lib/server/youtube-studio/chat-context";
import type {
  CalendarProposal,
  CallProposal,
  CommsChannel,
  CommsReplyProposal,
  MemoryCategory,
  MemoryItem,
} from "@/lib/types";

export type ToolRiskTier = "read_only" | "reversible" | "consequential";

export interface ToolJsonSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

export interface ToolExecutionContext {
  memories: MemoryItem[];
  capabilities: UltronCapabilitySnapshot;
  googleAccessToken: string | null;
  hasCalendarWrite: boolean;
  hasGmailAccess: boolean;
  // Outputs accumulated safely during orchestration
  memoriesToSave: Array<{ category: MemoryCategory; content: string }>;
  calendarProposal: Omit<CalendarProposal, "status"> | null;
  commsProposal: Omit<CommsReplyProposal, "status"> | null;
  callProposal: Omit<CallProposal, "status"> | null;
  voipSelfCallQueued?: unknown;
  // Optional dependency overrides for deterministic evaluation & testing
  deps?: {
    fetchCalendar?: typeof fetchTodayCalendarEvents;
    fetchGmail?: typeof fetchRecentGmailMessages;
    readVaultComms?: typeof readCommsVault;
    browseWeb?: typeof browsePublicWebForChat;
    getStudioContext?: typeof buildStudioContextSummary;
    getVoipHealth?: typeof getVoipHostHealth;
    enqueueVoipSelfCall?: typeof enqueueOutboundCall;
  };
}

export interface ToolExecutionResult {
  ok: boolean;
  status: "ok" | "failed" | "blocked_needs_approval" | "unauthorized" | "invalid_args";
  verifiedSummary: string;
  data?: unknown;
  error?: string;
}

export interface UltronToolDefinition {
  name: string;
  description: string;
  riskTier: ToolRiskTier;
  timeoutMs: number;
  parameters: ToolJsonSchema;
  validateArgs: (raw: unknown) => { ok: true; args: Record<string, unknown> } | { ok: false; error: string };
  execute: (args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<ToolExecutionResult>;
}

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  "identity",
  "academic",
  "fitness",
  "empowerlife4u",
  "watchlist",
  "goal",
  "person",
  "rules",
]);

const VALID_COMMS_CHANNELS = new Set<Exclude<CommsChannel, "voice_call">>([
  "gmail",
  "whatsapp",
  "telegram",
  "sms",
  "facebook",
  "instagram",
]);

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

export const ULTRON_TOOL_REGISTRY: Record<string, UltronToolDefinition> = {
  memory_search: {
    name: "memory_search",
    description:
      "Search the user's saved long-term memories (preferences, projects, goals, people, academics) when answering questions or resolving references like 'that project'.",
    riskTier: "read_only",
    timeoutMs: 1000,
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or topic to search for." },
      },
      required: ["query"],
    },
    validateArgs(raw) {
      const obj = asRecord(raw);
      const query = typeof obj.query === "string" ? obj.query.trim() : "";
      if (!query) return { ok: false, error: "query string is required." };
      return { ok: true, args: { query } };
    },
    async execute(args, ctx) {
      const query = String(args.query);
      const { rules, contextMemories } = selectRelevantMemories(ctx.memories, query, {
        maxContextMemories: 10,
      });
      return {
        ok: true,
        status: "ok",
        verifiedSummary: `Retrieved ${contextMemories.length} relevant memories and ${rules.length} rules.`,
        data: {
          rules: rules.map((r) => r.content),
          memories: contextMemories.map((m) => ({
            category: m.category,
            content: m.content,
            pinned: Boolean(m.pinned),
          })),
        },
      };
    },
  },

  memory_save: {
    name: "memory_save",
    description:
      "Save or update a durable personal fact, user rule, project decision, or goal into encrypted long-term memory.",
    riskTier: "reversible",
    timeoutMs: 1000,
    parameters: {
      type: "object",
      properties: {
        category: {
          type: "string",
          enum: Array.from(VALID_MEMORY_CATEGORIES),
        },
        content: { type: "string", description: "Concise fact or preference to remember." },
      },
      required: ["category", "content"],
    },
    validateArgs(raw) {
      const obj = asRecord(raw);
      const category = String(obj.category || "").trim() as MemoryCategory;
      const content = typeof obj.content === "string" ? obj.content.trim() : "";
      if (!VALID_MEMORY_CATEGORIES.has(category)) {
        return { ok: false, error: "Invalid memory category." };
      }
      if (content.length < 3 || content.length > 400) {
        return { ok: false, error: "content must be 3-400 characters." };
      }
      return { ok: true, args: { category, content } };
    },
    async execute(args, ctx) {
      const entry = {
        category: args.category as MemoryCategory,
        content: String(args.content),
      };
      ctx.memoriesToSave.push(entry);
      return {
        ok: true,
        status: "ok",
        verifiedSummary: `Queued memory update [${entry.category}]: ${entry.content}`,
        data: entry,
      };
    },
  },

  calendar_list: {
    name: "calendar_list",
    description:
      "Read today's Google Calendar events to check availability, meetings, or schedule conflicts.",
    riskTier: "read_only",
    timeoutMs: 3500,
    parameters: {
      type: "object",
      properties: {},
    },
    validateArgs() {
      return { ok: true, args: {} };
    },
    async execute(_args, ctx) {
      if (!ctx.googleAccessToken) {
        return {
          ok: false,
          status: "unauthorized",
          verifiedSummary: "Google Calendar is not connected.",
          error: "Google account is not connected. Authorize in Google Hub first.",
        };
      }
      try {
        const fn = ctx.deps?.fetchCalendar ?? fetchTodayCalendarEvents;
        const events = await fn(ctx.googleAccessToken);
        return {
          ok: true,
          status: "ok",
          verifiedSummary: `Verified ${events.length} calendar event(s) for today.`,
          data: events,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Calendar fetch failed.";
        return {
          ok: false,
          status: "failed",
          verifiedSummary: `Calendar read failed: ${msg}`,
          error: msg,
        };
      }
    },
  },

  gmail_list: {
    name: "gmail_list",
    description:
      "Read recent primary Gmail inbox messages (returns sender email, subject, snippet, threadId, and Message-ID).",
    riskTier: "read_only",
    timeoutMs: 3500,
    parameters: {
      type: "object",
      properties: {
        maxResults: { type: "number", description: "Max emails to retrieve (1-10)." },
      },
    },
    validateArgs(raw) {
      const obj = asRecord(raw);
      const max =
        typeof obj.maxResults === "number" && Number.isFinite(obj.maxResults)
          ? Math.min(10, Math.max(1, Math.round(obj.maxResults)))
          : 5;
      return { ok: true, args: { maxResults: max } };
    },
    async execute(args, ctx) {
      if (!ctx.googleAccessToken || !ctx.hasGmailAccess) {
        return {
          ok: false,
          status: "unauthorized",
          verifiedSummary: "Gmail read scope is not connected.",
          error: "Gmail is not authorized. Connect Gmail in Google Hub first.",
        };
      }
      try {
        const fn = ctx.deps?.fetchGmail ?? fetchRecentGmailMessages;
        const messages = await fn(ctx.googleAccessToken, Number(args.maxResults));
        return {
          ok: true,
          status: "ok",
          verifiedSummary: `Verified ${messages.length} recent Gmail message(s).`,
          data: messages,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Gmail fetch failed.";
        return {
          ok: false,
          status: "failed",
          verifiedSummary: `Gmail read failed: ${msg}`,
          error: msg,
        };
      }
    },
  },

  comms_history: {
    name: "comms_history",
    description:
      "Read recent inbound/outbound messages logged across WhatsApp, Telegram, SMS, and other connected comms channels.",
    riskTier: "read_only",
    timeoutMs: 2000,
    parameters: {
      type: "object",
      properties: {},
    },
    validateArgs() {
      return { ok: true, args: {} };
    },
    async execute(_args, ctx) {
      try {
        const fn = ctx.deps?.readVaultComms ?? readCommsVault;
        const items = await fn();
        return {
          ok: true,
          status: "ok",
          verifiedSummary: `Retrieved ${items.length} recent comms record(s).`,
          data: items.slice(0, 10),
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Comms vault read failed.";
        return {
          ok: false,
          status: "failed",
          verifiedSummary: `Comms vault read failed: ${msg}`,
          error: msg,
        };
      }
    },
  },

  web_search_or_browse: {
    name: "web_search_or_browse",
    description:
      "Fetch live public web information or summarize a public HTTPS URL when current external facts are required.",
    riskTier: "read_only",
    timeoutMs: 10_000,
    parameters: {
      type: "object",
      properties: {
        queryOrUrl: { type: "string", description: "Search query or public HTTPS URL." },
      },
      required: ["queryOrUrl"],
    },
    validateArgs(raw) {
      const obj = asRecord(raw);
      const queryOrUrl =
        typeof obj.queryOrUrl === "string" ? obj.queryOrUrl.trim() : "";
      if (!queryOrUrl) return { ok: false, error: "queryOrUrl is required." };
      return { ok: true, args: { queryOrUrl } };
    },
    async execute(args, ctx) {
      try {
        const q = String(args.queryOrUrl);
        const fn = ctx.deps?.browseWeb ?? browsePublicWebForChat;
        const urlMatch = q.match(/^https?:\/\/\S+$/i)?.[0];
        const webCtx = await fn({ message: q, url: urlMatch });
        if (!webCtx) {
          return {
            ok: false,
            status: "failed",
            verifiedSummary: "Web lookup returned no accessible content.",
            error: "Could not retrieve public web content.",
          };
        }
        return {
          ok: true,
          status: "ok",
          verifiedSummary: `Retrieved live web context (${webCtx.mode}) for ${webCtx.queryOrUrl}.`,
          data: webCtx,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Web lookup failed.";
        return {
          ok: false,
          status: "failed",
          verifiedSummary: `Web lookup failed: ${msg}`,
          error: msg,
        };
      }
    },
  },

  studio_status: {
    name: "studio_status",
    description:
      "Inspect persisted YouTube Studio ideas, strategy, production jobs, and publishing approval state.",
    riskTier: "read_only",
    timeoutMs: 2500,
    parameters: {
      type: "object",
      properties: {},
    },
    validateArgs() {
      return { ok: true, args: {} };
    },
    async execute(_args, ctx) {
      try {
        const fn = ctx.deps?.getStudioContext ?? buildStudioContextSummary;
        const summary = await fn();
        return {
          ok: true,
          status: "ok",
          verifiedSummary: "Retrieved live YouTube Studio state.",
          data: summary,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Studio status failed.";
        return {
          ok: false,
          status: "failed",
          verifiedSummary: `Studio status check failed: ${msg}`,
          error: msg,
        };
      }
    },
  },

  voip_host_status: {
    name: "voip_host_status",
    description:
      "Check whether the Linux VoIP host is currently online via Redis heartbeat and whether any call is active.",
    riskTier: "read_only",
    timeoutMs: 2500,
    parameters: {
      type: "object",
      properties: {},
    },
    validateArgs() {
      return { ok: true, args: {} };
    },
    async execute(_args, ctx) {
      try {
        const fn = ctx.deps?.getVoipHealth ?? getVoipHostHealth;
        const health = await fn();
        return {
          ok: true,
          status: "ok",
          verifiedSummary: `VoIP host is ${health.online ? "ONLINE" : "OFFLINE"}${health.activeCall ? ` (active call ${health.activeCall.callId})` : ""}.`,
          data: health,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "VoIP health check failed.";
        return {
          ok: false,
          status: "failed",
          verifiedSummary: `VoIP status check failed: ${msg}`,
          error: msg,
        };
      }
    },
  },

  propose_calendar_event: {
    name: "propose_calendar_event",
    description:
      "Prepare a Google Calendar event proposal for explicit user approval. Never creates the event without user approval.",
    riskTier: "consequential",
    timeoutMs: 1000,
    parameters: {
      type: "object",
      properties: {
        summary: { type: "string" },
        startIso: { type: "string", description: "ISO-8601 timestamp with +05:30 offset" },
        endIso: { type: "string", description: "ISO-8601 timestamp with +05:30 offset" },
        description: { type: "string" },
        location: { type: "string" },
      },
      required: ["summary", "startIso", "endIso"],
    },
    validateArgs(raw) {
      const obj = asRecord(raw);
      const summary = typeof obj.summary === "string" ? obj.summary.trim() : "";
      const startIso = typeof obj.startIso === "string" ? obj.startIso.trim() : "";
      const endIso = typeof obj.endIso === "string" ? obj.endIso.trim() : "";
      if (!summary || Number.isNaN(Date.parse(startIso)) || Number.isNaN(Date.parse(endIso))) {
        return { ok: false, error: "Valid summary, startIso, and endIso are required." };
      }
      return {
        ok: true,
        args: {
          summary,
          startIso,
          endIso,
          description: typeof obj.description === "string" ? obj.description.trim() : undefined,
          location: typeof obj.location === "string" ? obj.location.trim() : undefined,
        },
      };
    },
    async execute(args, ctx) {
      ctx.calendarProposal = {
        summary: String(args.summary),
        startIso: String(args.startIso),
        endIso: String(args.endIso),
        ...(args.description ? { description: String(args.description) } : {}),
        ...(args.location ? { location: String(args.location) } : {}),
      };
      return {
        ok: true,
        status: "blocked_needs_approval",
        verifiedSummary: `Prepared calendar proposal "${ctx.calendarProposal.summary}" for user approval (not yet created).`,
        data: ctx.calendarProposal,
      };
    },
  },

  propose_comms_reply: {
    name: "propose_comms_reply",
    description:
      "Prepare an email or message reply draft for explicit user approval. Never sends without user approval. For Gmail, 'to' must be a valid email address.",
    riskTier: "consequential",
    timeoutMs: 1000,
    parameters: {
      type: "object",
      properties: {
        channel: { type: "string", enum: Array.from(VALID_COMMS_CHANNELS) },
        to: { type: "string" },
        body: { type: "string" },
        subject: { type: "string" },
        threadId: { type: "string" },
        inReplyTo: { type: "string" },
        references: { type: "string" },
        commsItemId: { type: "string" },
      },
      required: ["channel", "to", "body"],
    },
    validateArgs(raw) {
      const obj = asRecord(raw);
      const channel = String(obj.channel || "").trim() as Exclude<CommsChannel, "voice_call">;
      const rawTo = typeof obj.to === "string" ? obj.to.trim() : "";
      const rawBody = typeof obj.body === "string" ? obj.body.trim() : "";
      const body = channel === "gmail" ? sanitizeEmailDraftBody(rawBody) : rawBody;
      if (!VALID_COMMS_CHANNELS.has(channel) || !rawTo || !body) {
        return { ok: false, error: "Valid channel, to, and body are required." };
      }
      const to = channel === "gmail" ? normalizeGmailToHeader(rawTo) : rawTo;
      if (!to) {
        return {
          ok: false,
          error:
            "Missing or invalid recipient email address for Gmail. Ask the user or inspect gmail_list first rather than guessing.",
        };
      }
      return {
        ok: true,
        args: {
          channel,
          to,
          body,
          subject: typeof obj.subject === "string" ? obj.subject.trim() : undefined,
          threadId: typeof obj.threadId === "string" ? obj.threadId.trim() : undefined,
          inReplyTo: typeof obj.inReplyTo === "string" ? obj.inReplyTo.trim() : undefined,
          references: typeof obj.references === "string" ? obj.references.trim() : undefined,
          commsItemId: typeof obj.commsItemId === "string" ? obj.commsItemId.trim() : undefined,
        },
      };
    },
    async execute(args, ctx) {
      ctx.commsProposal = {
        channel: args.channel as Exclude<CommsChannel, "voice_call">,
        to: String(args.to),
        body: String(args.body),
        ...(args.subject ? { subject: String(args.subject) } : {}),
        ...(args.threadId ? { threadId: String(args.threadId) } : {}),
        ...(args.inReplyTo ? { inReplyTo: String(args.inReplyTo) } : {}),
        ...(args.references ? { references: String(args.references) } : {}),
        ...(args.commsItemId ? { commsItemId: String(args.commsItemId) } : {}),
      };
      return {
        ok: true,
        status: "blocked_needs_approval",
        verifiedSummary: `Prepared ${ctx.commsProposal.channel} reply to ${ctx.commsProposal.to} for explicit user approval (not yet sent).`,
        data: ctx.commsProposal,
      };
    },
  },

  propose_outbound_call: {
    name: "propose_outbound_call",
    description:
      "Prepare an external phone call proposal to a contact for explicit user approval. Never places a call without user approval.",
    riskTier: "consequential",
    timeoutMs: 1000,
    parameters: {
      type: "object",
      properties: {
        toName: { type: "string" },
        toPhone: { type: "string" },
        objective: { type: "string" },
        language: { type: "string" },
      },
      required: ["toName", "objective"],
    },
    validateArgs(raw) {
      const obj = asRecord(raw);
      const toName = typeof obj.toName === "string" ? obj.toName.trim() : "";
      const objective = typeof obj.objective === "string" ? obj.objective.trim() : "";
      const toPhone = typeof obj.toPhone === "string" ? obj.toPhone.trim() : "";
      const language = typeof obj.language === "string" && obj.language.trim() ? obj.language.trim() : "Marathi";
      if (!toName || !objective) {
        return { ok: false, error: "toName and objective are required." };
      }
      return { ok: true, args: { toName, toPhone, objective, language } };
    },
    async execute(args, ctx) {
      ctx.callProposal = {
        toName: String(args.toName),
        toPhone: String(args.toPhone || ""),
        objective: String(args.objective),
        language: String(args.language || "Marathi"),
      };
      return {
        ok: true,
        status: "blocked_needs_approval",
        verifiedSummary: `Prepared outbound call proposal to ${ctx.callProposal.toName} for user approval (not yet placed).`,
        data: ctx.callProposal,
      };
    },
  },
};

export function getActiveToolDefinitions(
  ctx: Pick<ToolExecutionContext, "capabilities" | "googleAccessToken" | "hasGmailAccess">
): UltronToolDefinition[] {
  return Object.values(ULTRON_TOOL_REGISTRY).filter((tool) => {
    if (tool.name === "calendar_list" && !ctx.googleAccessToken) return false;
    if (tool.name === "gmail_list" && (!ctx.googleAccessToken || !ctx.hasGmailAccess)) {
      return false;
    }
    return true;
  });
}

import { NextResponse } from "next/server";
import {
  buildDefaultCapabilitySnapshot,
  deriveComputerCapability,
  isCinematicIntroRequest,
  mentionsComputerControl,
  type UltronCapabilitySnapshot,
} from "@/lib/server/ai/identity-protocol";
import { readCommsVault } from "@/lib/server/comms-vault";
import { readEncryptedVaultKey } from "@/lib/server/vault-store";
import { issueProposalToken } from "@/lib/server/computer/approval";
import { getComputerSystemStatus } from "@/lib/server/computer/queue";
import { mergeOrUpdateMemories } from "@/lib/server/ai/context-engine";
import {
  runUltronOrchestrator,
  type OrchestratorResult,
} from "@/lib/server/ai/orchestrator";
import { generateUltronChatReply } from "@/lib/server/gemini";
import {
  fetchRecentGmailMessages,
  fetchTodayCalendarEvents,
} from "@/lib/server/google-apis";
import {
  GOOGLE_CALENDAR_WRITE_SCOPE,
  GOOGLE_GMAIL_SCOPES,
  getValidGoogleAccessToken,
} from "@/lib/server/google-oauth";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
  writeMemoriesToFile,
} from "@/lib/server/memory-file";
import {
  buildStudioContextSummary,
  mentionsYouTubeStudio,
} from "@/lib/server/youtube-studio/chat-context";
import {
  enqueueOutboundCall,
  getVoipHostHealth,
  isSelfVoipCallRequest,
} from "@/lib/server/voip/outbound-queue";
import {
  browsePublicWebForChat,
  shouldUseCloudWebBrowser,
} from "@/lib/server/web-browser";
import type {
  CalendarEventItem,
  CalendarProposal,
  CallProposal,
  CommsItem,
  CommsReplyProposal,
  ComputerProposal,
  MemoryItem,
} from "@/lib/types";

const CACHE_TTL_MS = 90 * 1000;
let calendarCache: { expiresAt: number; key: string; events: CalendarEventItem[] } | null = null;
let gmailCache: { expiresAt: number; key: string; items: CommsItem[] } | null = null;

function mentionsCommsOrEmail(message: string): boolean {
  return /\b(email|mail|gmail|inbox|message|msg|reply|whatsapp|telegram|sms|dm|instagram|facebook|unread|notif)\b/i.test(
    message
  );
}

function mentionsScheduleOrCalendar(message: string): boolean {
  return /\b(calendar|schedule|meeting|event|today|tomorrow|kal|aaj|free|busy|slot|reminder|call|appointment)\b/i.test(
    message
  );
}

function withBoundedTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T
): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), timeoutMs)),
  ]);
}

export async function handleChatPost(
  request: Request,
  deps?: {
    capabilitiesOverride?: UltronCapabilitySnapshot;
    getComputerStatus?: typeof getComputerSystemStatus;
    generateReply?: typeof generateUltronChatReply;
    orchestrate?: typeof runUltronOrchestrator;
    getGoogleAuth?: typeof getValidGoogleAccessToken;
    readVaultComms?: typeof readCommsVault;
    readChatHistory?: () => Promise<Array<{ id?: string; role: "user" | "assistant"; content: string }> | null>;
    getStudioContext?: () => Promise<string>;
  }
) {
  const startedAt = Date.now();
  try {
    const body = await request.json();
    const message = String(body?.message || "").trim();
    const clientHistory = Array.isArray(body?.history) ? body.history : [];
    const rawProviderMode = body?.providerMode;
    const providerMode =
      rawProviderMode === "groq_primary" ||
      rawProviderMode === "gemini_primary" ||
      rawProviderMode === "groq_only" ||
      rawProviderMode === "gemini_only"
        ? rawProviderMode
        : undefined;
    const hasClientMemories = Array.isArray(body?.memories);
    const clientMemories = hasClientMemories
      ? (body.memories as MemoryItem[])
      : [];
    const rawDoc = body?.documentContext;
    const documentContext =
      rawDoc &&
      typeof rawDoc === "object" &&
      typeof rawDoc.content === "string" &&
      rawDoc.content.trim()
        ? {
            filename: String(rawDoc.filename || "document").slice(0, 180),
            mimeType: String(rawDoc.mimeType || "text/plain").slice(0, 120),
            content: rawDoc.content.slice(0, 24_500),
            truncated: Boolean(rawDoc.truncated),
          }
        : undefined;

    if (!message) {
      return NextResponse.json(
        { error: "Message is required." },
        { status: 400 }
      );
    }

    const webIntent = shouldUseCloudWebBrowser(message);
    const needLiveComputerCheck =
      !deps?.capabilitiesOverride &&
      !webIntent.shouldBrowse &&
      (mentionsComputerControl(message) || isCinematicIntroRequest(message));
    const needStudioContext = mentionsYouTubeStudio(message);

    const [
      fileMemories,
      googleAuth,
      vaultComms,
      computerStatusRes,
      studioContext,
      webContext,
      vaultHistory,
    ] = await Promise.all([
      hasClientMemories
        ? Promise.resolve(null)
        : withBoundedTimeout(readMemoriesFromFile(), 2000, null),
      withBoundedTimeout(
        (deps?.getGoogleAuth || getValidGoogleAccessToken)(),
        2000,
        { session: null, accessToken: null }
      ),
      mentionsCommsOrEmail(message)
        ? withBoundedTimeout(
            (deps?.readVaultComms || readCommsVault)(),
            1500,
            []
          )
        : Promise.resolve([]),
      needLiveComputerCheck
        ? withBoundedTimeout(
            (deps?.getComputerStatus || getComputerSystemStatus)(),
            2000,
            null
          )
        : Promise.resolve(null),
      needStudioContext
        ? withBoundedTimeout(
            (deps?.getStudioContext || (() => buildStudioContextSummary()))(),
            1500,
            "YouTube Studio context temporarily unavailable."
          )
        : Promise.resolve(undefined),
      webIntent.shouldBrowse
        ? withBoundedTimeout(
            browsePublicWebForChat({ message, url: webIntent.url }),
            10000,
            null
          )
        : Promise.resolve(null),
      clientHistory.length === 0
        ? withBoundedTimeout(
            (deps?.readChatHistory ||
              (() =>
                readEncryptedVaultKey<
                  Array<{ id?: string; role: "user" | "assistant"; content: string }>
                >("chat_history")))(),
            1500,
            null
          )
        : Promise.resolve(null),
    ]);

    const history =
      clientHistory.length > 0
        ? clientHistory
        : Array.isArray(vaultHistory)
          ? vaultHistory
              .filter(
                (m) =>
                  m &&
                  m.id !== "ultron-welcome" &&
                  (m.role === "user" || m.role === "assistant") &&
                  typeof m.content === "string" &&
                  m.content.trim().length > 0
              )
              .slice(-30)
              .map((m) => ({ role: m.role, content: m.content }))
          : [];

    const baseMemories = hasClientMemories
      ? clientMemories
      : fileMemories || DEFAULT_SEED_MEMORIES;

    const mergedMap = new Map<string, MemoryItem>();
    for (const item of baseMemories) {
      if (item?.content) {
        mergedMap.set(item.content.toLowerCase().trim(), item);
      }
    }
    const activeMemories = Array.from(mergedMap.values());

    const { session, accessToken } = googleAuth;
    let calendarEvents: CalendarEventItem[] | undefined = undefined;
    let gmailMessages: CommsItem[] = [];

    if (accessToken) {
      const cacheKey = session?.email || accessToken.slice(-12);
      const nowMs = Date.now();
      const hasGmail = Boolean(
        session?.scopes &&
          GOOGLE_GMAIL_SCOPES.every((s) => session.scopes.includes(s))
      );

      const needCalFetch =
        mentionsScheduleOrCalendar(message) &&
        (!calendarCache ||
          calendarCache.key !== cacheKey ||
          calendarCache.expiresAt < nowMs);

      const needGmailFetch =
        hasGmail &&
        mentionsCommsOrEmail(message) &&
        (!gmailCache || gmailCache.key !== cacheKey || gmailCache.expiresAt < nowMs);

      if (calendarCache?.key === cacheKey && calendarCache.expiresAt >= nowMs) {
        calendarEvents = calendarCache.events;
      }
      if (!needGmailFetch && gmailCache?.key === cacheKey) {
        gmailMessages = gmailCache.items;
      }

      if (needCalFetch || needGmailFetch) {
        const [calRes, gmailRes] = await Promise.allSettled([
          needCalFetch
            ? withBoundedTimeout(fetchTodayCalendarEvents(accessToken), 2500, null)
            : Promise.resolve(null),
          needGmailFetch
            ? withBoundedTimeout(fetchRecentGmailMessages(accessToken, 5), 2500, null)
            : Promise.resolve(null),
        ]);
        if (calRes.status === "fulfilled" && Array.isArray(calRes.value)) {
          calendarEvents = calRes.value;
          calendarCache = {
            key: cacheKey,
            expiresAt: nowMs + CACHE_TTL_MS,
            events: calRes.value,
          };
        }
        if (gmailRes.status === "fulfilled" && Array.isArray(gmailRes.value)) {
          gmailMessages = gmailRes.value;
          gmailCache = {
            key: cacheKey,
            expiresAt: nowMs + CACHE_TTL_MS,
            items: gmailRes.value,
          };
        }
      }
    }

    const recentComms = [...gmailMessages, ...vaultComms].slice(0, 10);

    const hasCalendarWrite = Boolean(
      session?.scopes?.includes(GOOGLE_CALENDAR_WRITE_SCOPE)
    );
    const hasGmailAccess = Boolean(
      session?.scopes &&
        GOOGLE_GMAIL_SCOPES.every((s) => session.scopes.includes(s))
    );

    const capabilities: UltronCapabilitySnapshot =
      deps?.capabilitiesOverride ||
      buildDefaultCapabilitySnapshot({
        computerAgent: computerStatusRes
          ? deriveComputerCapability({
              killSwitch: computerStatusRes.killSwitch,
              heartbeat: computerStatusRes.heartbeat,
            })
          : {
              connected: false,
              desktopAvailable: false,
              browserAvailable: false,
              emergencyStopActive: false,
              reason: needLiveComputerCheck
                ? "agent_unavailable"
                : "status_unchecked",
            },
        integrations: {
          googleCalendarConnected: Boolean(accessToken),
          calendarWriteEnabled: hasCalendarWrite,
          gmailConnected: hasGmailAccess,
          commsAvailable: vaultComms.length > 0 || hasGmailAccess,
        },
      });

    if (isSelfVoipCallRequest(message)) {
      try {
        const [health, enqueued] = await Promise.all([
          getVoipHostHealth(),
          enqueueOutboundCall({
            reason: "ULTRON call requested in chat",
            subject: "boss",
          }),
        ]);
        const msgText = !enqueued.ok
          ? `A VoIP call (${enqueued.existingCall.callId}) is already ${enqueued.existingCall.status}, Sir. Open the VoIP Call panel to answer or manage it.`
          : health.online
            ? `Initiating an outbound VoIP call (${enqueued.call.callId}) to your device now, Sir. Open the Call tab to answer.`
            : `I have queued your outbound VoIP call (${enqueued.call.callId}, valid for 60 seconds), Sir, though your Linux VoIP host heartbeat appears offline right now.`;
        return NextResponse.json({
          reply: msgText,
          spokenReply: msgText,
          voipCall: enqueued.ok ? enqueued.call : enqueued.existingCall,
          savedMemories: [],
          calendarProposal: null,
          commsProposal: null,
          callProposal: null,
          computerProposal: null,
        });
      } catch (voipErr) {
        const errText =
          voipErr instanceof Error
            ? `I could not initiate the VoIP call, Sir: ${voipErr.message}`
            : "I could not initiate the VoIP call right now, Sir.";
        return NextResponse.json({
          reply: errText,
          spokenReply: errText,
          savedMemories: [],
          calendarProposal: null,
          commsProposal: null,
          callProposal: null,
          computerProposal: null,
        });
      }
    }

    const contextMs = Date.now() - startedAt;
    const aiStart = Date.now();
    let orchestratorMeta:
      | Pick<
          OrchestratorResult,
          | "providerUsed"
          | "modelUsed"
          | "stepsExecuted"
          | "toolTraces"
          | "contextMetrics"
          | "usedReferenceResolution"
        >
      | undefined;

    const result = deps?.generateReply
      ? await deps.generateReply({
          message,
          history,
          memories: activeMemories,
          calendarEvents,
          recentComms,
          studioContext,
          documentContext,
          webContext,
          capabilities,
        })
      : await (async () => {
          const orch = await (deps?.orchestrate || runUltronOrchestrator)({
            message,
            history,
            memories: activeMemories,
            capabilities,
            googleAccessToken: accessToken,
            hasCalendarWrite,
            hasGmailAccess,
            calendarEvents,
            recentComms,
            studioContext,
            documentContext,
            webContext,
            ...(providerMode ? { availability: { providerMode } } : {}),
          });
          orchestratorMeta = {
            providerUsed: orch.providerUsed,
            modelUsed: orch.modelUsed,
            stepsExecuted: orch.stepsExecuted,
            toolTraces: orch.toolTraces,
            contextMetrics: orch.contextMetrics,
            usedReferenceResolution: orch.usedReferenceResolution,
          };
          return orch;
        })();

    const aiMs = Date.now() - aiStart;
    console.info("[chat-timing]", {
      contextMs,
      aiMs,
      totalMs: Date.now() - startedAt,
      needStudioContext,
      needLiveComputerCheck,
      ...(orchestratorMeta
        ? {
            provider: orchestratorMeta.providerUsed,
            model: orchestratorMeta.modelUsed,
            steps: orchestratorMeta.stepsExecuted,
            tools: orchestratorMeta.toolTraces.map((t) => `${t.toolName}:${t.status}`),
            estTokens: orchestratorMeta.contextMetrics.totalEstimatedTokens,
          }
        : {}),
    });

    const now = new Date().toISOString();
    const { merged: updatedMemories, addedOrUpdated: newlySaved } =
      mergeOrUpdateMemories(activeMemories, result.memoriesToSave, now);

    if (newlySaved.length > 0) {
      await writeMemoriesToFile(updatedMemories);
    }

    let calendarProposal: CalendarProposal | null = null;
    if (result.calendarProposal) {
      const hasWrite = Boolean(
        session?.scopes?.includes(GOOGLE_CALENDAR_WRITE_SCOPE)
      );
      calendarProposal = {
        ...result.calendarProposal,
        status: hasWrite ? "pending" : "needs_write_scope",
      };
    }

    let commsProposal: CommsReplyProposal | null = null;
    if (result.commsProposal) {
      commsProposal = {
        ...result.commsProposal,
        status: "pending",
      };
    }

    let callProposal: CallProposal | null = null;
    if (result.callProposal) {
      callProposal = {
        ...result.callProposal,
        language: result.callProposal.language || "Marathi",
        status: "pending",
      };
    }

    let computerProposal: ComputerProposal | null = null;
    if (result.computerProposal && capabilities.computerAgent.connected) {
      let proposalToken: string | undefined;
      let proposalExpiresAt: number | undefined;
      try {
        const issued = issueProposalToken({
          target: result.computerProposal.target,
          riskTier: result.computerProposal.riskTier,
          sensitivity: result.computerProposal.sensitivity,
          summary: result.computerProposal.summary,
          steps: result.computerProposal.steps,
        });
        proposalToken = issued.proposalToken;
        proposalExpiresAt = issued.expiresAt;
      } catch {
        proposalToken = undefined;
        proposalExpiresAt = undefined;
      }
      computerProposal = {
        ...result.computerProposal,
        status: "pending_approval",
        ...(proposalToken ? { proposalToken, proposalExpiresAt } : {}),
      };
    }

    return NextResponse.json({
      reply: result.reply,
      spokenReply: result.spokenReply,
      newMemories: newlySaved,
      calendarProposal,
      commsProposal,
      callProposal,
      computerProposal,
      ...(orchestratorMeta ? { orchestration: orchestratorMeta } : {}),
    });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to process chat.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return handleChatPost(request);
}

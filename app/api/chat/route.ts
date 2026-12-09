import { NextResponse } from "next/server";
import {
  buildDefaultCapabilitySnapshot,
  deriveComputerCapability,
  isCinematicIntroRequest,
  mentionsComputerControl,
  type UltronCapabilitySnapshot,
} from "@/lib/server/ai/identity-protocol";
import { readCommsVault } from "@/lib/server/comms-vault";
import { issueProposalToken } from "@/lib/server/computer/approval";
import { getComputerSystemStatus } from "@/lib/server/computer/queue";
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

export async function handleChatPost(
  request: Request,
  deps?: {
    capabilitiesOverride?: UltronCapabilitySnapshot;
    getComputerStatus?: typeof getComputerSystemStatus;
    generateReply?: typeof generateUltronChatReply;
    getGoogleAuth?: typeof getValidGoogleAccessToken;
    readVaultComms?: typeof readCommsVault;
  }
) {
  try {
    const body = await request.json();
    const message = String(body?.message || "").trim();
    const history = Array.isArray(body?.history) ? body.history : [];
    const hasClientMemories = Array.isArray(body?.memories);
    const clientMemories = hasClientMemories
      ? (body.memories as MemoryItem[])
      : [];

    if (!message) {
      return NextResponse.json(
        { error: "Message is required." },
        { status: 400 }
      );
    }

    const needLiveComputerCheck =
      !deps?.capabilitiesOverride &&
      (mentionsComputerControl(message) || isCinematicIntroRequest(message));

    const [fileMemories, googleAuth, vaultComms, computerStatusRes] =
      await Promise.all([
        hasClientMemories ? Promise.resolve(null) : readMemoriesFromFile(),
        (deps?.getGoogleAuth || getValidGoogleAccessToken)(),
        (deps?.readVaultComms || readCommsVault)(),
        needLiveComputerCheck
          ? (deps?.getComputerStatus || getComputerSystemStatus)().catch(() => null)
          : Promise.resolve(null),
      ]);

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
        !calendarCache ||
        calendarCache.key !== cacheKey ||
        calendarCache.expiresAt < nowMs ||
        mentionsScheduleOrCalendar(message);

      const needGmailFetch =
        hasGmail &&
        mentionsCommsOrEmail(message) &&
        (!gmailCache || gmailCache.key !== cacheKey || gmailCache.expiresAt < nowMs);

      if (!needCalFetch && calendarCache?.key === cacheKey) {
        calendarEvents = calendarCache.events;
      }
      if (!needGmailFetch && gmailCache?.key === cacheKey) {
        gmailMessages = gmailCache.items;
      }

      if (needCalFetch || needGmailFetch) {
        const [calRes, gmailRes] = await Promise.allSettled([
          needCalFetch ? fetchTodayCalendarEvents(accessToken) : Promise.resolve(null),
          needGmailFetch ? fetchRecentGmailMessages(accessToken, 5) : Promise.resolve(null),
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

    const generateFn = deps?.generateReply || generateUltronChatReply;
    const result = await generateFn({
      message,
      history,
      memories: activeMemories,
      calendarEvents,
      recentComms,
      capabilities,
    });

    const now = new Date().toISOString();
    const newlySaved: MemoryItem[] = [];
    for (const mem of result.memoriesToSave) {
      const normalized = mem.content.toLowerCase().trim();
      if (normalized && !mergedMap.has(normalized)) {
        const created: MemoryItem = {
          id: `mem-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          category: mem.category,
          content: mem.content.trim(),
          source: "chat",
          createdAt: now,
          updatedAt: now,
        };
        mergedMap.set(normalized, created);
        newlySaved.push(created);
      }
    }

    if (newlySaved.length > 0) {
      await writeMemoriesToFile(Array.from(mergedMap.values()));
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

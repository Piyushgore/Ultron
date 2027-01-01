import {
  classifyProposalRisk,
  maxRiskTier,
  validateProposalPolicy,
} from "@/lib/server/computer/policy";
import type {
  ComputerActionKind,
  ComputerStep,
  PostconditionType,
} from "@/lib/server/computer/types";
import type {
  CalendarProposal,
  CallProposal,
  CommsChannel,
  CommsReplyProposal,
  ComputerProposal,
  MeetingSummaryResult,
  MemoryCategory,
} from "@/lib/types";

const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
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
]);

const VALID_COMMS_CHANNELS = new Set<Exclude<CommsChannel, "voice_call">>([
  "gmail",
  "whatsapp",
  "telegram",
  "sms",
  "facebook",
  "instagram",
]);

const VALID_BULK_CATEGORIES = new Set([
  "rules",
  "identity",
  "projects",
  "fitness",
  "tasks",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asOptionalString(value: unknown): string | undefined {
  const s = asNonEmptyString(value);
  return s ?? undefined;
}

export function parseJsonSafe<T = Record<string, unknown>>(
  rawText: string | undefined
): T {
  const cleaned = (rawText || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();

  if (!cleaned) {
    throw new Error("Malformed JSON: model returned an empty response.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error("Malformed JSON: model output could not be parsed.");
  }

  if (!isPlainObject(parsed)) {
    throw new Error("Malformed JSON: expected a top-level JSON object.");
  }

  return parsed as T;
}

function sanitizeMemoriesToSave(
  raw: unknown
): Array<{ category: MemoryCategory; content: string }> {
  if (!Array.isArray(raw)) {
    return [];
  }
  const results: Array<{ category: MemoryCategory; content: string }> = [];
  for (const entry of raw) {
    if (!isPlainObject(entry)) {
      continue;
    }
    const content = asNonEmptyString(entry.content);
    if (!content) {
      continue;
    }
    const rawCat = String(entry.category || "other").trim() as MemoryCategory;
    const category: MemoryCategory = VALID_MEMORY_CATEGORIES.has(rawCat)
      ? rawCat
      : "other";
    results.push({ category, content });
  }
  return results;
}

function sanitizeCalendarProposal(
  raw: unknown
): Omit<CalendarProposal, "status"> | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const summary = asNonEmptyString(raw.summary);
  const startIso = asNonEmptyString(raw.startIso);
  const endIso = asNonEmptyString(raw.endIso);
  if (!summary || !startIso || !endIso) {
    return null;
  }
  return {
    summary,
    startIso,
    endIso,
    description: asOptionalString(raw.description),
    location: asOptionalString(raw.location),
  };
}

function sanitizeCommsProposal(
  raw: unknown
): Omit<CommsReplyProposal, "status"> | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const channel = String(raw.channel || "").trim() as Exclude<
    CommsChannel,
    "voice_call"
  >;
  const to = asNonEmptyString(raw.to);
  const body = asNonEmptyString(raw.body);
  if (!VALID_COMMS_CHANNELS.has(channel) || !to || !body) {
    return null;
  }
  return {
    channel,
    to,
    body,
    subject: asOptionalString(raw.subject),
    threadId: asOptionalString(raw.threadId),
    commsItemId: asOptionalString(raw.commsItemId),
  };
}

function sanitizeCallProposal(
  raw: unknown
): Omit<CallProposal, "status"> | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const toName = asNonEmptyString(raw.toName);
  const objective = asNonEmptyString(raw.objective);
  if (!toName || !objective) {
    return null;
  }
  const toPhone =
    typeof raw.toPhone === "string" ? raw.toPhone.trim() : "";
  const language = asNonEmptyString(raw.language) || "Marathi";
  return {
    toName,
    toPhone,
    objective,
    language,
  };
}

const VALID_COMPUTER_ACTIONS = new Set<ComputerActionKind>([
  "browser.launch",
  "browser.navigate",
  "browser.click",
  "browser.type",
  "browser.scroll",
  "browser.press",
  "browser.wait",
  "browser.extract",
  "browser.extract_summary",
  "browser.screenshot",
  "browser.back",
  "browser.forward",
  "browser.close",
  "desktop.launch_app",
  "desktop.launch_allowed_app",
  "desktop.focus_window",
  "desktop.list_windows",
  "desktop.get_active_window",
  "desktop.click",
  "desktop.double_click",
  "desktop.type",
  "desktop.type_text",
  "desktop.hotkey",
  "desktop.scroll",
  "desktop.wait",
  "desktop.screenshot",
]);

const VALID_POSTCONDITIONS = new Set<PostconditionType>([
  "urlMatches",
  "selectorVisible",
  "textContains",
  "activeWindowMatches",
  "screenChanged",
]);

function sanitizeComputerProposal(
  raw: unknown
): Omit<ComputerProposal, "status"> | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const target = raw.target;
  const sensitivity = raw.sensitivity;
  const summary = asNonEmptyString(raw.summary);
  if (
    (target !== "browser" && target !== "desktop") ||
    (sensitivity !== "public" &&
      sensitivity !== "authenticated" &&
      sensitivity !== "restricted") ||
    !summary ||
    !Array.isArray(raw.steps) ||
    raw.steps.length === 0
  ) {
    return null;
  }

  const steps: ComputerStep[] = [];

  for (let i = 0; i < raw.steps.length; i++) {
    const s = raw.steps[i];
    if (!isPlainObject(s)) {
      return null;
    }
    const kind = String(s.kind || "").trim() as ComputerActionKind;
    if (!VALID_COMPUTER_ACTIONS.has(kind)) {
      return null;
    }

    const step: ComputerStep = {
      index: i,
      kind,
      targetUrl: asOptionalString(s.targetUrl),
      windowTitle: asOptionalString(s.windowTitle),
      recipient: asOptionalString(s.recipient),
      selector: asOptionalString(s.selector),
      text: asOptionalString(s.text),
      keyCombo: asOptionalString(s.keyCombo),
      appId: asOptionalString(s.appId),
      x: typeof s.x === "number" && Number.isFinite(s.x) ? s.x : undefined,
      y: typeof s.y === "number" && Number.isFinite(s.y) ? s.y : undefined,
      scrollAmount:
        typeof s.scrollAmount === "number" && Number.isFinite(s.scrollAmount)
          ? s.scrollAmount
          : undefined,
      scrollDirection:
        s.scrollDirection === "up" || s.scrollDirection === "down"
          ? s.scrollDirection
          : undefined,
      waitMs:
        typeof s.waitMs === "number" && Number.isFinite(s.waitMs)
          ? s.waitMs
          : undefined,
      includeWindowTitle:
        typeof s.includeWindowTitle === "boolean"
          ? s.includeWindowTitle
          : undefined,
    };

    if (
      isPlainObject(s.postcondition) &&
      VALID_POSTCONDITIONS.has(s.postcondition.type as PostconditionType)
    ) {
      const val = asNonEmptyString(s.postcondition.value);
      if (val) {
        step.postcondition = {
          type: s.postcondition.type as PostconditionType,
          value: val,
        };
      }
    }

    steps.push(step);
  }

  const computedRisk = classifyProposalRisk(steps);
  const requestedRisk =
    raw.riskTier === "low" || raw.riskTier === "medium" || raw.riskTier === "high"
      ? raw.riskTier
      : computedRisk;
  const effectiveRisk = maxRiskTier(requestedRisk, computedRisk);
  const checkScope =
    effectiveRisk === "high" ? "explicit_high" : "standard";

  const policy = validateProposalPolicy({
    target,
    riskTier: effectiveRisk,
    sensitivity,
    approvalScope: checkScope,
    steps,
  });

  if (!policy.valid) {
    return null;
  }

  return {
    target,
    riskTier: effectiveRisk,
    sensitivity,
    summary,
    steps,
  };
}

export function validateChatReplyPayload(raw: unknown): {
  reply: string;
  spokenReply: string;
  memoriesToSave: Array<{ category: MemoryCategory; content: string }>;
  calendarProposal: Omit<CalendarProposal, "status"> | null;
  commsProposal: Omit<CommsReplyProposal, "status"> | null;
  callProposal: Omit<CallProposal, "status"> | null;
  computerProposal: Omit<ComputerProposal, "status"> | null;
} {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid chat payload: expected an object.");
  }
  const reply = asNonEmptyString(raw.reply);
  const spokenCandidate = asNonEmptyString(raw.spokenReply);
  if (!reply && !spokenCandidate) {
    throw new Error("Invalid chat payload: missing reply text.");
  }
  const finalReply = reply || spokenCandidate!;
  const finalSpoken = spokenCandidate || finalReply;

  return {
    reply: finalReply,
    spokenReply: finalSpoken,
    memoriesToSave: sanitizeMemoriesToSave(raw.memoriesToSave),
    calendarProposal: sanitizeCalendarProposal(raw.calendarProposal),
    commsProposal: sanitizeCommsProposal(raw.commsProposal),
    callProposal: sanitizeCallProposal(raw.callProposal),
    computerProposal: sanitizeComputerProposal(raw.computerProposal),
  };
}

export function validateMeetingSummaryPayload(
  raw: unknown
): MeetingSummaryResult {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid meeting summary payload.");
  }
  const title = asNonEmptyString(raw.title);
  const summary = asNonEmptyString(raw.summary);
  if (!title && !summary) {
    throw new Error("Invalid meeting summary: missing title and summary.");
  }
  const actionItems = Array.isArray(raw.actionItems)
    ? raw.actionItems
        .map((item) => asNonEmptyString(item))
        .filter((item): item is string => Boolean(item))
    : [];
  const keyDecisions = Array.isArray(raw.keyDecisions)
    ? raw.keyDecisions
        .map((item) => asNonEmptyString(item))
        .filter((item): item is string => Boolean(item))
    : [];

  return {
    title: title || "Session Summary",
    summary: summary || title || "",
    actionItems,
    keyDecisions,
    memoriesExtracted: sanitizeMemoriesToSave(raw.memoriesExtracted),
  };
}

export function validateYouTubeDraftsPayload(raw: unknown): {
  videoIdeas: Array<{ title: string; hook: string; angle: string }>;
  commentDrafts: Array<{
    commentId: string;
    author: string;
    originalComment: string;
    draftReply: string;
  }>;
} {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid YouTube drafts payload.");
  }
  if (!Array.isArray(raw.videoIdeas) && !Array.isArray(raw.commentDrafts)) {
    throw new Error("Invalid YouTube drafts: missing videoIdeas and commentDrafts.");
  }

  const videoIdeas: Array<{ title: string; hook: string; angle: string }> = [];
  if (Array.isArray(raw.videoIdeas)) {
    for (const idea of raw.videoIdeas) {
      if (!isPlainObject(idea)) continue;
      const title = asNonEmptyString(idea.title);
      if (!title) continue;
      videoIdeas.push({
        title,
        hook: asNonEmptyString(idea.hook) || "",
        angle: asNonEmptyString(idea.angle) || "",
      });
    }
  }

  const commentDrafts: Array<{
    commentId: string;
    author: string;
    originalComment: string;
    draftReply: string;
  }> = [];
  if (Array.isArray(raw.commentDrafts)) {
    for (const draft of raw.commentDrafts) {
      if (!isPlainObject(draft)) continue;
      const draftReply = asNonEmptyString(draft.draftReply);
      if (!draftReply) continue;
      commentDrafts.push({
        commentId: asNonEmptyString(draft.commentId) || "",
        author: asNonEmptyString(draft.author) || "Viewer",
        originalComment: asNonEmptyString(draft.originalComment) || "",
        draftReply,
      });
    }
  }

  return { videoIdeas, commentDrafts };
}

export function validateBulkMemoriesPayload(raw: unknown): Array<{
  category: "rules" | "identity" | "projects" | "fitness" | "tasks";
  content: string;
}> {
  if (!isPlainObject(raw) || !Array.isArray(raw.entries)) {
    throw new Error("Invalid bulk memory import payload: missing entries array.");
  }
  const results: Array<{
    category: "rules" | "identity" | "projects" | "fitness" | "tasks";
    content: string;
  }> = [];

  for (const item of raw.entries) {
    if (!isPlainObject(item)) continue;
    const content = asNonEmptyString(item.content);
    if (!content) continue;
    const rawCategory = String(item.category || "identity").trim();
    const category = (VALID_BULK_CATEGORIES.has(rawCategory)
      ? rawCategory
      : "identity") as "rules" | "identity" | "projects" | "fitness" | "tasks";
    results.push({ category, content });
  }
  return results;
}

export function validateVoiceCallPayload(raw: unknown): {
  spokenResponse: string;
  endCall: boolean;
} {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid voice call response payload.");
  }
  const spokenResponse = asNonEmptyString(raw.spokenResponse);
  if (!spokenResponse) {
    throw new Error("Invalid voice call response: missing spokenResponse.");
  }
  return {
    spokenResponse,
    endCall: Boolean(raw.endCall),
  };
}

export function validateOutboundCallPayload(raw: unknown): {
  spokenLine: string;
  endCall: boolean;
} {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid outbound call response payload.");
  }
  const spokenLine = asNonEmptyString(raw.spokenLine);
  if (!spokenLine) {
    throw new Error("Invalid outbound call response: missing spokenLine.");
  }
  return {
    spokenLine,
    endCall: Boolean(raw.endCall),
  };
}

/**
 * Strips accidental markdown fences, surrounding quotes, and assistant meta-preambles
 * while preserving genuine email greetings ("Hi John,", "Dear Sir,", etc.).
 */
export function sanitizeEmailDraftBody(raw: string): string {
  let text = String(raw || "").trim();
  if (!text) return "";

  const preambleLineRe =
    /^(?:sure|certainly|of course|here(?:'s| is)|below is|i(?:'ve| have) (?:drafted|prepared|written)|draft(?:ed)?(?: reply| email)?)(?:[^.!?\n]{0,100}):\s*$/i;

  for (let pass = 0; pass < 2; pass++) {
    const lines = text.split(/\r?\n/);
    while (lines.length > 1 && preambleLineRe.test(lines[0].trim())) {
      lines.shift();
      while (lines.length > 0 && lines[0].trim() === "") {
        lines.shift();
      }
    }
    text = lines.join("\n").trim();

    // Strip surrounding triple-backtick markdown fences if present
    const fenceMatch = text.match(/^```(?:\w+)?\s*\n([\s\S]*?)\n```$/);
    if (fenceMatch) {
      text = fenceMatch[1].trim();
    }

    // Strip wrapping quotes around the entire draft
    if (
      (text.startsWith('"') && text.endsWith('"')) ||
      (text.startsWith("'") && text.endsWith("'"))
    ) {
      text = text.slice(1, -1).trim();
    }
  }

  return text;
}

export function validateCommsDraftPayload(raw: unknown): { body: string } {
  if (!isPlainObject(raw)) {
    throw new Error("Invalid comms draft payload.");
  }
  const rawBody = asNonEmptyString(raw.body);
  if (!rawBody) {
    throw new Error("Invalid comms draft payload: missing body.");
  }
  const body = sanitizeEmailDraftBody(rawBody);
  if (!body) {
    throw new Error("Invalid comms draft payload: empty body after sanitization.");
  }
  return { body };
}

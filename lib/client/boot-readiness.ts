import type { GoogleStatus } from "@/lib/types";
import type { AgentHeartbeatState } from "@/lib/server/computer/types";

export type ReadinessState =
  | "CHECKING"
  | "ONLINE"
  | "DEGRADED"
  | "UNAVAILABLE"
  | "NOT_CONFIGURED";

export type OverallBootState =
  | "CHECKING"
  | "ONLINE"
  | "DEGRADED"
  | "UNAVAILABLE";

export interface BootCheckItem {
  id:
    | "backend"
    | "gemini"
    | "groq"
    | "computerAgent"
    | "desktopControl"
    | "browserControl"
    | "integrations";
  label: string;
  state: ReadinessState;
  detail: string;
}

export interface BootReadinessReport {
  overallState: OverallBootState;
  chatReady: boolean;
  checkedAt: number;
  items: BootCheckItem[];
}

export interface HealthEndpointPayload {
  ok?: boolean;
  geminiConfigured?: boolean;
  groqConfigured?: boolean;
  aiConfigured?: boolean;
  aiProvider?: string;
  googleOAuthConfigured?: boolean;
  passcodeConfigured?: boolean;
  remoteVaultConfigured?: boolean;
  channels?: {
    telegram?: boolean;
    whatsapp?: boolean;
    metaMessaging?: boolean;
    twilioSmsVoice?: boolean;
  };
}

export interface ComputerStatusEndpointPayload {
  ok?: boolean;
  killSwitch?: string | null;
  heartbeat?: AgentHeartbeatState | null;
  activeTaskId?: string | null;
}

export interface EndpointCheckResult<T> {
  ok: boolean;
  timedOut?: boolean;
  status?: number;
  data?: T | null;
}

export const BOOT_SESSION_STORAGE_KEY = "ultron_boot_completed_v1";

export function formatReadinessLabel(state: ReadinessState): string {
  return state === "NOT_CONFIGURED" ? "NOT CONFIGURED" : state;
}

export function deriveBootReadinessReport(params: {
  health: EndpointCheckResult<HealthEndpointPayload>;
  computer: EndpointCheckResult<ComputerStatusEndpointPayload>;
  google: EndpointCheckResult<GoogleStatus>;
  nowMs?: number;
}): BootReadinessReport {
  const now = params.nowMs ?? Date.now();
  const h = params.health.data ?? null;
  const backendOnline = Boolean(params.health.ok && h?.ok === true);

  const backendItem: BootCheckItem = {
    id: "backend",
    label: "AI Backend & API",
    state: backendOnline ? "ONLINE" : "UNAVAILABLE",
    detail: backendOnline
      ? `Core API responsive (${h?.aiProvider || "auto"} routing)`
      : params.health.timedOut
        ? "Health check timed out"
        : "Backend health check failed",
  };

  let geminiState: ReadinessState = "UNAVAILABLE";
  let geminiDetail = "Unavailable while backend is unreachable";
  if (backendOnline) {
    if (h?.geminiConfigured) {
      geminiState = "ONLINE";
      geminiDetail = "Provider key configured";
    } else {
      geminiState = "NOT_CONFIGURED";
      geminiDetail = "API key not configured";
    }
  }

  let groqState: ReadinessState = "UNAVAILABLE";
  let groqDetail = "Unavailable while backend is unreachable";
  if (backendOnline) {
    if (h?.groqConfigured) {
      groqState = "ONLINE";
      groqDetail = "Provider key configured";
    } else {
      groqState = "NOT_CONFIGURED";
      groqDetail = "API key not configured";
    }
  }

  // Computer agent, desktop, and browser readiness (strictly verified, never assumed online)
  let agentState: ReadinessState = "UNAVAILABLE";
  let agentDetail = "Agent status unreachable";
  if (params.computer.timedOut) {
    agentDetail = "Status check timed out";
  } else if (params.computer.ok && params.computer.data) {
    const c = params.computer.data;
    const hb = c.heartbeat ?? null;
    if (c.killSwitch) {
      agentState = "UNAVAILABLE";
      agentDetail = "Emergency stop active (cloud kill switch)";
    } else if (!hb || typeof hb.lastSeenAt !== "number") {
      agentState = "UNAVAILABLE";
      agentDetail = "No active agent heartbeat";
    } else if (now - hb.lastSeenAt >= 90_000) {
      agentState = "UNAVAILABLE";
      agentDetail = "Agent heartbeat expired";
    } else if (
      hb.localStopActive ||
      hb.state === "halted_local" ||
      hb.state === "halted_cloud" ||
      hb.state === "eco_standby"
    ) {
      agentState = "UNAVAILABLE";
      agentDetail =
        hb.state === "eco_standby"
          ? "Agent in eco-standby"
          : "Local emergency stop active";
    } else {
      agentState = "ONLINE";
      agentDetail = `Connected (${hb.state || "ready"})`;
    }
  }

  const desktopItem: BootCheckItem = {
    id: "desktopControl",
    label: "Desktop Control",
    state: agentState === "ONLINE" ? "ONLINE" : "UNAVAILABLE",
    detail:
      agentState === "ONLINE"
        ? "Available (approval required per task)"
        : "Unavailable while computer agent is offline",
  };

  const browserItem: BootCheckItem = {
    id: "browserControl",
    label: "Browser Control",
    state: agentState === "ONLINE" ? "ONLINE" : "UNAVAILABLE",
    detail:
      agentState === "ONLINE"
        ? "Available (approval required per task)"
        : "Unavailable while computer agent is offline",
  };

  // Connected integrations & permissions
  let integrationsState: ReadinessState = "NOT_CONFIGURED";
  let integrationsDetail = "No external integrations configured";
  const g = params.google.data ?? null;
  const anyChannel = Boolean(
    h?.channels?.telegram ||
      h?.channels?.whatsapp ||
      h?.channels?.metaMessaging ||
      h?.channels?.twilioSmsVoice
  );
  if (!backendOnline && !params.google.ok) {
    integrationsState = "UNAVAILABLE";
    integrationsDetail = "Integration checks unreachable";
  } else if (params.google.ok && g?.connected) {
    integrationsState = g.hasCalendarWrite ? "ONLINE" : "DEGRADED";
    integrationsDetail = g.hasCalendarWrite
      ? "Google Calendar & Gmail connected"
      : "Google connected (Calendar write scope pending)";
  } else if (h?.googleOAuthConfigured || g?.configured || anyChannel) {
    integrationsState = anyChannel ? "DEGRADED" : "DEGRADED";
    integrationsDetail = anyChannel
      ? "Messaging channels configured; Google sign-in optional"
      : "Google OAuth configured; sign-in required for Calendar/Gmail";
  }

  const items: BootCheckItem[] = [
    backendItem,
    {
      id: "gemini",
      label: "Gemini Provider",
      state: geminiState,
      detail: geminiDetail,
    },
    {
      id: "groq",
      label: "Groq Provider",
      state: groqState,
      detail: groqDetail,
    },
    {
      id: "computerAgent",
      label: "Computer Agent",
      state: agentState,
      detail: agentDetail,
    },
    desktopItem,
    browserItem,
    {
      id: "integrations",
      label: "Integrations",
      state: integrationsState,
      detail: integrationsDetail,
    },
  ];

  const anyAiOnline = geminiState === "ONLINE" || groqState === "ONLINE";
  const chatReady = backendOnline && anyAiOnline;

  let overallState: OverallBootState = "UNAVAILABLE";
  if (chatReady) {
    const allCoreOnline =
      geminiState !== "UNAVAILABLE" &&
      groqState !== "UNAVAILABLE" &&
      agentState === "ONLINE";
    overallState = allCoreOnline ? "ONLINE" : "DEGRADED";
  }

  return {
    overallState,
    chatReady,
    checkedAt: now,
    items,
  };
}

export function createCheckingBootReport(nowMs: number = Date.now()): BootReadinessReport {
  return {
    overallState: "CHECKING",
    chatReady: false,
    checkedAt: nowMs,
    items: [
      { id: "backend", label: "AI Backend & API", state: "CHECKING", detail: "Verifying API health..." },
      { id: "gemini", label: "Gemini Provider", state: "CHECKING", detail: "Checking provider..." },
      { id: "groq", label: "Groq Provider", state: "CHECKING", detail: "Checking provider..." },
      { id: "computerAgent", label: "Computer Agent", state: "CHECKING", detail: "Checking heartbeat..." },
      { id: "desktopControl", label: "Desktop Control", state: "CHECKING", detail: "Checking desktop bridge..." },
      { id: "browserControl", label: "Browser Control", state: "CHECKING", detail: "Checking browser engine..." },
      { id: "integrations", label: "Integrations", state: "CHECKING", detail: "Checking permissions..." },
    ],
  };
}

async function fetchJsonWithTimeout<T>(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<EndpointCheckResult<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      cache: "no-store",
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => null)) as T | null;
    return {
      ok: res.ok,
      status: res.status,
      data,
    };
  } catch (err) {
    const timedOut =
      err instanceof Error &&
      (err.name === "AbortError" || /abort/i.test(err.message));
    return {
      ok: false,
      timedOut,
      data: null,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runBootReadinessChecks(options?: {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
}): Promise<{
  report: BootReadinessReport;
  healthPayload: HealthEndpointPayload | null;
  googlePayload: GoogleStatus | null;
}> {
  const fetchFn = options?.fetchImpl || fetch;
  const timeoutMs = options?.timeoutMs ?? 4_500;

  const [health, computer, google] = await Promise.all([
    fetchJsonWithTimeout<HealthEndpointPayload>("/api/health", fetchFn, timeoutMs),
    fetchJsonWithTimeout<ComputerStatusEndpointPayload>(
      "/api/computer/status",
      fetchFn,
      timeoutMs
    ),
    fetchJsonWithTimeout<GoogleStatus>("/api/auth/google/status", fetchFn, timeoutMs),
  ]);

  const report = deriveBootReadinessReport({
    health,
    computer,
    google,
    nowMs: options?.nowMs,
  });

  return {
    report,
    healthPayload: health.data ?? null,
    googlePayload: google.ok ? (google.data ?? null) : null,
  };
}

export function shouldRunBootSequence(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.sessionStorage
          : null;
    if (!target) return true;
    return target.getItem(BOOT_SESSION_STORAGE_KEY) !== "1";
  } catch {
    return true;
  }
}

export function markBootSequenceCompleted(
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.sessionStorage
          : null;
    target?.setItem(BOOT_SESSION_STORAGE_KEY, "1");
  } catch {
    // ignore storage errors
  }
}

export function prefersReducedMotion(): boolean {
  try {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return false;
    }
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

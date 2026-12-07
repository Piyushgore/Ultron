import type {
  AgentHeartbeatState,
  ComputerTaskMeta,
} from "@/lib/server/computer/types";

export interface AgentStatusInput {
  killSwitch: string | null;
  heartbeat: AgentHeartbeatState | null;
  activeTaskId: string | null;
  taskMeta: ComputerTaskMeta | null;
  fetchedAt?: number | null;
  uiError?: string | null;
  persistedLocalStop?: boolean;
}

export interface AgentStatusView {
  connected: boolean;
  heartbeatExpired: boolean;
  cloudStopActive: boolean;
  localStopActive: boolean;
  stopActive: boolean;
  primaryLabel: string;
  hotkeyLabel: "ACTIVE" | "UNAVAILABLE" | "STARTING" | "UNKNOWN";
  hotkeyReason: string | null;
  stopScopeSummary: string;
  executionStatus: string;
  lastError: string | null;
}

export function deriveAgentStatusView(input: AgentStatusInput): AgentStatusView {
  const hb = input.heartbeat;
  const hasTimestamp = typeof input.fetchedAt === "number" && hb !== null;
  const ageMs = hasTimestamp ? input.fetchedAt! - hb!.lastSeenAt : Infinity;
  const connected = Boolean(hb && ageMs < 90_000);
  const heartbeatExpired = Boolean(hb && ageMs >= 90_000);

  const cloudStopActive = Boolean(input.killSwitch);
  const localStopActive = Boolean(
    hb?.localStopActive ||
      hb?.state === "halted_local" ||
      input.persistedLocalStop
  );
  const stopActive = cloudStopActive || localStopActive;

  let primaryLabel = "DISCONNECTED";
  if (stopActive) {
    primaryLabel = connected
      ? "EMERGENCY STOPPED"
      : "EMERGENCY STOPPED (OFFLINE)";
  } else if (connected) {
    primaryLabel = `CONNECTED (${hb?.state || "ready"})`;
  } else if (heartbeatExpired) {
    primaryLabel = "DISCONNECTED (EXPIRED)";
  }

  let hotkeyLabel: AgentStatusView["hotkeyLabel"] = "UNKNOWN";
  if (hb?.hotkeyStatus === "armed") {
    hotkeyLabel = "ACTIVE";
  } else if (hb?.hotkeyStatus === "unavailable") {
    hotkeyLabel = "UNAVAILABLE";
  } else if (hb?.hotkeyStatus === "starting") {
    hotkeyLabel = "STARTING";
  }

  const hotkeyReason =
    hotkeyLabel === "UNAVAILABLE"
      ? hb?.lastError || hb?.stopReason || "Hotkey listener unavailable"
      : null;

  let stopScopeSummary = "Clear";
  if (localStopActive && cloudStopActive) {
    stopScopeSummary = "Local Stop: ACTIVE | Cloud Stop: CONFIRMED";
  } else if (localStopActive && !cloudStopActive) {
    stopScopeSummary = "Local Stop: ACTIVE | Cloud Stop: UNCONFIRMED (offline)";
  } else if (!localStopActive && cloudStopActive) {
    stopScopeSummary = `Cloud Stop: CONFIRMED (${input.killSwitch})`;
  }

  let executionStatus = input.taskMeta?.status || hb?.state || "idle";
  if (heartbeatExpired) {
    executionStatus = stopActive
      ? "halted (heartbeat expired)"
      : "disconnected (heartbeat expired)";
  }

  const lastError = input.uiError || hb?.lastError || null;

  return {
    connected,
    heartbeatExpired,
    cloudStopActive,
    localStopActive,
    stopActive,
    primaryLabel,
    hotkeyLabel,
    hotkeyReason,
    stopScopeSummary,
    executionStatus,
    lastError,
  };
}

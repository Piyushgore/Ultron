export type ComputerTarget = "browser" | "desktop";

export type ComputerRiskTier = "low" | "medium" | "high";

export type ComputerSensitivity = "public" | "authenticated" | "restricted";

export type ComputerTaskStatus =
  | "pending_approval"
  | "preparing"
  | "aborted_enqueue"
  | "queued"
  | "leased"
  | "running"
  | "needs_approval"
  | "completed"
  | "failed"
  | "aborted"
  | "expired"
  | "outcome_unknown";

export type ComputerApprovalScope =
  | "autonomous_read"
  | "standard"
  | "explicit_high";

export type BrowserActionKind =
  | "browser.launch"
  | "browser.navigate"
  | "browser.click"
  | "browser.type"
  | "browser.scroll"
  | "browser.press"
  | "browser.wait"
  | "browser.extract"
  | "browser.extract_summary"
  | "browser.screenshot"
  | "browser.back"
  | "browser.forward"
  | "browser.close";

export type DesktopActionKind =
  | "desktop.launch_app"
  | "desktop.launch_allowed_app"
  | "desktop.focus_window"
  | "desktop.list_windows"
  | "desktop.get_active_window"
  | "desktop.click"
  | "desktop.double_click"
  | "desktop.type"
  | "desktop.type_text"
  | "desktop.hotkey"
  | "desktop.scroll"
  | "desktop.wait"
  | "desktop.screenshot";

export type ComputerActionKind = BrowserActionKind | DesktopActionKind;

export type PostconditionType =
  | "urlMatches"
  | "selectorVisible"
  | "textContains"
  | "activeWindowMatches"
  | "screenChanged";

export interface ActionPostcondition {
  type: PostconditionType;
  value: string;
}

export interface ComputerStep {
  index: number;
  kind: ComputerActionKind;
  targetUrl?: string;
  windowTitle?: string;
  recipient?: string;
  selector?: string;
  text?: string;
  keyCombo?: string;
  x?: number;
  y?: number;
  scrollAmount?: number;
  scrollDirection?: "up" | "down";
  waitMs?: number;
  appId?: string;
  includeWindowTitle?: boolean;
  postcondition?: ActionPostcondition;
}

export interface CanonicalApprovalPayload {
  v: 1;
  taskId: string;
  riskTier: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  target: ComputerTarget;
  expiresAt: number;
  steps: ComputerStep[];
}

export interface PendingProposalTokenClaims {
  v: 1;
  proposalId: string;
  issuedAt: number;
  expiresAt: number;
  target: ComputerTarget;
  riskTier: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  proposalHash: string;
}

export interface ComputerTaskMeta {
  taskId: string;
  status: ComputerTaskStatus;
  riskTier: ComputerRiskTier;
  sensitivity: ComputerSensitivity;
  target: ComputerTarget;
  createdAt: number;
  expiresAt: number;
  attempts: number;
  maxAttempts: number;
  leaseId: string;
  leaseExpiresAt: number;
  claimedBy: string;
  currentStepIndex: number;
  totalSteps: number;
  approvalHash: string;
  approvalScope: ComputerApprovalScope;
  approvedAt: number;
  abortCode: string;
  updatedAt: number;
  committed?: boolean;
  stopGen?: number;
}

export interface ApprovalSignatureEnvelope {
  v: 2;
  alg: "Ed25519";
  keyId: string;
  sig: string;
}

export interface ComputerTaskEncryptedPayload {
  summary: string;
  steps: ComputerStep[];
  approvalSignature: ApprovalSignatureEnvelope;
  /**
   * Legacy HMAC field — never accepted for execution; kept optional only so
   * legacy payloads can be explicitly detected and rejected.
   */
  approvalMac?: string;
}

export interface ComputerTaskRecord {
  meta: ComputerTaskMeta;
  payload: ComputerTaskEncryptedPayload;
}

export interface ComputerStepOutcome {
  stepIndex: number;
  kind: ComputerActionKind;
  verified: boolean;
  reason: string;
  observedOrigin?: string;
  redactedExcerpt?: string;
  screenshotRefused?: boolean;
  refusalReason?: string;
}

export interface AgentHeartbeatState {
  agentId: string;
  version?: string;
  lastSeenAt: number;
  state: "ready" | "busy" | "halted_local" | "halted_cloud" | "eco_standby";
  mode?: "idle" | "browser" | "desktop";
  currentTaskId?: string;
  localStopActive: boolean;
  stopReason?: string;
  hotkeyStatus?: "starting" | "armed" | "unavailable";
  lastError?: string;
  browserOpen: boolean;
  freeMemMb?: number;
}

export interface BudgetStatus {
  monthKey: string;
  estimatedTotalCommands: number;
  estimatedComputerCommands: number;
  existingTrafficBuffer: number;
  monthlyLimit: number;
  warningThreshold: number;
  failSafeThreshold: number;
  normalCeiling: number;
  rejectCeiling: number;
  emergencyStopCeiling: number;
  remainingHeadroom: number;
  warningActive: boolean;
  failSafeActive: boolean;
  reserveExhausted?: boolean;
  estimated: true;
  accountTotalIsEstimated: true;
  existingBufferMode: "static_estimate";
  accountingNote: string;
}

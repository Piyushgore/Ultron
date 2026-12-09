import type { ComputerProposal } from "@/lib/types";

export interface ComputerProposalUiState {
  submitting?: boolean;
  highRiskAck?: boolean;
  rejected?: boolean;
  expired?: boolean;
  error?: string | null;
}

export interface ComputerProposeSubmissionBody {
  target: ComputerProposal["target"];
  riskTier: ComputerProposal["riskTier"];
  sensitivity: ComputerProposal["sensitivity"];
  summary: string;
  steps: ComputerProposal["steps"];
  proposalToken: string;
  confirmed: true;
  confirmHighRisk?: true;
}

export function isComputerProposalExpired(
  proposal: Pick<ComputerProposal, "proposalExpiresAt">,
  nowMs = Date.now()
): boolean {
  return (
    typeof proposal.proposalExpiresAt === "number" &&
    Number.isFinite(proposal.proposalExpiresAt) &&
    nowMs > proposal.proposalExpiresAt
  );
}

export function buildComputerProposeRequestBody(params: {
  proposal: ComputerProposal;
  highRiskAck: boolean;
  nowMs?: number;
}):
  | { ok: true; body: ComputerProposeSubmissionBody }
  | { ok: false; error: string; markExpired?: boolean } {
  const { proposal, highRiskAck } = params;

  if (proposal.status !== "pending_approval") {
    return { ok: false, error: "This proposal is no longer pending approval." };
  }

  if (!proposal.proposalToken || !proposal.proposalToken.trim()) {
    return {
      ok: false,
      error: "Missing server proposal token. Request a fresh proposal.",
    };
  }

  if (isComputerProposalExpired(proposal, params.nowMs)) {
    return {
      ok: false,
      error: "This proposal has expired. Ask ULTRON to generate a new one.",
      markExpired: true,
    };
  }

  if (proposal.riskTier === "high" && !highRiskAck) {
    return {
      ok: false,
      error: "Confirm the explicit high-risk acknowledgement checkbox first.",
    };
  }

  const frozenSteps = proposal.steps.map((step) => ({
    ...step,
    ...(step.postcondition
      ? { postcondition: { ...step.postcondition } }
      : {}),
  }));

  const body: ComputerProposeSubmissionBody = {
    target: proposal.target,
    riskTier: proposal.riskTier,
    sensitivity: proposal.sensitivity,
    summary: proposal.summary,
    steps: frozenSteps,
    proposalToken: proposal.proposalToken,
    confirmed: true,
    ...(proposal.riskTier === "high" ? { confirmHighRisk: true as const } : {}),
  };

  return { ok: true, body };
}

export type ComputerApprovalResult =
  | { ok: true; taskId: string }
  | {
      ok: false;
      duplicateBlocked?: boolean;
      error: string;
      markExpired?: boolean;
      clearToken?: boolean;
    };

export async function submitComputerProposalApproval(params: {
  messageId: string;
  proposal: ComputerProposal;
  uiState?: ComputerProposalUiState;
  inFlightIds: Set<string>;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}): Promise<ComputerApprovalResult> {
  if (params.uiState?.rejected) {
    return { ok: false, error: "Proposal was already rejected." };
  }

  if (params.inFlightIds.has(params.messageId) || params.uiState?.submitting) {
    return {
      ok: false,
      duplicateBlocked: true,
      error: "Approval submission already in progress.",
    };
  }

  const built = buildComputerProposeRequestBody({
    proposal: params.proposal,
    highRiskAck: Boolean(params.uiState?.highRiskAck),
    nowMs: params.nowMs,
  });
  if (!built.ok) {
    return {
      ok: false,
      error: built.error,
      markExpired: built.markExpired,
    };
  }

  const fetchFn = params.fetchImpl || fetch;
  params.inFlightIds.add(params.messageId);

  try {
    const res = await fetchFn("/api/computer/propose", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(built.body),
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      taskId?: string;
      error?: string;
      code?: string;
    };

    if (!res.ok || data.ok !== true || typeof data.taskId !== "string" || !data.taskId) {
      const code = data.code || "";
      if (code === "PROPOSAL_TOKEN_EXPIRED") {
        return {
          ok: false,
          error: data.error || "Proposal expired before enqueue.",
          markExpired: true,
        };
      }
      if (code === "PROPOSAL_TOKEN_REPLAYED" || res.status === 409) {
        return {
          ok: false,
          error: data.error || "Proposal token was already used.",
          clearToken: true,
        };
      }
      if (res.status === 429 || code === "BUDGET_GUARD_ACTIVE") {
        return {
          ok: false,
          error:
            data.error ||
            "Computer queue paused by Redis budget guard (ecoStandby). Try later.",
        };
      }
      if (res.status === 503 || code === "COMPUTER_QUEUE_UNAVAILABLE") {
        return {
          ok: false,
          error:
            data.error ||
            "Computer queue is temporarily unavailable (Redis error).",
        };
      }
      return {
        ok: false,
        error: data.error || `Failed to queue computer task (HTTP ${res.status}).`,
      };
    }

    return { ok: true, taskId: data.taskId };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : "Network error submitting proposal.",
    };
  } finally {
    params.inFlightIds.delete(params.messageId);
  }
}

export interface ComputerTaskLiveStatus {
  found: boolean;
  status: ComputerProposal["status"];
  abortCode?: string;
  terminal: boolean;
}

export function mapTaskMetaStatusToProposalStatus(
  rawStatus: string | undefined
): ComputerProposal["status"] {
  switch (rawStatus) {
    case "queued":
      return "queued";
    case "leased":
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "aborted":
      return "aborted";
    case "expired":
      return "expired";
    case "outcome_unknown":
      return "outcome_unknown";
    default:
      return "queued";
  }
}

export async function fetchComputerTaskStatus(params: {
  taskId: string;
  fetchImpl?: typeof fetch;
}): Promise<ComputerTaskLiveStatus | null> {
  const fetchFn = params.fetchImpl || fetch;
  try {
    const res = await fetchFn(
      `/api/computer/status?taskId=${encodeURIComponent(params.taskId)}`,
      { cache: "no-store" }
    );
    if (!res.ok) {
      return null;
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      taskMeta?: {
        status?: string;
        abortCode?: string;
      } | null;
    };
    if (!data.ok || !data.taskMeta) {
      return null;
    }
    const status = mapTaskMetaStatusToProposalStatus(data.taskMeta.status);
    const terminal =
      status === "completed" ||
      status === "failed" ||
      status === "aborted" ||
      status === "expired" ||
      status === "outcome_unknown" ||
      status === "cancelled";
    return {
      found: true,
      status,
      ...(data.taskMeta.abortCode ? { abortCode: data.taskMeta.abortCode } : {}),
      terminal,
    };
  } catch {
    return null;
  }
}

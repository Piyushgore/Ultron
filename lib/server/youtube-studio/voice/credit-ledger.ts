import crypto from "node:crypto";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";

const CREDIT_LEDGER_VAULT_KEY = "yt_studio_elevenlabs_ledger_v1";
const MAX_LEDGER_HISTORY = 80;

export const MODEL_CREDIT_RATES_PER_CHAR: Record<string, number> = {
  eleven_v4: 1.0,
  eleven_multilingual_v2: 1.0,
  eleven_flash_v2_5: 0.5,
  eleven_turbo_v2_5: 0.5,
};

export interface CreditLedgerEntry {
  id: string;
  at: string;
  voiceId: string;
  modelId: string;
  charCount: number;
  estimatedCredits: number;
  status: "success" | "cached_reuse" | "failed";
  errorCode?: string;
}

export interface ElevenLabsCreditLedger {
  monthlyAllowance: number;
  safetyReserve: number;
  creditsConsumedByUltron: number;
  estimatedRemainingCredits: number;
  resetAtIso: string | null;
  lastSuccessfulGenerationAt: string | null;
  cachedAudioReuseCount: number;
  failedRequestCount: number;
  history: CreditLedgerEntry[];
  estimateDisclaimer: string;
}

export interface CreditLedgerDeps {
  read?: () => Promise<ElevenLabsCreditLedger | null>;
  write?: (ledger: ElevenLabsCreditLedger) => Promise<void>;
  now?: () => Date;
}

const defaultDeps: Required<Pick<CreditLedgerDeps, "read" | "write">> = {
  read: () =>
    readEncryptedVaultKey<ElevenLabsCreditLedger>(CREDIT_LEDGER_VAULT_KEY),
  write: async (ledger) => {
    await writeEncryptedVaultKey(CREDIT_LEDGER_VAULT_KEY, ledger);
  },
};

export function estimateModelCredits(charCount: number, modelId: string): number {
  const rate = MODEL_CREDIT_RATES_PER_CHAR[modelId] ?? 1.0;
  return Math.max(1, Math.ceil(Math.max(0, charCount) * rate));
}

export function createDefaultLedger(): ElevenLabsCreditLedger {
  return {
    monthlyAllowance: 10_000,
    safetyReserve: 1_000,
    creditsConsumedByUltron: 0,
    estimatedRemainingCredits: 10_000,
    resetAtIso: null,
    lastSuccessfulGenerationAt: null,
    cachedAudioReuseCount: 0,
    failedRequestCount: 0,
    history: [],
    estimateDisclaimer:
      "Local estimate of ULTRON YouTube narration usage only; confirm authoritative remaining credits in your ElevenLabs account.",
  };
}

export async function readCreditLedger(
  deps: CreditLedgerDeps = {}
): Promise<ElevenLabsCreditLedger> {
  const stored = await (deps.read ?? defaultDeps.read)().catch(() => null);
  if (!stored || typeof stored !== "object") {
    return createDefaultLedger();
  }
  const allowance =
    typeof stored.monthlyAllowance === "number" && stored.monthlyAllowance > 0
      ? stored.monthlyAllowance
      : 10_000;
  const consumed = Math.max(0, Number(stored.creditsConsumedByUltron || 0));
  return {
    ...createDefaultLedger(),
    ...stored,
    monthlyAllowance: allowance,
    creditsConsumedByUltron: consumed,
    estimatedRemainingCredits: Math.max(0, allowance - consumed),
    history: Array.isArray(stored.history)
      ? stored.history.slice(0, MAX_LEDGER_HISTORY)
      : [],
  };
}

export async function syncLedgerAccountMetadata(
  params: {
    characterLimit?: number;
    resetUnixSeconds?: number | null;
  },
  deps: CreditLedgerDeps = {}
): Promise<ElevenLabsCreditLedger> {
  const ledger = await readCreditLedger(deps);
  const allowance =
    typeof params.characterLimit === "number" && params.characterLimit > 0
      ? params.characterLimit
      : ledger.monthlyAllowance;
  const resetAtIso =
    typeof params.resetUnixSeconds === "number" && params.resetUnixSeconds > 0
      ? new Date(params.resetUnixSeconds * 1000).toISOString()
      : ledger.resetAtIso;

  const updated: ElevenLabsCreditLedger = {
    ...ledger,
    monthlyAllowance: allowance,
    estimatedRemainingCredits: Math.max(
      0,
      allowance - ledger.creditsConsumedByUltron
    ),
    resetAtIso,
  };
  await (deps.write ?? defaultDeps.write)(updated);
  return updated;
}

export function evaluateCreditBudget(params: {
  charCount: number;
  modelId: string;
  ledger: ElevenLabsCreditLedger;
  allowReserveOverride?: boolean;
}): {
  allowed: boolean;
  warningLevel: "none" | "warn_75" | "warn_90";
  requiresReserveConfirmation: boolean;
  estimatedCost: number;
  remainingAfter: number;
  code?: string;
  reason?: string;
} {
  const estimatedCost = estimateModelCredits(params.charCount, params.modelId);
  const remainingBefore = params.ledger.estimatedRemainingCredits;
  const remainingAfter = Math.max(0, remainingBefore - estimatedCost);
  const consumedPct =
    params.ledger.monthlyAllowance > 0
      ? ((params.ledger.creditsConsumedByUltron + estimatedCost) /
          params.ledger.monthlyAllowance) *
        100
      : 100;

  const warningLevel: "none" | "warn_75" | "warn_90" =
    consumedPct >= 90 ? "warn_90" : consumedPct >= 75 ? "warn_75" : "none";

  if (remainingBefore < estimatedCost) {
    return {
      allowed: false,
      warningLevel: "warn_90",
      requiresReserveConfirmation: false,
      estimatedCost,
      remainingAfter: 0,
      code: "NARRATION_CREDITS_INSUFFICIENT",
      reason:
        "Your estimated remaining ElevenLabs credits are insufficient for this narration. The job has been paused.",
    };
  }

  if (
    remainingAfter < params.ledger.safetyReserve &&
    !params.allowReserveOverride
  ) {
    return {
      allowed: false,
      warningLevel: "warn_90",
      requiresReserveConfirmation: true,
      estimatedCost,
      remainingAfter,
      code: "NARRATION_CREDITS_INSUFFICIENT",
      reason: `Generating this narration (${estimatedCost} est. credits) would dip into your ${params.ledger.safetyReserve}-credit safety reserve. Confirm reserve usage or switch to a shorter script.`,
    };
  }

  return {
    allowed: true,
    warningLevel,
    requiresReserveConfirmation: false,
    estimatedCost,
    remainingAfter,
  };
}

export async function recordLedgerEvent(
  event: {
    voiceId: string;
    modelId: string;
    charCount: number;
    status: "success" | "cached_reuse" | "failed";
    errorCode?: string;
  },
  deps: CreditLedgerDeps = {}
): Promise<ElevenLabsCreditLedger> {
  const ledger = await readCreditLedger(deps);
  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  const estimatedCredits =
    event.status === "success"
      ? estimateModelCredits(event.charCount, event.modelId)
      : 0;

  const entry: CreditLedgerEntry = {
    id: `el-${crypto.randomUUID().slice(0, 8)}`,
    at: nowIso,
    voiceId: event.voiceId,
    modelId: event.modelId,
    charCount: event.charCount,
    estimatedCredits,
    status: event.status,
    errorCode: event.errorCode,
  };

  const consumed = ledger.creditsConsumedByUltron + estimatedCredits;
  const next: ElevenLabsCreditLedger = {
    ...ledger,
    creditsConsumedByUltron: consumed,
    estimatedRemainingCredits: Math.max(0, ledger.monthlyAllowance - consumed),
    lastSuccessfulGenerationAt:
      event.status === "success" ? nowIso : ledger.lastSuccessfulGenerationAt,
    cachedAudioReuseCount:
      ledger.cachedAudioReuseCount + (event.status === "cached_reuse" ? 1 : 0),
    failedRequestCount:
      ledger.failedRequestCount + (event.status === "failed" ? 1 : 0),
    history: [entry, ...ledger.history].slice(0, MAX_LEDGER_HISTORY),
  };

  await (deps.write ?? defaultDeps.write)(next);
  return next;
}

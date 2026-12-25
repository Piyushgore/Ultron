import { getElevenLabsConfig } from "@/lib/env";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import {
  estimateModelCredits,
  recordLedgerEvent,
  type CreditLedgerDeps,
} from "./credit-ledger";

const VOICE_VERIFICATIONS_VAULT_KEY = "yt_studio_voice_verifications_v1";

export type VoiceEligibilityStatus =
  | "FREE_API_VERIFIED"
  | "PAID_PLAN_REQUIRED"
  | "API_ACCESS_DENIED"
  | "CREDIT_LIMIT_REACHED"
  | "UNVERIFIED"
  | "TEMPORARY_ERROR";

export interface VoiceVerificationRecord {
  voiceId: string;
  status: VoiceEligibilityStatus;
  reason: string;
  verifiedAt: string;
  modelId: string;
}

export interface DiscoveredElevenLabsVoice {
  voiceId: string;
  name: string;
  category: string;
  language?: string;
  accent?: string;
  description?: string;
  eligibilityStatus: VoiceEligibilityStatus;
  statusLabel: string;
  statusReason: string;
  estimatedCostPer1kChars: number;
  verifiedAt?: string;
}

export interface VoiceEligibilityDeps {
  apiKey?: string | null;
  fetchFn?: typeof fetch;
  readVerifications?: () => Promise<Record<string, VoiceVerificationRecord> | null>;
  writeVerifications?: (
    map: Record<string, VoiceVerificationRecord>
  ) => Promise<void>;
  ledgerDeps?: CreditLedgerDeps;
  now?: () => Date;
}

const defaultDeps: Required<
  Pick<VoiceEligibilityDeps, "readVerifications" | "writeVerifications">
> = {
  readVerifications: () =>
    readEncryptedVaultKey<Record<string, VoiceVerificationRecord>>(
      VOICE_VERIFICATIONS_VAULT_KEY
    ),
  writeVerifications: async (map) => {
    await writeEncryptedVaultKey(VOICE_VERIFICATIONS_VAULT_KEY, map);
  },
};

export function formatEligibilityLabel(status: VoiceEligibilityStatus): string {
  switch (status) {
    case "FREE_API_VERIFIED":
      return "Free API verified";
    case "PAID_PLAN_REQUIRED":
      return "Paid plan required";
    case "API_ACCESS_DENIED":
      return "API access denied";
    case "CREDIT_LIMIT_REACHED":
      return "Credit limit reached";
    case "TEMPORARY_ERROR":
      return "Temporarily unavailable";
    case "UNVERIFIED":
    default:
      return "Verification required";
  }
}

export async function readVoiceVerifications(
  deps: VoiceEligibilityDeps = {}
): Promise<Record<string, VoiceVerificationRecord>> {
  const map = await (
    deps.readVerifications ?? defaultDeps.readVerifications
  )().catch(() => null);
  return map && typeof map === "object" ? map : {};
}

export async function discoverAccountVoices(
  deps: VoiceEligibilityDeps = {}
): Promise<{ voices: DiscoveredElevenLabsVoice[]; error?: string }> {
  const apiKey = deps.apiKey ?? getElevenLabsConfig().apiKey;
  if (!apiKey) {
    return {
      voices: [],
      error: "ELEVENLABS_API_KEY is not configured on the server.",
    };
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const saved = await readVoiceVerifications(deps);

  const res = await fetchFn("https://api.elevenlabs.io/v1/voices", {
    method: "GET",
    headers: { "xi-api-key": apiKey },
    cache: "no-store",
  }).catch(() => null);

  if (!res || !res.ok) {
    const status = res?.status ?? 503;
    return {
      voices: [],
      error:
        status === 401 || status === 403
          ? "ElevenLabs API key is unauthorized or missing voices_read permission."
          : `Unable to retrieve ElevenLabs voices (HTTP ${status}).`,
    };
  }

  const payload = (await res.json().catch(() => ({}))) as {
    voices?: Array<{
      voice_id?: string;
      name?: string;
      category?: string;
      description?: string;
      labels?: { language?: string; accent?: string };
    }>;
  };

  const discovered: DiscoveredElevenLabsVoice[] = [];
  for (const v of payload.voices || []) {
    const voiceId = String(v.voice_id || "").trim();
    if (!voiceId) continue;
    const category = String(v.category || "unknown").toLowerCase();
    const cached = saved[voiceId];

    // Exclude / flag Voice Library & professional voices as Paid plan required unless explicitly verified
    const isLibraryOrPaidCategory =
      category === "library" || category === "professional";

    let eligibilityStatus: VoiceEligibilityStatus = cached?.status || "UNVERIFIED";
    let statusReason =
      cached?.reason ||
      "Metadata retrieved only. Click 'Test Voice' to verify API audio generation.";

    if (!cached && isLibraryOrPaidCategory) {
      eligibilityStatus = "PAID_PLAN_REQUIRED";
      statusReason =
        "Voice Library / professional voices are not eligible for Free-tier API synthesis.";
    }

    discovered.push({
      voiceId,
      name: String(v.name || voiceId),
      category,
      language: v.labels?.language,
      accent: v.labels?.accent,
      description: v.description,
      eligibilityStatus,
      statusLabel: formatEligibilityLabel(eligibilityStatus),
      statusReason,
      estimatedCostPer1kChars: estimateModelCredits(1000, "eleven_v4"),
      verifiedAt: cached?.verifiedAt,
    });
  }

  // Prioritize verified & premade voices first
  discovered.sort((a, b) => {
    const rank = (x: DiscoveredElevenLabsVoice) =>
      x.eligibilityStatus === "FREE_API_VERIFIED"
        ? 0
        : x.category === "premade"
          ? 1
          : x.eligibilityStatus === "UNVERIFIED"
            ? 2
            : 3;
    return rank(a) - rank(b);
  });

  return { voices: discovered };
}

export async function testElevenLabsVoice(params: {
  voiceId: string;
  sampleText?: string;
  modelId?: string;
  deps?: VoiceEligibilityDeps;
}): Promise<{
  voiceId: string;
  eligibilityStatus: VoiceEligibilityStatus;
  statusLabel: string;
  reason: string;
  audioBase64?: string;
  contentType?: string;
}> {
  const deps = params.deps ?? {};
  const apiKey = deps.apiKey ?? getElevenLabsConfig().apiKey;
  const cleanId = params.voiceId.trim();
  const modelId = params.modelId || "eleven_v4";
  const nowIso = (deps.now ?? (() => new Date()))().toISOString();

  if (!apiKey) {
    return {
      voiceId: cleanId,
      eligibilityStatus: "API_ACCESS_DENIED",
      statusLabel: formatEligibilityLabel("API_ACCESS_DENIED"),
      reason: "ELEVENLABS_API_KEY is not configured.",
    };
  }

  const verifications = await readVoiceVerifications(deps);
  const existing = verifications[cleanId];
  if (existing?.status === "PAID_PLAN_REQUIRED") {
    return {
      voiceId: cleanId,
      eligibilityStatus: "PAID_PLAN_REQUIRED",
      statusLabel: formatEligibilityLabel("PAID_PLAN_REQUIRED"),
      reason:
        "This voice is available in the ElevenLabs website but cannot be used through your current Free-tier API access. Choose another verified voice.",
    };
  }

  const text = (
    params.sampleText ||
    "Namaste, ULTRON voice verification test. Systems standing by."
  )
    .trim()
    .slice(0, 140);

  const fetchFn = deps.fetchFn ?? fetch;
  const res = await fetchFn(
    `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(cleanId)}`,
    {
      method: "POST",
      headers: {
        "xi-api-key": apiKey,
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: JSON.stringify({
        text,
        model_id: modelId,
        voice_settings: {
          stability: 0.48,
          similarity_boost: 0.78,
          style: 0.35,
          use_speaker_boost: true,
        },
      }),
    }
  );

  const saveRecord = async (status: VoiceEligibilityStatus, reason: string) => {
    const next = {
      ...verifications,
      [cleanId]: { voiceId: cleanId, status, reason, verifiedAt: nowIso, modelId },
    };
    await (deps.writeVerifications ?? defaultDeps.writeVerifications)(next).catch(
      () => {}
    );
  };

  if (res.ok) {
    const bytes = Buffer.from(await res.arrayBuffer());
    const reason = "Passed live ElevenLabs TTS API verification.";
    await saveRecord("FREE_API_VERIFIED", reason);
    await recordLedgerEvent(
      {
        voiceId: cleanId,
        modelId,
        charCount: text.length,
        status: "success",
      },
      deps.ledgerDeps
    ).catch(() => {});

    return {
      voiceId: cleanId,
      eligibilityStatus: "FREE_API_VERIFIED",
      statusLabel: formatEligibilityLabel("FREE_API_VERIFIED"),
      reason,
      audioBase64: bytes.toString("base64"),
      contentType: res.headers.get("content-type") || "audio/mpeg",
    };
  }

  const bodyText = await res.text().catch(() => "");
  const lower = bodyText.toLowerCase();

  let status: VoiceEligibilityStatus = "TEMPORARY_ERROR";
  let reason = `ElevenLabs verification returned HTTP ${res.status}.`;
  let errCode = "NARRATION_PROVIDER_UNAVAILABLE";

  if (
    res.status === 402 ||
    lower.includes("paid_plan_required") ||
    lower.includes("library voices")
  ) {
    status = "PAID_PLAN_REQUIRED";
    errCode = "VOICE_PAID_PLAN_REQUIRED";
    reason =
      "This voice is available in the ElevenLabs website but cannot be used through your current Free-tier API access. Choose another verified voice.";
  } else if (res.status === 401) {
    status = "API_ACCESS_DENIED";
    errCode = "API_ACCESS_DENIED";
    reason = "ElevenLabs API key authentication failed (401).";
  } else if (res.status === 403) {
    status = lower.includes("paid") || lower.includes("feature_not_available")
      ? "PAID_PLAN_REQUIRED"
      : "API_ACCESS_DENIED";
    errCode =
      status === "PAID_PLAN_REQUIRED"
        ? "VOICE_PAID_PLAN_REQUIRED"
        : "API_ACCESS_DENIED";
    reason =
      status === "PAID_PLAN_REQUIRED"
        ? "This voice requires a paid ElevenLabs plan (403)."
        : "ElevenLabs API key lacks permission for this voice (403).";
  } else if (res.status === 429) {
    const isQuota =
      lower.includes("quota_exceeded") ||
      lower.includes("quota exceeded") ||
      lower.includes("insufficient_credits");
    status = isQuota ? "CREDIT_LIMIT_REACHED" : "TEMPORARY_ERROR";
    errCode = isQuota ? "NARRATION_CREDITS_INSUFFICIENT" : "ELEVENLABS_RATE_LIMITED";
    reason = isQuota
      ? "ElevenLabs credit limit reached (429)."
      : "ElevenLabs rate limit reached (429). Wait before retrying.";
  }

  await saveRecord(status, reason);
  await recordLedgerEvent(
    {
      voiceId: cleanId,
      modelId,
      charCount: text.length,
      status: "failed",
      errorCode: errCode,
    },
    deps.ledgerDeps
  ).catch(() => {});

  return {
    voiceId: cleanId,
    eligibilityStatus: status,
    statusLabel: formatEligibilityLabel(status),
    reason,
  };
}

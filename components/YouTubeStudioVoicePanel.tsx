"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Loader2, Mic, Sparkles, Volume2 } from "lucide-react";

interface VoicePreview {
  generatedVoiceId: string;
  audioBase64: string;
  mediaType: string;
  durationSecs: number | null;
}

interface StudioProviderStatus {
  provider:
    | "elevenlabs"
    | "kokoro_cloud"
    | "piper_cloud"
    | "kokoro_local"
    | "piper_local"
    | "browser_native";
  label: string;
  availableOnAppHost: boolean;
  availableOnCloudWorker: boolean;
  supportedLanguages: string[];
  licensingNotice: string;
  commercialAllowed: boolean;
  reason?: string;
  voices: Array<{ id: string; label: string; description: string }>;
}

interface StudioNarrationSettings {
  defaultProvider:
    | "elevenlabs"
    | "kokoro_cloud"
    | "piper_cloud"
    | "kokoro_local"
    | "piper_local";
  voiceByProvider: {
    elevenlabs: string;
    kokoro_cloud: string;
    piper_cloud: string;
    kokoro_local: string;
    piper_local: string;
  };
  preferredLanguage: "hindi" | "english" | "hinglish";
  updatedAt: string;
}

interface DiscoveredVoiceCard {
  voiceId: string;
  name: string;
  category: string;
  language?: string;
  accent?: string;
  description?: string;
  eligibilityStatus:
    | "FREE_API_VERIFIED"
    | "PAID_PLAN_REQUIRED"
    | "API_ACCESS_DENIED"
    | "CREDIT_LIMIT_REACHED"
    | "UNVERIFIED"
    | "TEMPORARY_ERROR";
  statusLabel: string;
  statusReason: string;
  estimatedCostPer1kChars: number;
}

interface CreditLedgerSummary {
  monthlyAllowance: number;
  safetyReserve: number;
  creditsConsumedByUltron: number;
  estimatedRemainingCredits: number;
  resetAtIso: string | null;
  cachedAudioReuseCount: number;
  failedRequestCount: number;
  estimateDisclaimer: string;
}

interface VoiceStatusResponse {
  entitlement: {
    available: boolean;
    reason?: string;
    tier?: string;
    remainingCharacters?: number;
  };
  selectedVoice: {
    voiceId: string;
    voiceName: string;
    modelId: string;
    planTier: string;
    estimatedCharsUsed: number;
  } | null;
  defaultDescription: string;
  defaultSampleText: string;
  licensingNotice: string;
  voiceDesignStatus?: {
    available: boolean;
    code?: string;
    reason?: string;
    checkedAt?: string;
  };
  discoveredVoices?: DiscoveredVoiceCard[];
  creditLedger?: CreditLedgerSummary | null;
  complianceStatus?: {
    apiAccess: "verified" | "unavailable" | "unverified";
    creditAvailability: "sufficient" | "insufficient" | "unknown";
    commercialUsage: "licensed" | "not_licensed" | "unverified";
  };
  narrationSettings?: StudioNarrationSettings;
  providerStatuses?: StudioProviderStatus[];
  representativeScripts?: Record<"hindi" | "english" | "hinglish", string>;
}

export function YouTubeStudioVoicePanel() {
  const [status, setStatus] = useState<VoiceStatusResponse | null>(null);
  const [previews, setPreviews] = useState<VoicePreview[]>([]);
  const [testAudioUrl, setTestAudioUrl] = useState<string | null>(null);
  const [manualVoiceId, setManualVoiceId] = useState("");
  const [manualVoiceName, setManualVoiceName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch("/api/youtube-studio/voice", { cache: "no-store" });
      if (res.ok) {
        setStatus((await res.json()) as VoiceStatusResponse);
      }
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/youtube-studio/voice", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setStatus(data as VoiceStatusResponse);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleDesignPreviews = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "design_previews" }),
      });
      const data = await res.json();
      if (data.status) {
        setStatus(data.status as VoiceStatusResponse);
      }
      if (!res.ok) {
        throw new Error(data.error || "Voice Design failed.");
      }
      setPreviews(data.previews || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Voice Design failed.");
    } finally {
      setBusy(false);
    }
  };

  const handleTestVoiceCard = async (voiceId: string) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_voice", voiceId }),
      });
      const data = await res.json();
      if (data.status) setStatus(data.status as VoiceStatusResponse);
      if (!res.ok) {
        throw new Error(data.error || "Voice verification failed.");
      }
      if (data.testResult?.audioBase64) {
        setTestAudioUrl(
          `data:${data.testResult.contentType || "audio/mpeg"};base64,${data.testResult.audioBase64}`
        );
      } else if (data.testResult?.reason) {
        setError(data.testResult.reason);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Voice verification failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSelectExistingVoice = async (voiceId: string, voiceName?: string) => {
    const cleanId = voiceId.trim();
    if (!cleanId) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "select_existing_voice",
          voiceId: cleanId,
          voiceName: voiceName?.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save ElevenLabs voice ID.");
      }
      if (data.status) setStatus(data.status as VoiceStatusResponse);
      setManualVoiceId("");
      setManualVoiceName("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save ElevenLabs voice ID."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSelectVoice = async (generatedVoiceId: string, index: number) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "select_voice",
          generatedVoiceId,
          voiceName: `ULTRON Hindi Narrator #${index + 1}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save narrator voice.");
      }
      if (data.status) setStatus(data.status as VoiceStatusResponse);
      setPreviews([]);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save narrator voice."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleSaveNarrationSettings = async (patch: {
    defaultProvider?:
      | "elevenlabs"
      | "kokoro_cloud"
      | "piper_cloud"
      | "kokoro_local"
      | "piper_local";
    voiceId?: string;
    preferredLanguage?: "hindi" | "english" | "hinglish";
  }) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_narration_settings", ...patch }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to save Studio narration settings.");
      }
      setStatus((prev) =>
        prev
          ? {
              ...prev,
              narrationSettings: data.narrationSettings,
              providerStatuses: data.providerStatuses ?? prev.providerStatuses,
            }
          : prev
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to save Studio narration settings."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleAuditionProvider = async () => {
    const activeProvider =
      status?.narrationSettings?.defaultProvider || "elevenlabs";
    const activeLang = status?.narrationSettings?.preferredLanguage || "hindi";
    const activeVoice =
      status?.narrationSettings?.voiceByProvider?.[activeProvider];
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "audition_provider",
          provider: activeProvider,
          voiceId: activeVoice,
          language: activeLang,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Studio narration audition failed.");
      }
      setTestAudioUrl(
        `data:${data.mediaType || "audio/mpeg"};base64,${data.audioBase64}`
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Studio narration audition failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const handleTestPronunciation = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/voice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test_pronunciation" }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Pronunciation test failed.");
      }
      setTestAudioUrl(`data:${data.contentType || "audio/mpeg"};base64,${data.audioBase64}`);
      await loadStatus();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Pronunciation test failed."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-2xl border border-[#00e5ff]/25 bg-[#07080f] p-4 font-mono space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Mic className="h-4 w-4 text-[#00e5ff]" />
            <span>ELEVENLABS HINDI VIDEO NARRATOR (VIDEO ONLY)</span>
          </h2>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Exclusive video narration via ElevenLabs Voice Design (`eleven_v4`). Personal assistant voice remains unchanged.
          </p>
        </div>

        <span
          className={`rounded-full border px-2.5 py-0.5 text-[10px] ${
            status?.entitlement.available
              ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
              : "border-amber-400/40 bg-amber-400/10 text-amber-300"
          }`}
        >
          {status?.entitlement.available
            ? typeof status.entitlement.remainingCharacters === "number"
              ? `Connected (${status.entitlement.remainingCharacters.toLocaleString()} chars left)`
              : "Connected (Quota est. tracked)"
            : status?.entitlement.reason || "Checking ElevenLabs..."}
        </span>
      </div>

      {status?.narrationSettings && status?.providerStatuses && (
        <div className="rounded-xl border border-white/10 bg-black/45 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-white">
              YOUTUBE STUDIO NARRATION DEFAULT (INDEPENDENT OF ASSISTANT)
            </span>
            <span className="text-[10px] text-zinc-400">
              No automatic fallback &bull; Pauses on failure
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-zinc-400">Default Narration Provider</span>
              <select
                disabled={busy}
                value={status.narrationSettings.defaultProvider}
                onChange={(e) =>
                  void handleSaveNarrationSettings({
                    defaultProvider: e.target.value as
                      | "elevenlabs"
                      | "kokoro_cloud"
                      | "piper_cloud"
                      | "kokoro_local"
                      | "piper_local",
                  })
                }
                className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1.5 text-xs text-zinc-200"
              >
                {status.providerStatuses
                  .filter((p) => p.provider !== "browser_native")
                  .map((p) => (
                    <option key={p.provider} value={p.provider}>
                      {p.label} {p.availableOnCloudWorker ? "(Cloud Ready)" : p.availableOnAppHost ? "(Local Host Only)" : "(Unavailable)"}
                    </option>
                  ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-zinc-400">Provider Voice</span>
              <select
                disabled={busy}
                value={
                  status.narrationSettings.voiceByProvider[
                    status.narrationSettings.defaultProvider
                  ] || ""
                }
                onChange={(e) =>
                  void handleSaveNarrationSettings({ voiceId: e.target.value })
                }
                className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1.5 text-xs text-zinc-200"
              >
                {(
                  status.providerStatuses.find(
                    (p) => p.provider === status.narrationSettings?.defaultProvider
                  )?.voices || []
                ).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[10px] text-zinc-400">Preferred Language</span>
              <select
                disabled={busy}
                value={status.narrationSettings.preferredLanguage}
                onChange={(e) =>
                  void handleSaveNarrationSettings({
                    preferredLanguage: e.target.value as
                      | "hindi"
                      | "english"
                      | "hinglish",
                  })
                }
                className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1.5 text-xs text-zinc-200"
              >
                <option value="hindi">Hindi (Devanagari)</option>
                <option value="hinglish">Hinglish (Conversational)</option>
                <option value="english">English</option>
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[10px] text-zinc-400">
              {status.providerStatuses.find(
                (p) => p.provider === status.narrationSettings?.defaultProvider
              )?.reason ||
                status.providerStatuses.find(
                  (p) => p.provider === status.narrationSettings?.defaultProvider
                )?.licensingNotice}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleAuditionProvider()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[#00e5ff]/40 bg-[#00e5ff]/15 px-3 py-1 text-[11px] text-[#00e5ff] hover:bg-[#00e5ff]/25 cursor-pointer disabled:opacity-40"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>Audition {status.narrationSettings.preferredLanguage.toUpperCase()}</span>
            </button>
          </div>
        </div>
      )}

      {status?.complianceStatus && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
          <div className="rounded-lg border border-white/10 bg-black/40 px-3 py-2">
            <span className="text-zinc-400">API access: </span>
            <span
              className={
                status.complianceStatus.apiAccess === "verified"
                  ? "text-emerald-300"
                  : "text-amber-300"
              }
            >
              {status.complianceStatus.apiAccess}
            </span>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/40 px-3 py-2">
            <span className="text-zinc-400">Credit availability: </span>
            <span
              className={
                status.complianceStatus.creditAvailability === "sufficient"
                  ? "text-emerald-300"
                  : "text-amber-300"
              }
            >
              {status.complianceStatus.creditAvailability}
            </span>
          </div>
          <div className="rounded-lg border border-white/10 bg-black/40 px-3 py-2">
            <span className="text-zinc-400">Commercial usage: </span>
            <span className="text-amber-300">
              {status.complianceStatus.commercialUsage}
            </span>
          </div>
        </div>
      )}

      {status?.creditLedger && (
        <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-1 text-[11px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-white">
              ElevenLabs Free-Tier Credit Ledger (Est.)
            </span>
            <span className="text-[#00e5ff]">
              Est. Remaining: {status.creditLedger.estimatedRemainingCredits.toLocaleString()} /{" "}
              {status.creditLedger.monthlyAllowance.toLocaleString()} (Reserve:{" "}
              {status.creditLedger.safetyReserve.toLocaleString()})
            </span>
          </div>
          <div className="text-[10px] text-zinc-400">
            ULTRON consumed: {status.creditLedger.creditsConsumedByUltron.toLocaleString()} &bull; Cached reuses:{" "}
            {status.creditLedger.cachedAudioReuseCount} &bull; Failed:{" "}
            {status.creditLedger.failedRequestCount}
            {status.creditLedger.resetAtIso
              ? ` • Reset: ${status.creditLedger.resetAtIso.slice(0, 10)}`
              : ""}
          </div>
          <div className="text-[10px] text-amber-200/80">
            {status.creditLedger.estimateDisclaimer}
          </div>
        </div>
      )}

      {status?.discoveredVoices && status.discoveredVoices.length > 0 && (
        <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-2">
          <div className="text-[11px] font-semibold text-white">
            Discovered Account Voices (Explicit Test Required Before Selection)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {status.discoveredVoices.slice(0, 8).map((dv) => (
              <div
                key={dv.voiceId}
                className="rounded-lg border border-white/10 bg-[#090910] p-2.5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-white">{dv.name}</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] ${
                      dv.eligibilityStatus === "FREE_API_VERIFIED"
                        ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                        : dv.eligibilityStatus === "PAID_PLAN_REQUIRED"
                          ? "border-rose-400/40 bg-rose-400/10 text-rose-300"
                          : "border-amber-400/40 bg-amber-400/10 text-amber-300"
                    }`}
                  >
                    {dv.statusLabel}
                  </span>
                </div>
                <div className="text-[10px] text-zinc-400">
                  ID: {dv.voiceId} &bull; {dv.category}
                  {dv.language ? ` • ${dv.language}` : ""}
                  {dv.accent ? ` (${dv.accent})` : ""} &bull; ~{dv.estimatedCostPer1kChars} cr/1k chars
                </div>
                <div className="text-[10px] text-zinc-300">{dv.statusReason}</div>
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    disabled={busy || dv.eligibilityStatus === "PAID_PLAN_REQUIRED"}
                    onClick={() => void handleTestVoiceCard(dv.voiceId)}
                    className="rounded border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2.5 py-1 text-[10px] text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer disabled:opacity-40"
                  >
                    Test Voice
                  </button>
                  <button
                    type="button"
                    disabled={busy || dv.eligibilityStatus !== "FREE_API_VERIFIED"}
                    onClick={() =>
                      void handleSelectExistingVoice(dv.voiceId, dv.name)
                    }
                    className="rounded border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-1 text-[10px] text-emerald-200 hover:bg-emerald-400/20 cursor-pointer disabled:opacity-40"
                  >
                    Select Voice
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {status?.licensingNotice && (
        <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
          {status.licensingNotice}
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-200">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/40 p-3">
        <div>
          {status?.selectedVoice ? (
            <div className="space-y-0.5">
              <div className="text-emerald-300 font-semibold flex items-center gap-1.5">
                <CheckCircle2 className="h-3.5 w-3.5" />
                <span>Selected: {status.selectedVoice.voiceName}</span>
              </div>
              <div className="text-[10px] text-zinc-400">
                Voice ID: {status.selectedVoice.voiceId} &bull; Model:{" "}
                {status.selectedVoice.modelId} &bull; Locally tracked chars:{" "}
                {status.selectedVoice.estimatedCharsUsed.toLocaleString()}
              </div>
            </div>
            ) : (
            <div className="text-amber-200">
              {status?.voiceDesignStatus?.available === false
                ? "Voice Design is unavailable on the Free plan. Enter or select an existing accessible ElevenLabs voice ID below."
                : "No Hindi narrator voice selected yet. Generate 3 Voice Design previews or select an existing accessible voice ID."}
            </div>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy || status?.voiceDesignStatus?.available === false}
            onClick={() => void handleDesignPreviews()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#00e5ff]/40 bg-[#00e5ff]/15 px-3 py-1.5 text-[11px] text-[#00e5ff] hover:bg-[#00e5ff]/25 cursor-pointer disabled:opacity-40"
          >
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            <span>
              {status?.voiceDesignStatus?.available === false
                ? "Voice Design Unavailable (Paid Plan Required)"
                : "Design 3 Hindi Voice Previews"}
            </span>
          </button>

          {status?.selectedVoice && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleTestPronunciation()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-[11px] text-zinc-200 hover:bg-white/10 cursor-pointer disabled:opacity-40"
            >
              <Volume2 className="h-3.5 w-3.5" />
              <span>Test Hindi Pronunciation</span>
            </button>
          )}
        </div>
      </div>

      {status?.voiceDesignStatus?.available === false && (
        <div className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-200">
          {status.voiceDesignStatus.reason ||
            "ElevenLabs Voice Design requires a paid plan (403 feature_not_available). Existing accessible voices on your account continue to work normally."}
        </div>
      )}

      <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-2">
        <div className="text-[11px] font-semibold text-white">
          Select Existing Accessible ElevenLabs Voice ID
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={manualVoiceId}
            onChange={(e) => setManualVoiceId(e.target.value)}
            placeholder="Paste accessible ElevenLabs voice_id (e.g. nPczCjzI2devNBz1zQrb)"
            className="flex-1 min-w-[220px] rounded-lg border border-white/15 bg-[#090910] px-2.5 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500"
          />
          <input
            type="text"
            value={manualVoiceName}
            onChange={(e) => setManualVoiceName(e.target.value)}
            placeholder="Label (optional)"
            className="w-44 rounded-lg border border-white/15 bg-[#090910] px-2.5 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500"
          />
          <button
            type="button"
            disabled={busy || !manualVoiceId.trim()}
            onClick={() =>
              void handleSelectExistingVoice(manualVoiceId, manualVoiceName)
            }
            className="rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-3 py-1.5 text-[11px] text-emerald-200 hover:bg-emerald-400/25 cursor-pointer disabled:opacity-40"
          >
            Save Voice ID
          </button>
        </div>
      </div>

      {testAudioUrl && (
        <div className="rounded-lg border border-white/10 bg-black/50 p-2.5 flex items-center gap-3">
          <span className="text-[11px] text-zinc-300">Pronunciation Test:</span>
          <audio controls src={testAudioUrl} className="h-8 flex-1" />
        </div>
      )}

      {previews.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {previews.map((p, idx) => (
            <div
              key={p.generatedVoiceId}
              className="rounded-xl border border-white/15 bg-black/50 p-3 space-y-2"
            >
              <div className="font-semibold text-white">
                Candidate #{idx + 1}
              </div>
              <audio
                controls
                src={`data:${p.mediaType};base64,${p.audioBase64}`}
                className="w-full h-8"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSelectVoice(p.generatedVoiceId, idx)}
                className="w-full rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-2.5 py-1 text-[11px] text-emerald-200 hover:bg-emerald-400/25 cursor-pointer disabled:opacity-40"
              >
                Select This Voice
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

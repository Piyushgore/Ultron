import { getElevenLabsConfig } from "@/lib/env";

export async function checkElevenLabsEntitlement(
  fetchFn: typeof fetch = fetch,
  config: { apiKey?: string | null; voiceId?: string | null } = getElevenLabsConfig()
) {
  const { apiKey, voiceId } = config;
  if (!apiKey) {
    return {
      available: false,
      provider: "elevenlabs" as const,
      reason: "ELEVENLABS_API_KEY is not configured.",
    };
  }

  const subRes = await fetchFn("https://api.elevenlabs.io/v1/user/subscription", {
    headers: { "xi-api-key": apiKey },
    cache: "no-store",
  });

  if (!subRes.ok) {
    const subText = await subRes.text().catch(() => "");
    if (subRes.status === 401 && subText.includes("missing_permissions")) {
      return {
        available: true,
        provider: "elevenlabs" as const,
        voiceLabel: "ElevenLabs (TTS-Scoped Key)",
      };
    }
    const invalidKey =
      subText.includes("invalid_api_key") ||
      subText.includes("API key ID used as API key");
    return {
      available: false,
      provider: "elevenlabs" as const,
      reason: invalidKey
        ? "ELEVENLABS_API_KEY is invalid (use the sk_... secret, not the Key ID)."
        : subRes.status === 401 || subRes.status === 403
          ? "ElevenLabs API key is invalid or unauthorized."
          : `ElevenLabs subscription check returned HTTP ${subRes.status}.`,
    };
  }

  const subData = (await subRes.json().catch(() => ({}))) as {
    tier?: string;
    character_count?: number;
    character_limit?: number;
  };
  const count = Number(subData.character_count ?? 0);
  const limit = Number(subData.character_limit ?? 0);
  if (limit > 0 && count >= limit) {
    return {
      available: false,
      provider: "elevenlabs" as const,
      reason: "ElevenLabs free monthly character quota is exhausted.",
    };
  }

  if (voiceId) {
    const voiceRes = await fetchFn(
      `https://api.elevenlabs.io/v1/voices/${encodeURIComponent(voiceId)}`,
      {
        headers: { "xi-api-key": apiKey },
        cache: "no-store",
      }
    );
    if (!voiceRes.ok) {
      const voiceText = await voiceRes.text().catch(() => "");
      const isScopedKey =
        voiceRes.status === 401 && voiceText.includes("missing_permissions");
      if (!isScopedKey) {
        return {
          available: false,
          provider: "elevenlabs" as const,
          reason:
            "Configured ElevenLabs voice is unavailable on the current free entitlement.",
        };
      }
    }
  }

  return {
    available: true,
    provider: "elevenlabs" as const,
    voiceLabel: "ElevenLabs (Verified Free Quota)",
    tier: subData.tier || "free",
    remainingCharacters: limit > 0 ? Math.max(0, limit - count) : undefined,
  };
}

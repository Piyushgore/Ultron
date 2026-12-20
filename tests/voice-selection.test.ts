import assert from "node:assert/strict";
import test from "node:test";
import {
  probeTtsProviders,
  selectActiveTtsProvider,
  type TtsProviderStatus,
} from "@/lib/client/voice/tts-providers";
import { checkElevenLabsEntitlement } from "@/lib/server/tts/elevenlabs";
import {
  auditionStudioNarrationProvider,
  getStudioNarrationProviderStatuses,
  getStudioNarrationSettings,
  saveStudioNarrationSettings,
  type StudioNarrationSettings,
} from "@/lib/server/youtube-studio/voice/studio-narration-settings";
import {
  ELEVENLABS_FREE_LICENSING_NOTICE,
  isLanguageCompatibleWithProvider,
} from "@/lib/voice/provider-registry";

test("Assistant TTS selection: no silent fallback on explicit provider, auto uses browser_native when neural unavailable", async () => {
  const fakeFetch = async () =>
    new Response(JSON.stringify({ available: false, reason: "Unavailable" }), {
      status: 200,
    });

  const statuses = await probeTtsProviders(
    fakeFetch as typeof fetch,
    false,
    true
  );

  // Explicit unavailable provider must return null (no silent switching)
  assert.equal(selectActiveTtsProvider(statuses, "kokoro_local"), null);
  assert.equal(selectActiveTtsProvider(statuses, "elevenlabs"), null);

  // Auto selects browser_native when neural providers are unavailable
  const autoSelected = selectActiveTtsProvider(statuses, "auto");
  assert.equal(autoSelected?.provider, "browser_native");
  assert.equal(autoSelected?.available, true);

  // Explicit browser_native works when supported
  const explicitBrowser = selectActiveTtsProvider(statuses, "browser_native");
  assert.equal(explicitBrowser?.provider, "browser_native");

  const noneAvailable: TtsProviderStatus[] = statuses.map((s) => ({
    ...s,
    available: false,
  }));
  assert.equal(selectActiveTtsProvider(noneAvailable, "auto"), null);
});

test("ElevenLabs entitlement reports invalid API key ID honestly", async () => {
  const fakeFetch = async () =>
    new Response(
      JSON.stringify({
        detail: {
          code: "invalid_api_key",
          message: "API key ID used as API key",
        },
      }),
      { status: 400 }
    );
  const res = await checkElevenLabsEntitlement(fakeFetch as typeof fetch, {
    apiKey: "bad-key-id",
  });
  assert.equal(res.available, false);
  assert.match(res.reason || "", /sk_/);
});

test("YouTube Studio narration settings persist independently, enforce language compatibility, and keep cloud-worker honesty", async () => {
  let stored: StudioNarrationSettings | null = null;
  const deps = {
    read: async () => stored,
    write: async (cfg: StudioNarrationSettings) => {
      stored = cfg;
    },
    now: () => new Date("2026-12-20T12:00:00.000Z"),
    checkElevenLabs: async () => ({
      available: true,
      tier: "free",
      remainingCharacters: 8000,
    }),
    checkKokoro: async () => ({
      available: true,
      provider: "kokoro_local" as const,
      voiceId: "am_michael",
      voiceLabel: "ULTRON Cinematic Male (am_michael)",
      lang: "en-us",
      speed: 0.88,
      sentencePause: 0.4,
      clausePause: 0.18,
      license: "Apache-2.0",
      voices: [],
    }),
    checkPiper: async () => ({
      available: false,
      provider: "piper_local" as const,
      voiceId: "en_GB-northern_english_male-medium",
      voiceLabel: "Piper",
      license: "MIT",
      candidates: [],
      reason: "Not installed",
    }),
  };

  const initial = await getStudioNarrationSettings(deps);
  assert.equal(initial.defaultProvider, "elevenlabs");

  const updated = await saveStudioNarrationSettings(
    {
      defaultProvider: "kokoro_local",
      voiceId: "bm_george",
      preferredLanguage: "english",
    },
    deps
  );
  assert.equal(updated.defaultProvider, "kokoro_local");
  assert.equal(updated.voiceByProvider.kokoro_local, "bm_george");
  assert.equal(updated.preferredLanguage, "english");

  const statuses = await getStudioNarrationProviderStatuses(deps);
  const kokoroCloud = statuses.find((s) => s.provider === "kokoro_cloud");
  const piperCloud = statuses.find((s) => s.provider === "piper_cloud");
  const kokoro = statuses.find((s) => s.provider === "kokoro_local");
  const eleven = statuses.find((s) => s.provider === "elevenlabs");
  assert.equal(kokoroCloud?.availableOnCloudWorker, true);
  assert.equal(piperCloud?.availableOnCloudWorker, true);
  assert.equal(kokoro?.availableOnAppHost, true);
  assert.equal(kokoro?.availableOnCloudWorker, false);
  assert.equal(eleven?.availableOnCloudWorker, true);
  assert.equal(eleven?.commercialAllowed, false);
  assert.equal(eleven?.licensingNotice, ELEVENLABS_FREE_LICENSING_NOTICE);

  assert.equal(isLanguageCompatibleWithProvider("kokoro_cloud", "hindi"), true);
  assert.equal(isLanguageCompatibleWithProvider("piper_cloud", "hindi"), false);
  assert.equal(isLanguageCompatibleWithProvider("piper_cloud", "english"), true);
  assert.equal(isLanguageCompatibleWithProvider("kokoro_local", "hindi"), false);
  assert.equal(isLanguageCompatibleWithProvider("elevenlabs", "hindi"), true);

  // Language incompatibility must fail explicitly without fallback
  await assert.rejects(
    () =>
      auditionStudioNarrationProvider({
        provider: "kokoro_local",
        language: "hindi",
        deps,
      }),
    /does not support 'hindi'/
  );
});

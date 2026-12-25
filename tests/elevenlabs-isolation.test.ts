import assert from "node:assert/strict";
import test from "node:test";
import {
  probeTtsProviders,
  selectActiveTtsProvider,
} from "@/lib/client/voice/tts-providers";
import {
  createDefaultLedger,
  evaluateCreditBudget,
  type ElevenLabsCreditLedger,
} from "@/lib/server/youtube-studio/voice/credit-ledger";
import {
  discoverAccountVoices,
  testElevenLabsVoice,
  type VoiceVerificationRecord,
} from "@/lib/server/youtube-studio/voice/elevenlabs-eligibility";
import {
  NarrationPausedError,
  selectExistingElevenLabsVoice,
  synthesizeSceneNarrationElevenLabs,
  type StudioNarratorVoiceConfig,
} from "@/lib/server/youtube-studio/voice/elevenlabs-studio";
import type { CachedNarrationEntry } from "@/lib/server/youtube-studio/voice/narration-cache";

test("Core Assistant never probes or selects ElevenLabs", async () => {
  const calledUrls: string[] = [];
  const fakeFetch = async (url: string | URL) => {
    calledUrls.push(String(url));
    return new Response(JSON.stringify({ available: false }), { status: 200 });
  };

  const statuses = await probeTtsProviders(
    fakeFetch as typeof fetch,
    false,
    true
  );
  assert.equal(
    calledUrls.some((u) => u === "/api/tts"),
    false
  );
  assert.equal(
    statuses.some((s) => s.provider === "elevenlabs"),
    false
  );
  assert.equal(selectActiveTtsProvider(statuses, "elevenlabs"), null);
});

test("Voice discovery never marks unverified from metadata, blocks 402 library voices, and verifies via explicit test", async () => {
  const verifications: Record<string, VoiceVerificationRecord> = {};
  let ledger: ElevenLabsCreditLedger = createDefaultLedger();
  let ttsCalls = 0;

  const fakeFetch = (async (url: string | URL) => {
    const u = String(url);
    if (u.includes("/v1/voices")) {
      return new Response(
        JSON.stringify({
          voices: [
            {
              voice_id: "premade-1",
              name: "Brian",
              category: "premade",
              labels: { language: "en", accent: "american" },
            },
            {
              voice_id: "lib-1",
              name: "Paid Library Voice",
              category: "library",
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (u.includes("/v1/text-to-speech/premade-1")) {
      ttsCalls += 1;
      return new Response(Buffer.from("MP3_OK"), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      });
    }
    if (u.includes("/v1/text-to-speech/lib-1")) {
      ttsCalls += 1;
      return new Response(
        JSON.stringify({
          detail: {
            status: "paid_plan_required",
            message:
              "Free users cannot use library voices via the API. Please upgrade your subscription to use this voice.",
          },
        }),
        { status: 402 }
      );
    }
    return new Response("err", { status: 500 });
  }) as typeof fetch;

  const discovery = await discoverAccountVoices({
    apiKey: "sk_test",
    fetchFn: fakeFetch,
    readVerifications: async () => verifications,
  });

  // Discovery does not call TTS automatically
  assert.equal(ttsCalls, 0);
  const premade = discovery.voices.find((v) => v.voiceId === "premade-1");
  const lib = discovery.voices.find((v) => v.voiceId === "lib-1");
  assert.equal(premade?.eligibilityStatus, "UNVERIFIED");
  assert.equal(lib?.eligibilityStatus, "PAID_PLAN_REQUIRED");

  // Unverified voice cannot be selected when requireVerified=true
  await assert.rejects(
    () =>
      selectExistingElevenLabsVoice({
        voiceId: "premade-1",
        requireVerified: true,
        deps: {
          apiKey: "sk_test",
          fetchFn: fakeFetch,
          eligibilityDeps: { readVerifications: async () => verifications },
        },
      }),
    (e: unknown) =>
      e instanceof NarrationPausedError && e.code === "VOICE_VERIFICATION_REQUIRED"
  );

  // Explicit test verifies premade-1 and deducts credits
  const testOk = await testElevenLabsVoice({
    voiceId: "premade-1",
    sampleText: "Hello ULTRON test.",
    deps: {
      apiKey: "sk_test",
      fetchFn: fakeFetch,
      readVerifications: async () => verifications,
      writeVerifications: async (m) => {
        Object.assign(verifications, m);
      },
      ledgerDeps: {
        read: async () => ledger,
        write: async (l) => {
          ledger = l;
        },
      },
    },
  });
  assert.equal(testOk.eligibilityStatus, "FREE_API_VERIFIED");
  assert.ok(testOk.audioBase64);
  assert.equal(ttsCalls, 1);
  assert.ok(ledger.creditsConsumedByUltron > 0);

  // 402 marks PAID_PLAN_REQUIRED and is never repeatedly tested
  const test402 = await testElevenLabsVoice({
    voiceId: "lib-1",
    deps: {
      apiKey: "sk_test",
      fetchFn: fakeFetch,
      readVerifications: async () => verifications,
      writeVerifications: async (m) => {
        Object.assign(verifications, m);
      },
    },
  });
  assert.equal(test402.eligibilityStatus, "PAID_PLAN_REQUIRED");
  assert.equal(ttsCalls, 2);

  // Second call to lib-1 skips API call
  const test402Again = await testElevenLabsVoice({
    voiceId: "lib-1",
    deps: {
      apiKey: "sk_test",
      fetchFn: fakeFetch,
      readVerifications: async () => verifications,
    },
  });
  assert.equal(test402Again.eligibilityStatus, "PAID_PLAN_REQUIRED");
  assert.equal(ttsCalls, 2);
});

test("Credit budget, audio cache reuse, and commercial license warning work without fallback", async () => {
  let cache: CachedNarrationEntry[] = [];
  let ledger: ElevenLabsCreditLedger = createDefaultLedger();
  let ttsCalls = 0;

  const selectedCfg: StudioNarratorVoiceConfig = {
    voiceId: "premade-1",
    voiceName: "Brian",
    description: "Verified",
    modelId: "eleven_v4",
    selectedAt: "2026-12-25T00:00:00.000Z",
    planTier: "free",
    estimatedCharsUsed: 0,
    attributionRequired: true,
  };

  const deps = {
    apiKey: "sk_test",
    read: async () => selectedCfg,
    write: async () => {},
    cacheDeps: {
      read: async () => cache,
      write: async (next: CachedNarrationEntry[]) => {
        cache = next;
      },
    },
    ledgerDeps: {
      read: async () => ledger,
      write: async (l: ElevenLabsCreditLedger) => {
        ledger = l;
      },
    },
    fetchFn: (async () => {
      ttsCalls += 1;
      return new Response(Buffer.from("AUDIO_BYTES"), {
        status: 200,
        headers: { "Content-Type": "audio/mpeg" },
      });
    }) as typeof fetch,
  };

  // Commercial / monetized warning on Free plan
  await assert.rejects(
    () =>
      synthesizeSceneNarrationElevenLabs({
        text: "Commercial video line.",
        isMonetizedOrCommercial: true,
        deps,
      }),
    (e: unknown) =>
      e instanceof NarrationPausedError && e.code === "NARRATION_LICENSE_WARNING"
  );
  assert.equal(ttsCalls, 0);

  // First synthesis hits ElevenLabs and caches
  const first = await synthesizeSceneNarrationElevenLabs({
    text: "रात के तीन बजे सिस्टम जागा।",
    deps,
  });
  assert.equal(first.cachedReuse, false);
  assert.equal(ttsCalls, 1);

  // Retry after render failure reuses cached audio with 0 additional TTS calls
  const retry = await synthesizeSceneNarrationElevenLabs({
    text: "रात के तीन बजे सिस्टम जागा।",
    deps,
  });
  assert.equal(retry.cachedReuse, true);
  assert.equal(ttsCalls, 1);
  assert.equal(ledger.cachedAudioReuseCount, 1);

  // Insufficient credits / safety reserve blocks generation
  const lowLedger: ElevenLabsCreditLedger = {
    ...createDefaultLedger(),
    creditsConsumedByUltron: 9500,
    estimatedRemainingCredits: 500,
  };
  const budget = evaluateCreditBudget({
    charCount: 100,
    modelId: "eleven_v4",
    ledger: lowLedger,
  });
  assert.equal(budget.allowed, false);
  assert.equal(budget.code, "NARRATION_CREDITS_INSUFFICIENT");
});

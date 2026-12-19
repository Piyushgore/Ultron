import assert from "node:assert/strict";
import test from "node:test";
import { failCloudJob } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import type { GitHubOidcClaims } from "@/lib/server/youtube-studio/cloud/github-oidc";
import {
  resolvePresetDimensions,
  type ProductionJob,
} from "@/lib/server/youtube-studio/production/types";
import { assessVideoGenerationProvider } from "@/lib/server/youtube-studio/production/video-provider";
import { generateYouTubeMetadataPackage } from "@/lib/server/youtube-studio/publishing/metadata";
import {
  NarrationPausedError,
  designHindiNarratorPreviews,
  saveSelectedHindiNarrator,
  synthesizeSceneNarrationElevenLabs,
  type StudioNarratorVoiceConfig,
} from "@/lib/server/youtube-studio/voice/elevenlabs-studio";

test("Phase 6: ElevenLabs Voice Design previews, selection persistence, and Hindi synthesis", async () => {
  const voiceState: { cfg: StudioNarratorVoiceConfig | null } = { cfg: null };
  const storeDeps = {
    apiKey: "test-eleven-key",
    read: async () => voiceState.cfg,
    write: async (cfg: StudioNarratorVoiceConfig | null) => {
      voiceState.cfg = cfg;
    },
  };

  // 1. Voice Design returns 3 candidates using eleven_ttv_v4
  const { previews } = await designHindiNarratorPreviews({
    deps: {
      ...storeDeps,
      fetchFn: (async (_url: string | URL, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body || "{}"));
        assert.equal(body.model_id, "eleven_ttv_v4");
        return new Response(
          JSON.stringify({
            previews: [
              { generated_voice_id: "gen-1", audio_base_64: "YQ==", media_type: "audio/mpeg", duration_secs: 5.1 },
              { generated_voice_id: "gen-2", audio_base_64: "Yg==", media_type: "audio/mpeg", duration_secs: 5.2 },
              { generated_voice_id: "gen-3", audio_base_64: "Yw==", media_type: "audio/mpeg", duration_secs: 5.3 },
            ],
          }),
          { status: 200 }
        );
      }) as typeof fetch,
    },
  });
  assert.equal(previews.length, 3);

  // 2. Selecting candidate saves voiceId and verifies entitlement
  const saved = await saveSelectedHindiNarrator({
    generatedVoiceId: "gen-2",
    voiceName: "ULTRON Hindi Baritone",
    deps: {
      ...storeDeps,
      fetchFn: (async (url: string | URL) => {
        const u = String(url);
        if (u.endsWith("/v1/text-to-voice")) {
          return new Response(JSON.stringify({ voice_id: "voice-perm-2" }), { status: 200 });
        }
        if (u.includes("/v1/user/subscription")) {
          return new Response(JSON.stringify({ tier: "free", character_count: 100, character_limit: 10000 }), { status: 200 });
        }
        return new Response(JSON.stringify({ voice_id: "voice-perm-2" }), { status: 200 });
      }) as typeof fetch,
    },
  });
  assert.equal(saved.voiceId, "voice-perm-2");
  assert.equal(saved.modelId, "eleven_v4");
  assert.equal(voiceState.cfg?.voiceId, "voice-perm-2");

  // 3. Hindi synthesis uses saved voiceId exclusively (never Kokoro) & updates char estimate
  const audio = await synthesizeSceneNarrationElevenLabs({
    text: "रात के तीन बजे, 100 करोड़ डेटा पॉइंट्स।",
    deps: {
      ...storeDeps,
      fetchFn: (async (url: string | URL) => {
        assert.ok(String(url).includes("voice-perm-2"));
        return new Response(Buffer.from("mp3bytes"), { status: 200 });
      }) as typeof fetch,
    },
  });
  assert.equal(audio.providerUsed, "elevenlabs");
  assert.ok((voiceState.cfg?.estimatedCharsUsed ?? 0) > 0);

  // 4. Quota exhaustion (429) raises NarrationPausedError without silent fallback
  await assert.rejects(
    () =>
      synthesizeSceneNarrationElevenLabs({
        text: "हिंदी परीक्षण",
        deps: {
          ...storeDeps,
          fetchFn: (async () =>
            new Response("quota exceeded", { status: 429 })) as typeof fetch,
        },
      }),
    (err: unknown) =>
      err instanceof NarrationPausedError &&
      err.code === "ELEVENLABS_QUOTA_EXCEEDED"
  );
});

test("Phase 6: Portrait 1080x1920 30fps invariant, external video API honesty, attribution, and pause state", async () => {
  const spec = resolvePresetDimensions("final_shorts_1080x1920", "9:16");
  assert.deepEqual(
    { width: spec.width, height: spec.height, fps: spec.fps },
    { width: 1080, height: 1920, fps: 30 }
  );

  // External video API honesty when required without paid key
  const extBlocked = assessVideoGenerationProvider({
    ULTRON_REQUIRE_EXTERNAL_VIDEO_API: "1",
  });
  assert.equal(extBlocked.available, false);
  assert.match(extBlocked.reason, /paid credits/i);

  const job: ProductionJob = {
    id: "prod-p6-1",
    ideaId: "idea-p6",
    ideaTitle: "The Midnight Signal",
    format: "3d_animated_short",
    aspectRatio: "9:16",
    preset: "final_shorts_1080x1920",
    status: "NARRATION",
    progressPct: 35,
    currentStageLabel: "Narrating",
    retryCount: 0,
    maxRetries: 2,
    githubRunId: 501,
    narrationProviderUsed: "elevenlabs",
    createdAt: "2026-12-18T00:00:00Z",
    updatedAt: "2026-12-18T00:00:00Z",
  };

  // Free-plan ElevenLabs attribution appears in editable metadata description (not inside video)
  const meta = generateYouTubeMetadataPackage({ job });
  assert.match(meta.description, /Powered by ElevenLabs/i);

  // Worker narration pause sets status="PAUSED"
  let jobsDb: ProductionJob[] = [job];
  const claims: GitHubOidcClaims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "ultron-cloud-worker",
    exp: 9999999999,
    iat: 1000000000,
    repository: "Piyushgore/ultron-cloud-worker",
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    run_id: "501",
  };
  const paused = await failCloudJob({
    jobId: "prod-p6-1",
    claims,
    error: "ElevenLabs quota exhausted",
    failureCategory: "narration_error",
    pauseJob: true,
    storeDeps: {
      read: async () => jobsDb,
      write: async (next) => {
        jobsDb = next;
      },
    },
  });
  assert.equal(paused.status, "PAUSED");
  assert.equal(paused.retryEligible, true);
});

import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  generateSceneNarrations,
  readWavDurationSeconds,
} from "@/lib/server/youtube-studio/production/narration";
import {
  buildConcatArgs,
  buildSceneClipArgs,
  resolveFfmpegBinary,
} from "@/lib/server/youtube-studio/production/renderer";
import { validateProductionScript } from "@/lib/server/youtube-studio/production/scene-planner";
import {
  cancelProductionJob,
  retryProductionJob,
  startProductionForIdea,
  updateProductionJobScript,
} from "@/lib/server/youtube-studio/production/service";
import {
  resolveSafeArtifactPath,
  validateSafeArtifactFilename,
  validateSafeJobId,
} from "@/lib/server/youtube-studio/production/storage";
import { MAX_PRODUCTION_JOBS } from "@/lib/server/youtube-studio/production/store";
import {
  buildSrtFromScenes,
  wrapSubtitleSafeArea,
} from "@/lib/server/youtube-studio/production/subtitles";
import type { ProductionJob } from "@/lib/server/youtube-studio/production/types";
import type { ContentIdea } from "@/lib/server/youtube-studio/strategy/types";

function makeSilentWav(durationSeconds = 2, sampleRate = 22050): Buffer {
  const numSamples = Math.round(durationSeconds * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28); // byteRate
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

function makeIdea(status: ContentIdea["status"] = "approved"): ContentIdea {
  return {
    id: "idea-test-1",
    title: "3D AI Systems Architecture",
    concept: "Original 3D breakdown of modular AI systems.",
    topic: "AI & Technology",
    targetAudience: "Tech builders",
    format: "3d_animated_short",
    suggestedDurationSeconds: 12,
    creativeDirection: "Crisp 3D perspective visuals.",
    whySelected: "Strong baseline signal.",
    supportingEvidence: ["Median views: 1000"],
    expectedDifficulty: "medium",
    confidenceScore: 0.7,
    potentialRisks: ["Short attention window"],
    priorityRank: 1,
    isExperiment: false,
    status,
    productionBrief: {
      originalConcept: "Original 3D breakdown of modular AI systems.",
      scriptRequirements: "Tight 3-scene script.",
      sceneShotPlanRequirements: "3 visual beats.",
      visualStyleDirection: "Dark studio 3D grid.",
      narrationRequirements: "Kokoro am_michael 0.88 speed.",
      targetAspectRatio: "9:16",
      targetDurationSeconds: 12,
      subtitleRequirements: "Centered safe-area captions.",
      assetRequirements: ["Procedural 3D PNGs"],
      qualityCriteria: ["Audio present", "No black frames"],
    },
    createdAt: "2026-12-10T10:00:00Z",
    updatedAt: "2026-12-10T10:00:00Z",
  };
}

test("Production storage & path traversal protection: rejects unsafe job IDs and filenames", () => {
  assert.equal(validateSafeJobId("prod-abc123"), "prod-abc123");
  assert.throws(() => validateSafeJobId("../etc"), /Invalid production job ID/);
  assert.throws(() => validateSafeJobId("job/sub"), /Invalid production job ID/);

  assert.equal(validateSafeArtifactFilename("draft.mp4"), "draft.mp4");
  assert.throws(() => validateSafeArtifactFilename("../secret.json"), /Invalid artifact/);
  assert.throws(() => validateSafeArtifactFilename("sub/draft.mp4"), /Invalid artifact/);

  const resolved = resolveSafeArtifactPath("prod-123", "draft.mp4", {
    ULTRON_STUDIO_ARTIFACTS_DIR: "/tmp/ultron-test-artifacts",
  });
  assert.equal(resolved, "/tmp/ultron-test-artifacts/prod-123/draft.mp4");
});

test("Script validation, subtitles, and FFmpeg command safety", () => {
  assert.throws(
    () => validateProductionScript({ title: "Empty", scenes: [] }),
    /at least one scene/i
  );

  const script = validateProductionScript({
    title: "Test Script",
    scenes: [
      {
        index: 1,
        title: "Hook",
        durationSeconds: 4,
        narrationText: "Welcome to ULTRON Studio.",
        subtitleText: "Welcome to ULTRON Studio, your analytical AI.",
        cameraDirection: "slow_push_in",
        visualDescription: "Grid",
        lightingDirection: "Cyan",
        animationDirection: "Push",
        sfxRequirement: "None",
        assetType: "procedural_3d_grid",
      },
    ],
  });
  assert.equal(script.totalEstimatedSeconds, 4);

  const wrapped = wrapSubtitleSafeArea(
    "This is a deliberately long subtitle line that must wrap cleanly inside safe mobile margins.",
    36
  );
  for (const line of wrapped.split("\n")) {
    assert.ok(line.length <= 36);
  }

  const srt = buildSrtFromScenes(script.scenes);
  assert.equal(srt.cueCount, 1);
  assert.match(srt.srtContent, /00:00:00,000 --> 00:00:03,920/);

  const clipArgs = buildSceneClipArgs({
    imagePath: "/tmp/scene-01.png",
    audioPath: "/tmp/narration-01.wav",
    outputPath: "/tmp/clip-01.mp4",
    scene: script.scenes[0],
    preset: {
      id: "preview_480p",
      label: "Preview",
      width: 480,
      height: 854,
      fps: 24,
      crf: 26,
      maxThreads: 2,
    },
  });
  assert.ok(clipArgs.includes("-threads"));
  assert.ok(clipArgs.includes("2"));
  assert.ok(clipArgs.includes("veryfast"));

  const concatArgs = buildConcatArgs({
    concatListPath: "/tmp/concat.txt",
    subtitlePath: "/tmp/subtitles.srt",
    outputPath: "/tmp/draft.mp4",
    preset: {
      id: "preview_480p",
      label: "Preview",
      width: 480,
      height: 854,
      fps: 24,
      crf: 26,
      maxThreads: 2,
    },
  });
  assert.ok(concatArgs.includes("mov_text"));
  assert.ok(concatArgs.includes("+faststart"));
});

test("Narration exclusivity: uses ElevenLabs only and pauses without Kokoro/Piper fallback", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-narr-"));
  const env = { ULTRON_STUDIO_ARTIFACTS_DIR: tempRoot };
  await fs.mkdir(path.join(tempRoot, "prod-narr1"), { recursive: true });

  const wav = makeSilentWav(2.5);
  assert.equal(readWavDurationSeconds(wav), 2.5);

  const { scenes, providerUsed } = await generateSceneNarrations({
    jobId: "prod-narr1",
    scenes: [
      {
        index: 1,
        title: "Scene 1",
        durationSeconds: 3,
        narrationText: "Testing ElevenLabs exclusive narration.",
        subtitleText: "Testing ElevenLabs exclusive narration.",
        cameraDirection: "slow_push_in",
        visualDescription: "Story",
        lightingDirection: "Dark",
        animationDirection: "Push",
        sfxRequirement: "None",
        assetType: "procedural_3d_grid",
      },
    ],
    deps: {
      env,
      synthElevenLabsWav: async () => ({ audio: wav }),
    },
  });

  assert.equal(providerUsed, "elevenlabs");
  assert.equal(scenes[0]?.audioAssetRef, "narration-01.wav");
  assert.equal(scenes[0]?.actualAudioDurationSeconds, 2.5);

  await assert.rejects(
    () =>
      generateSceneNarrations({
        jobId: "prod-narr1",
        scenes: [
          {
            index: 1,
            title: "Scene 1",
            durationSeconds: 3,
            narrationText: "Should pause on failure.",
            subtitleText: "Should pause on failure.",
            cameraDirection: "slow_push_in",
            visualDescription: "Story",
            lightingDirection: "Dark",
            animationDirection: "Push",
            sfxRequirement: "None",
            assetType: "procedural_3d_grid",
          },
        ],
        deps: {
          env,
          synthElevenLabsWav: async () => {
            throw new Error("ElevenLabs quota exhausted");
          },
        },
      }),
    /ElevenLabs/i
  );

  await fs.rm(tempRoot, { recursive: true, force: true });
});

test("End-to-end production pipeline: approved-only guard, real procedural PNG + FFmpeg + FFprobe QC, cancellation, and retry limits", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-e2e-"));
  const env = { ULTRON_STUDIO_ARTIFACTS_DIR: tempRoot };
  let jobsDb: ProductionJob[] = [];

  const storeDeps = {
    read: async () => jobsDb,
    write: async (next: ProductionJob[]) => {
      jobsDb = next;
    },
  };

  // 1. Rejects unapproved (planned) ideas
  await assert.rejects(
    () =>
      startProductionForIdea(
        { ideaId: "idea-planned", runSynchronously: true },
        {
          storeDeps,
          getIdeaById: async () => makeIdea("planned"),
          env,
          skipDiskCheck: true,
        }
      ),
    /Only approved content ideas/i
  );

  // 2. Runs real end-to-end production (real PIL render_scene.py + real ffmpeg-static + real ffprobe-static)
  const silentWav = makeSilentWav(2.0);
  const completedJob = await startProductionForIdea(
    {
      ideaId: "idea-test-1",
      preset: "preview_480p",
      runSynchronously: true,
    },
    {
      storeDeps,
      getIdeaById: async () => makeIdea("approved"),
      env,
      skipDiskCheck: true,
      scriptDeps: {
        generateWithAi: async () =>
          JSON.stringify({
            title: "Short Test",
            hook: "Short hook.",
            factualNotes: ["Synthetic test script."],
            scenes: [
              {
                index: 1,
                title: "Beat One",
                durationSeconds: 3,
                narrationText: "Scene one synthetic narration.",
                subtitleText: "Scene one synthetic narration.",
                cameraDirection: "slow_push_in",
                visualDescription: "3D grid",
                lightingDirection: "Cyan",
                animationDirection: "Push",
                sfxRequirement: "None",
                assetType: "procedural_3d_grid",
              },
              {
                index: 2,
                title: "Beat Two",
                durationSeconds: 3,
                narrationText: "Scene two synthetic narration.",
                subtitleText: "Scene two synthetic narration.",
                cameraDirection: "pan_right",
                visualDescription: "Orbital",
                lightingDirection: "Red",
                animationDirection: "Pan",
                sfxRequirement: "None",
                assetType: "procedural_orbital",
              },
            ],
          }),
      },
      narrationDeps: {
        synthElevenLabsWav: async () => ({
          audio: silentWav,
        }),
      },
    }
  );

  assert.equal(completedJob.status, "READY_FOR_REVIEW", completedJob.error);
  assert.equal(completedJob.progressPct, 100);
  assert.equal(completedJob.videoRef, "draft.mp4");
  assert.equal(completedJob.subtitleRef, "subtitles.srt");
  assert.equal(completedJob.narrationProviderUsed, "elevenlabs");
  assert.ok(completedJob.qualityReport?.overallPassed);
  assert.equal(completedJob.qualityReport?.width, 480);
  assert.equal(completedJob.qualityReport?.height, 854);
  assert.equal(completedJob.qualityReport?.hasAudioStream, true);

  // Verify draft.mp4 exists on disk and temp clip-*.mp4 were cleaned up
  const jobFiles = await fs.readdir(path.join(tempRoot, completedJob.id));
  assert.ok(jobFiles.includes("draft.mp4"));
  assert.ok(jobFiles.includes("subtitles.srt"));
  assert.ok(!jobFiles.some((f) => f.startsWith("clip-")));

  // 3. Duplicate active job prevention
  jobsDb[0] = { ...completedJob, status: "RENDERING" };
  await assert.rejects(
    () =>
      startProductionForIdea(
        { ideaId: "idea-test-1", runSynchronously: true },
        {
          storeDeps,
          getIdeaById: async () => makeIdea("approved"),
          env,
          skipDiskCheck: true,
        }
      ),
    /already active/i
  );

  // 4. Script edit & cancellation + retry limit enforcement
  jobsDb[0] = { ...completedJob, status: "FAILED", retryCount: 2, maxRetries: 2 };
  const edited = await updateProductionJobScript(
    {
      jobId: completedJob.id,
      script: completedJob.script!,
    },
    { storeDeps, env }
  );
  assert.equal(edited.script?.editedByUser, true);

  await assert.rejects(
    () =>
      retryProductionJob(
        completedJob.id,
        { runSynchronously: true },
        { storeDeps, env }
      ),
    /Retry limit reached/i
  );

  const cancelled = await cancelProductionJob(completedJob.id, { storeDeps, env });
  assert.equal(cancelled.status, "CANCELLED");

  // 5. Render failure sets FAILED cleanly
  const failedJob = await startProductionForIdea(
    { ideaId: "idea-fail", preset: "preview_480p", runSynchronously: true },
    {
      storeDeps,
      getIdeaById: async () => ({ ...makeIdea("approved"), id: "idea-fail" }),
      env,
      skipDiskCheck: true,
      narrationDeps: {
        synthElevenLabsWav: async () => ({
          audio: silentWav,
        }),
      },
      rendererDeps: {
        runFfmpeg: async () => {
          throw new Error("Simulated FFmpeg encoder crash");
        },
      },
    }
  );
  assert.equal(failedJob.status, "FAILED");
  assert.match(failedJob.error || "", /FFmpeg encoder crash/);

  // 6. Storage limit enforcement
  assert.ok(MAX_PRODUCTION_JOBS === 20);
  assert.ok(resolveFfmpegBinary({}).length > 0);

  await fs.rm(tempRoot, { recursive: true, force: true });
});

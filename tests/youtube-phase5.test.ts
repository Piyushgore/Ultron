import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { handleChatPost } from "@/app/api/chat/route";
import { buildDefaultCapabilitySnapshot } from "@/lib/server/ai/identity-protocol";
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  YOUTUBE_UPLOAD_SCOPE,
  buildGoogleAuthUrl,
} from "@/lib/server/google-oauth";
import {
  buildStudioContextSummary,
  mentionsYouTubeStudio,
} from "@/lib/server/youtube-studio/chat-context";
import {
  selectOptimalLanguage,
  type LanguagePerformanceSample,
} from "@/lib/server/youtube-studio/language";
import {
  notifyJobReadyForReview,
  type StudioNotification,
} from "@/lib/server/youtube-studio/notifications";
import { generateOriginalProductionScript } from "@/lib/server/youtube-studio/production/script-generator";
import { ensureProductionStartedForApprovedIdea } from "@/lib/server/youtube-studio/production/service";
import {
  resolvePresetDimensions,
  type ProductionJob,
} from "@/lib/server/youtube-studio/production/types";
import {
  generateYouTubeMetadataPackage,
  validateYouTubeMetadata,
} from "@/lib/server/youtube-studio/publishing/metadata";
import {
  approveJobForPublishing,
  getYouTubePublishingAuthStatus,
  publishApprovedJobToYouTube,
  updateJobMetadataPackage,
} from "@/lib/server/youtube-studio/publishing/service";
import type { ContentIdea } from "@/lib/server/youtube-studio/strategy/types";

function makeIdea(overrides: Partial<ContentIdea> = {}): ContentIdea {
  return {
    id: "idea-p5-1",
    title: "Distributed Consensus Explained",
    concept: "Visual breakdown of Raft consensus",
    topic: "System Architecture",
    targetAudience: "Engineers",
    format: "explainer",
    suggestedDurationSeconds: 60,
    creativeDirection: "Clean 3D diagram",
    whySelected: "High baseline engagement",
    supportingEvidence: [],
    expectedDifficulty: "medium",
    confidenceScore: 0.7,
    potentialRisks: [],
    priorityRank: 1,
    isExperiment: false,
    status: "approved",
    productionBrief: {
      originalConcept: "Visual breakdown of Raft",
      scriptRequirements: "Clear technical breakdown",
      sceneShotPlanRequirements: "3 scenes",
      visualStyleDirection: "Dark HUD",
      narrationRequirements: "Kokoro am_michael",
      targetAspectRatio: "16:9",
      targetDurationSeconds: 60,
      subtitleRequirements: "Unicode captions",
      assetRequirements: [],
      qualityCriteria: [],
    },
    createdAt: "2026-12-17T00:00:00Z",
    updatedAt: "2026-12-17T00:00:00Z",
    ...overrides,
  };
}

function makeReadyJob(overrides: Partial<ProductionJob> = {}): ProductionJob {
  const job: ProductionJob = {
    id: "prod-p5-1",
    ideaId: "idea-p5-1",
    ideaTitle: "Distributed Consensus Explained",
    format: "explainer",
    aspectRatio: "16:9",
    preset: "preview_480p",
    status: "READY_FOR_REVIEW",
    progressPct: 100,
    currentStageLabel: "Draft ready",
    retryCount: 0,
    maxRetries: 2,
    videoRef: "prod-p5-1.mp4",
    subtitleRef: "prod-p5-1.srt",
    narrationLanguage: "english",
    subtitleLanguage: "english",
    onScreenTextLanguage: "english",
    titleLanguage: "english",
    descriptionLanguage: "english",
    qualityReport: {
      overallPassed: true,
      qualityScore: 96,
      checkedAt: "2026-12-17T00:00:00Z",
      durationSeconds: 30,
      width: 854,
      height: 480,
      fps: 24,
      hasAudioStream: true,
      blackFrameDetected: false,
      clippingDetected: false,
      checks: [],
      warnings: [],
      suggestedCorrections: [],
    },
    driveArtifacts: [
      {
        filename: "prod-p5-1.mp4",
        driveFileId: "drive-mp4-1",
        subfolder: "01 - Generated Videos",
      },
      {
        filename: "prod-p5-1-thumb.png",
        driveFileId: "drive-thm-1",
        subfolder: "06 - Assets",
      },
    ],
    createdAt: "2026-12-17T00:00:00Z",
    updatedAt: "2026-12-17T00:00:00Z",
    ...overrides,
  };
  if (!job.metadataPackage) {
    job.metadataPackage = generateYouTubeMetadataPackage({ job });
  }
  return job;
}

test("Phase A: Multilingual selection supports English, Hindi, Hinglish without stereotyping Indian viewers", async () => {
  // Even with Indian audience hint, technical topics with <3 samples do not blindly force Hindi
  const techDefault = selectOptimalLanguage({
    topic: "Distributed AI Architecture",
    format: "explainer",
    audienceCountryHints: ["IN"],
    isExperiment: false,
    historicalLanguageStats: [],
  });
  assert.equal(techDefault.narrationLanguage, "english");

  // Historical analytics winning with Hinglish selects Hinglish
  const stats: LanguagePerformanceSample[] = [
    { language: "english", videoCount: 3, avgViews: 400, avgEngagementRatePct: 2.1, avgRetentionPct: 38 },
    { language: "hinglish", videoCount: 3, avgViews: 2400, avgEngagementRatePct: 6.5, avgRetentionPct: 58 },
  ];
  const hinglishWin = selectOptimalLanguage({
    topic: "System Design",
    format: "explainer",
    historicalLanguageStats: stats,
  });
  assert.equal(hinglishWin.narrationLanguage, "hinglish");
  assert.match(hinglishWin.languageSelectionReason, /hinglish/i);

  // Experimental animated story explores Hindi with Devanagari script generation
  const hindiChoice = selectOptimalLanguage({
    topic: "Science Story",
    format: "animated_story",
    isExperiment: true,
    historicalLanguageStats: [],
  });
  assert.equal(hindiChoice.narrationLanguage, "hindi");

  const idea = makeIdea({
    productionBrief: {
      ...makeIdea().productionBrief,
      languageStrategy: hindiChoice,
    },
  });
  const generated = await generateOriginalProductionScript(idea, {
    generateWithAi: async () => null,
  });
  assert.match(generated.script.scenes[0].narrationText, /[\u0900-\u097F]/);
  assert.ok(generated.soundDesignPlan.enabled);
  assert.ok(generated.script.scenes[0].animationTemplate);
});

test("Phase E: Metadata generation never auto-approves thumbnails and validates limits", () => {
  const job = makeReadyJob();
  const pkg = job.metadataPackage!;
  assert.equal(pkg.thumbnailApproved, false);
  assert.equal(pkg.thumbnailRef, "prod-p5-1-thumb.png");
  assert.equal(validateYouTubeMetadata(pkg).valid, true);

  const invalid = validateYouTubeMetadata({
    ...pkg,
    title: "x".repeat(105),
    hashtags: Array.from({ length: 16 }, (_, i) => `#tag${i}`),
  });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.length >= 2);
});

test("Phase F: Completion notifications deduplicate by jobId and omit Drive tokens/artifact URLs", async () => {
  let stored: StudioNotification[] = [];
  let emailsSent = 0;
  let lastEmailBody = "";

  const deps = {
    read: async () => stored,
    write: async (items: StudioNotification[]) => {
      stored = items;
    },
    getAuth: async () => ({
      accessToken: "gmail-access-token",
      session: {
        accessToken: "gmail-access-token",
        expiresAt: Date.now() + 60_000,
        scopes: [],
        email: "creator@example.com",
      },
    }),
    sendEmail: async (_token: string, input: { body: string }) => {
      emailsSent += 1;
      lastEmailBody = input.body;
      return { id: "msg-1" };
    },
  };

  const job = makeReadyJob();
  const first = await notifyJobReadyForReview({
    job,
    reviewUrl: "https://ultron.example.com/studio",
    deps,
  });
  const second = await notifyJobReadyForReview({
    job,
    reviewUrl: "https://ultron.example.com/studio",
    deps,
  });

  assert.equal(first.id, second.id);
  assert.equal(emailsSent, 1);
  assert.equal(stored.length, 1);
  assert.ok(!lastEmailBody.includes("drive-mp4-1"));
  assert.ok(!lastEmailBody.includes("ya29."));
});

test("Phase G: Approval, metadata version lock, duplicate prevention, and failure privacy preservation", async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "ultron-p5-pub-"));
  const mp4File = path.join(tmpDir, "prod-p5-1.mp4");
  await fs.writeFile(mp4File, Buffer.from("fake-mp4-payload"));

  let jobsDb: ProductionJob[] = [
    makeReadyJob({ driveArtifacts: [] }), // use local fallback file in tmpDir
  ];
  const prevDir = process.env.ULTRON_STUDIO_ARTIFACTS_DIR;
  const subJobDir = path.join(tmpDir, "prod-p5-1");
  await fs.mkdir(subJobDir, { recursive: true });
  await fs.writeFile(path.join(subJobDir, "prod-p5-1.mp4"), Buffer.from("fake-mp4-payload"));
  process.env.ULTRON_STUDIO_ARTIFACTS_DIR = tmpDir;

  const storeDeps = {
    read: async () => jobsDb,
    write: async (next: ProductionJob[]) => {
      jobsDb = next;
    },
  };

  try {
    // 1. Unapproved job cannot publish
    await assert.rejects(
      () =>
        publishApprovedJobToYouTube({
          jobId: "prod-p5-1",
          metadataVersion: 1,
          deps: { storeDeps },
        }),
      /explicit operator approval/i
    );

    // 2. Metadata version mismatch is rejected on approve
    await assert.rejects(
      () =>
        approveJobForPublishing({
          jobId: "prod-p5-1",
          metadataVersion: 99,
          privacyStatus: "public",
          deps: { storeDeps },
        }),
      /Metadata version mismatch/i
    );

    // 3. Approve v1 as public, then edit metadata -> increments to v2 and revokes approval
    await approveJobForPublishing({
      jobId: "prod-p5-1",
      metadataVersion: 1,
      privacyStatus: "public",
      deps: { storeDeps },
    });
    assert.equal(jobsDb[0].status, "APPROVED");

    await updateJobMetadataPackage({
      jobId: "prod-p5-1",
      patch: { title: "Updated Consensus Title" },
      deps: { storeDeps },
    });
    assert.equal(jobsDb[0].metadataPackage?.version, 2);
    assert.equal(jobsDb[0].status, "AWAITING_PUBLISH_APPROVAL");

    // Old v1 cannot publish
    await assert.rejects(
      () =>
        publishApprovedJobToYouTube({
          jobId: "prod-p5-1",
          metadataVersion: 1,
          deps: { storeDeps },
        }),
      /explicit operator approval/i
    );

    // 4. Approve v2 as public; simulate YouTube upload failure -> PUBLISH_FAILED preserves privacyStatus="public"
    await approveJobForPublishing({
      jobId: "prod-p5-1",
      metadataVersion: 2,
      privacyStatus: "public",
      thumbnailApproved: true,
      deps: { storeDeps },
    });

    const authStub = async () => ({
      accessToken: "yt-access-token",
      session: {
        accessToken: "yt-access-token",
        expiresAt: Date.now() + 60_000,
        scopes: [YOUTUBE_UPLOAD_SCOPE],
      },
    });

    // Missing youtube.upload scope must block publishing even if approved
    await assert.rejects(
      () =>
        publishApprovedJobToYouTube({
          jobId: "prod-p5-1",
          metadataVersion: 2,
          deps: {
            storeDeps,
            getYouTubeAuth: async () => ({
              accessToken: "yt-access-token",
              session: {
                accessToken: "yt-access-token",
                expiresAt: Date.now() + 60_000,
                scopes: ["https://www.googleapis.com/auth/youtube.readonly"],
              },
            }),
          },
        }),
      /YOUTUBE_UPLOAD_AUTH_REQUIRED/
    );

    await assert.rejects(
      () =>
        publishApprovedJobToYouTube({
          jobId: "prod-p5-1",
          metadataVersion: 2,
          deps: {
            storeDeps,
            getYouTubeAuth: authStub,
            fetchFn: (async () =>
              new Response("quotaExceeded", { status: 403 })) as typeof fetch,
          },
        }),
      /403/
    );
    assert.equal(jobsDb[0].status, "PUBLISH_FAILED");
    assert.equal(jobsDb[0].publishing?.privacyStatus, "public");

    // 5. Retry succeeds -> PUBLISHED; second call is idempotent (no duplicate upload)
    let uploadInitCalls = 0;
    const published = await publishApprovedJobToYouTube({
      jobId: "prod-p5-1",
      metadataVersion: 2,
      deps: {
        storeDeps,
        getYouTubeAuth: authStub,
        fetchFn: (async (url: string | URL) => {
          const u = String(url);
          if (u.includes("upload/youtube/v3/videos")) {
            uploadInitCalls += 1;
            return new Response(null, {
              status: 200,
              headers: { Location: "https://upload.youtube.test/session-1" },
            });
          }
          return new Response(JSON.stringify({ id: "yt-vid-abc123" }), {
            status: 200,
          });
        }) as typeof fetch,
      },
    });
    assert.equal(published.status, "PUBLISHED");
    assert.equal(published.publishing?.youtubeVideoId, "yt-vid-abc123");
    assert.equal(
      published.publishing?.youtubeUrl,
      "https://www.youtube.com/watch?v=yt-vid-abc123"
    );

    const secondPublish = await publishApprovedJobToYouTube({
      jobId: "prod-p5-1",
      metadataVersion: 2,
      deps: { storeDeps, getYouTubeAuth: authStub },
    });
    assert.equal(secondPublish.publishing?.youtubeVideoId, "yt-vid-abc123");
    assert.equal(uploadInitCalls, 1);
  } finally {
    if (prevDir === undefined) delete process.env.ULTRON_STUDIO_ARTIFACTS_DIR;
    else process.env.ULTRON_STUDIO_ARTIFACTS_DIR = prevDir;
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("Task A: Incremental YouTube upload OAuth never includes drive.file and reports accurate status", async () => {
  const prevClientId = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "primary-yt-client.apps.googleusercontent.com";
  try {
    const authUrl = buildGoogleAuthUrl({
      baseUrl: "https://ultron.example.com",
      state: "upload-nonce-1",
      includeYouTubeUpload: true,
      incrementalOnly: true,
    });
    assert.ok(authUrl);
    const parsed = new URL(authUrl);
    const scopes = (parsed.searchParams.get("scope") || "").split(" ");
    assert.deepEqual(scopes, [YOUTUBE_UPLOAD_SCOPE]);
    assert.ok(!scopes.includes(GOOGLE_DRIVE_FILE_SCOPE));
    assert.equal(parsed.searchParams.get("include_granted_scopes"), "true");
  } finally {
    if (prevClientId === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = prevClientId;
  }

  const disconnected = await getYouTubePublishingAuthStatus({
    getYouTubeAuth: async () => ({ session: null, accessToken: null }),
  });
  assert.equal(disconnected.status, "not_connected");
  assert.equal(disconnected.hasUploadScope, false);

  const missingScope = await getYouTubePublishingAuthStatus({
    getYouTubeAuth: async () => ({
      accessToken: "tok",
      session: {
        accessToken: "tok",
        expiresAt: Date.now() + 60_000,
        scopes: ["https://www.googleapis.com/auth/youtube.readonly"],
        email: "creator@example.com",
      },
    }),
  });
  assert.equal(missingScope.status, "authorization_required");
  assert.equal(missingScope.hasUploadScope, false);
  assert.equal(missingScope.email, "creator@example.com");

  const connected = await getYouTubePublishingAuthStatus({
    getYouTubeAuth: async () => ({
      accessToken: "tok",
      session: {
        accessToken: "tok",
        expiresAt: Date.now() + 60_000,
        scopes: [
          "https://www.googleapis.com/auth/youtube.readonly",
          YOUTUBE_UPLOAD_SCOPE,
        ],
        email: "creator@example.com",
      },
    }),
  });
  assert.equal(connected.status, "connected");
  assert.equal(connected.hasUploadScope, true);
});

test("Task 1 & 2: Approved idea auto-starts exactly one Shorts 9:16 30fps job and prevents duplicate dispatch", async () => {
  const preview916 = resolvePresetDimensions("preview_480p", "9:16");
  assert.deepEqual(
    { width: preview916.width, height: preview916.height, fps: preview916.fps },
    { width: 480, height: 854, fps: 30 }
  );
  const final916 = resolvePresetDimensions("final_shorts_1080x1920", "9:16");
  assert.deepEqual(
    { width: final916.width, height: final916.height, fps: final916.fps },
    { width: 1080, height: 1920, fps: 30 }
  );

  const idea = makeIdea({
    format: "3d_animated_short",
    productionBrief: {
      ...makeIdea().productionBrief,
      targetAspectRatio: "9:16",
      targetDurationSeconds: 45,
    },
  });
  let jobsDb: ProductionJob[] = [];
  const storeDeps = {
    read: async () => jobsDb,
    write: async (next: ProductionJob[]) => {
      jobsDb = next;
    },
  };

  // First call creates 1 job; second call does not duplicate
  const first = await ensureProductionStartedForApprovedIdea(
    { ideaId: idea.id },
    { storeDeps, getIdeaById: async () => idea, onRunLocal: () => {} }
  );
  assert.ok(first.job);
  assert.equal(first.alreadyExisted, false);
  assert.equal(jobsDb.length, 1);
  assert.equal(jobsDb[0].aspectRatio, "9:16");

  const second = await ensureProductionStartedForApprovedIdea(
    { ideaId: idea.id },
    { storeDeps, getIdeaById: async () => idea, onRunLocal: () => {} }
  );
  assert.equal(second.alreadyExisted, true);
  assert.equal(second.job?.id, first.job?.id);
  assert.equal(jobsDb.length, 1);
});

test("Task 3 & 4: Studio context summary, chat injection, and latency/failure resilience", async () => {
  assert.equal(mentionsYouTubeStudio("hi ultron"), false);
  assert.equal(mentionsYouTubeStudio("which videos are approved for publishing?"), true);

  const summary = await buildStudioContextSummary({
    readStrategy: async () => ({
      ideas: [makeIdea({ status: "approved", title: "Quantum Hooks Short" })],
    }),
    readJobs: async () => [makeReadyJob({ ideaTitle: "Quantum Hooks Short" })],
    readNotifications: async () => [],
    readDrive: async () => null,
  });
  assert.match(summary, /Quantum Hooks Short/);
  assert.match(summary, /Awaiting Your Review \(1\)/);

  // Ordinary chat skips Studio context & does not block on Studio failure
  let capturedStudioCtx: string | undefined;
  const fastRes = await handleChatPost(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hi", memories: [] }),
    }),
    {
      capabilitiesOverride: buildDefaultCapabilitySnapshot(),
      getGoogleAuth: async () => ({ session: null, accessToken: null }),
      readVaultComms: async () => [],
      getStudioContext: async () => {
        throw new Error("should not be called for ordinary greeting");
      },
      generateReply: async (p) => {
        capturedStudioCtx = p.studioContext;
        return {
          reply: "Good afternoon, Sir.",
          spokenReply: "Good afternoon, Sir.",
          memoriesToSave: [],
          calendarProposal: null,
          commsProposal: null,
          callProposal: null,
          computerProposal: null,
        };
      },
    }
  );
  assert.equal(fastRes.status, 200);
  assert.equal(capturedStudioCtx, undefined);

  // Studio question injects context and stays usable even if Studio retrieval fails
  const studioRes = await handleChatPost(
    new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "What stage is my YouTube video production at?",
        memories: [],
      }),
    }),
    {
      capabilitiesOverride: buildDefaultCapabilitySnapshot(),
      getGoogleAuth: async () => ({ session: null, accessToken: null }),
      readVaultComms: async () => [],
      getStudioContext: async () => {
        throw new Error("Vault temporarily locked");
      },
      generateReply: async (p) => {
        capturedStudioCtx = p.studioContext;
        return {
          reply: "Checking Studio status.",
          spokenReply: "Checking Studio status.",
          memoriesToSave: [],
          calendarProposal: null,
          commsProposal: null,
          callProposal: null,
          computerProposal: null,
        };
      },
    }
  );
  assert.equal(studioRes.status, 200);
  assert.match(String(capturedStudioCtx), /unavailable/i);
});

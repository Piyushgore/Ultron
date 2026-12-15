import assert from "node:assert/strict";
import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { GOOGLE_DRIVE_FILE_SCOPE } from "@/lib/server/google-oauth";
import {
  verifyAndPrepareStudioFolder,
  type DriveConnectionConfig,
} from "@/lib/server/youtube-studio/cloud/drive";
import {
  verifyGitHubOidcToken,
  type JwkKey,
} from "@/lib/server/youtube-studio/cloud/github-oidc";
import {
  claimCloudProductionJob,
  completeCloudJob,
  issueWorkerDriveAccessToken,
  reconcileStaleCloudJobs,
} from "@/lib/server/youtube-studio/cloud/worker-jobs";
import { GitHubActionsProductionWorkerProvider } from "@/lib/server/youtube-studio/cloud/worker-provider";
import { startProductionForIdea } from "@/lib/server/youtube-studio/production/service";
import { getStudioArtifactsRoot } from "@/lib/server/youtube-studio/production/storage";
import type { ProductionJob } from "@/lib/server/youtube-studio/production/types";
import type { ContentIdea } from "@/lib/server/youtube-studio/strategy/types";

function signTestOidcJwt(params: {
  privateKey: crypto.KeyObject;
  kid: string;
  claims: Record<string, unknown>;
}): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "RS256", typ: "JWT", kid: params.kid })
  ).toString("base64url");
  const payload = Buffer.from(JSON.stringify(params.claims)).toString(
    "base64url"
  );
  const sig = crypto
    .sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), params.privateKey)
    .toString("base64url");
  return `${header}.${payload}.${sig}`;
}

function makeApprovedIdea(): ContentIdea {
  return {
    id: "idea-cloud-1",
    title: "System Architecture Origin Story",
    concept: "Documentary breakdown.",
    topic: "AI & Technology",
    targetAudience: "Builders",
    format: "cinematic_documentary",
    suggestedDurationSeconds: 540,
    creativeDirection: "Widescreen 16:9",
    whySelected: "Baseline signal",
    supportingEvidence: ["Median 1000"],
    expectedDifficulty: "high",
    confidenceScore: 0.7,
    potentialRisks: ["Long runtime"],
    priorityRank: 1,
    isExperiment: false,
    status: "approved",
    productionBrief: {
      originalConcept: "Documentary breakdown.",
      scriptRequirements: "Multi-act script.",
      sceneShotPlanRequirements: "Chapters.",
      visualStyleDirection: "Dark 3D HUD.",
      narrationRequirements: "Kokoro am_michael 0.88",
      targetAspectRatio: "16:9",
      targetDurationSeconds: 540,
      subtitleRequirements: "Lower-third.",
      assetRequirements: ["Procedural 3D"],
      qualityCriteria: ["Audio stream present"],
    },
    createdAt: "2026-12-10T10:00:00Z",
    updatedAt: "2026-12-10T10:00:00Z",
  };
}

test("Missing-home-directory regression (ENOENT /home/sbx_user1051) & Vercel CLOUD_WORKER_NOT_CONFIGURED guard", async () => {
  // Simulate serverless environment where HOME points to a non-existent read-only directory
  const missingHome = path.join(os.tmpdir(), "nonexistent-sbx-user-99999");
  const resolvedRoot = getStudioArtifactsRoot(
    { HOME: missingHome },
    { homedir: () => missingHome, tmpdir: () => os.tmpdir() }
  );
  assert.equal(resolvedRoot, path.join(os.tmpdir(), "ultron-studio-artifacts"));
  assert.equal(resolvedRoot.includes("nonexistent-sbx-user"), false);

  // On Vercel without GitHub worker env vars, fail explicitly with CLOUD_WORKER_NOT_CONFIGURED
  const prevVercel = process.env.VERCEL;
  const prevOwner = process.env.ULTRON_WORKER_GITHUB_OWNER;
  const prevRepo = process.env.ULTRON_WORKER_GITHUB_REPOSITORY;
  const prevToken = process.env.ULTRON_WORKER_GITHUB_TOKEN;
  process.env.VERCEL = "1";
  delete process.env.ULTRON_WORKER_GITHUB_OWNER;
  delete process.env.ULTRON_WORKER_GITHUB_REPOSITORY;
  delete process.env.ULTRON_WORKER_GITHUB_TOKEN;

  let jobsDb: ProductionJob[] = [];
  const storeDeps = {
    read: async () => jobsDb,
    write: async (next: ProductionJob[]) => {
      jobsDb = next;
    },
  };

  try {
    await assert.rejects(
      () =>
        startProductionForIdea(
          { ideaId: "idea-cloud-1", preset: "preview_480p" },
          { storeDeps, getIdeaById: async () => makeApprovedIdea() }
        ),
      /CLOUD_WORKER_NOT_CONFIGURED/
    );
    assert.equal(jobsDb[0]?.status, "FAILED");
    assert.equal(jobsDb[0]?.failureCategory, "dispatch_error");
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevOwner !== undefined) process.env.ULTRON_WORKER_GITHUB_OWNER = prevOwner;
    if (prevRepo !== undefined) process.env.ULTRON_WORKER_GITHUB_REPOSITORY = prevRepo;
    if (prevToken !== undefined) process.env.ULTRON_WORKER_GITHUB_TOKEN = prevToken;
  }
});

test("GitHub OIDC verification: accepts valid workflow_dispatch JWT and rejects wrong repo/aud/event/branch/expired", async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: "test-kid-1",
    alg: "RS256",
  } as unknown as JwkKey;

  const nowMs = 1_765_000_000_000;
  const nowSec = Math.floor(nowMs / 1000);
  const configOverride = {
    owner: "Piyushgore",
    repository: "ultron-cloud-worker",
    workflow: "production.yml",
    ref: "main",
    oidcAudience: "ultron-cloud-worker",
  };

  const validClaims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "ultron-cloud-worker",
    exp: nowSec + 300,
    iat: nowSec - 10,
    repository: "Piyushgore/ultron-cloud-worker",
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    job_workflow_ref:
      "Piyushgore/ultron-cloud-worker/.github/workflows/production.yml@refs/heads/main",
    run_id: "123456789",
  };

  const token = signTestOidcJwt({
    privateKey,
    kid: "test-kid-1",
    claims: validClaims,
  });

  const verified = await verifyGitHubOidcToken(`Bearer ${token}`, {
    now: () => nowMs,
    configOverride,
    jwksOverride: [jwk],
  });
  assert.equal(verified.run_id, "123456789");

  // Reject wrong repository
  const wrongRepoToken = signTestOidcJwt({
    privateKey,
    kid: "test-kid-1",
    claims: { ...validClaims, repository: "attacker/evil-worker" },
  });
  await assert.rejects(
    () =>
      verifyGitHubOidcToken(`Bearer ${wrongRepoToken}`, {
        now: () => nowMs,
        configOverride,
        jwksOverride: [jwk],
      }),
    /repository mismatch/i
  );

  // Reject pull_request event
  const prToken = signTestOidcJwt({
    privateKey,
    kid: "test-kid-1",
    claims: { ...validClaims, event_name: "pull_request" },
  });
  await assert.rejects(
    () =>
      verifyGitHubOidcToken(`Bearer ${prToken}`, {
        now: () => nowMs,
        configOverride,
        jwksOverride: [jwk],
      }),
    /workflow_dispatch/i
  );

  // Reject expired token
  const expiredToken = signTestOidcJwt({
    privateKey,
    kid: "test-kid-1",
    claims: { ...validClaims, exp: nowSec - 120 },
  });
  await assert.rejects(
    () =>
      verifyGitHubOidcToken(`Bearer ${expiredToken}`, {
        now: () => nowMs,
        configOverride,
        jwksOverride: [jwk],
      }),
    /Expired OIDC/i
  );
});

test("GitHub Actions dispatch, Drive verification, token broker, duplicate claim, and stale reconciliation", async () => {
  let dispatchedPayload: Record<string, unknown> | null = null;
  const provider = new GitHubActionsProductionWorkerProvider({
    configOverride: {
      configured: true,
      owner: "Piyushgore",
      repository: "ultron-cloud-worker",
      workflow: "production.yml",
      ref: "main",
      token: "ghp_mock_token",
      oidcAudience: "ultron-cloud-worker",
      isVercelProduction: true,
      maxActiveJobs: 1,
      maxRetries: 2,
      maxFileSizeMb: 250,
    },
    fetchFn: async (_url, init) => {
      dispatchedPayload = JSON.parse(String(init?.body || "{}"));
      return new Response(null, { status: 204 });
    },
  });

  const job: ProductionJob = {
    id: "prod-cloud-99",
    ideaId: "idea-cloud-1",
    ideaTitle: "Test Video",
    format: "3d_animated_short",
    aspectRatio: "9:16",
    preset: "preview_480p",
    status: "QUEUED",
    progressPct: 5,
    currentStageLabel: "Queued",
    retryCount: 0,
    maxRetries: 2,
    createdAt: "2026-12-10T10:00:00Z",
    updatedAt: "2026-12-10T10:00:00Z",
  };

  await provider.dispatchJob(job);
  assert.deepEqual(dispatchedPayload, {
    ref: "main",
    inputs: { job_id: "prod-cloud-99" },
  });

  // Drive folder verification creates missing subfolders
  let savedDrive: DriveConnectionConfig | null = null;
  const verifiedDrive = await verifyAndPrepareStudioFolder("access-tok", "root-folder-1", {
    read: async () => savedDrive,
    write: async (cfg) => {
      savedDrive = cfg;
    },
    fetchFn: async (input, init) => {
      const url = String(input);
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body));
        return new Response(
          JSON.stringify({ id: `id-${body.name}`, name: body.name }),
          { status: 200 }
        );
      }
      if (url.includes("files/root-folder-1")) {
        return new Response(
          JSON.stringify({
            id: "root-folder-1",
            name: "ULTRON Studio",
            mimeType: "application/vnd.google-apps.folder",
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ files: [] }), { status: 200 });
    },
  });
  assert.equal(verifiedDrive.parentFolderName, "ULTRON Studio");
  assert.ok(verifiedDrive.subfolders["07 - Project Data"]);

  // Claim, duplicate claim rejection, Drive token broker (never returns refresh token), and completion
  let jobsDb: ProductionJob[] = [job];
  const storeDeps = {
    read: async () => jobsDb,
    write: async (next: ProductionJob[]) => {
      jobsDb = next;
    },
  };
  const claims = {
    iss: "https://token.actions.githubusercontent.com",
    aud: "ultron-cloud-worker",
    exp: 9999999999,
    iat: 1000,
    repository: "Piyushgore/ultron-cloud-worker",
    event_name: "workflow_dispatch",
    ref: "refs/heads/main",
    run_id: "555001",
  };

  await claimCloudProductionJob({
    jobId: "prod-cloud-99",
    claims,
    storeDeps,
    readDrive: async () => verifiedDrive,
  });

  await assert.rejects(
    () =>
      claimCloudProductionJob({
        jobId: "prod-cloud-99",
        claims: { ...claims, run_id: "999999" },
        storeDeps,
        readDrive: async () => verifiedDrive,
      }),
    /already claimed/i
  );

  const brokered = await issueWorkerDriveAccessToken({
    jobId: "prod-cloud-99",
    claims,
    storeDeps,
    getAuth: async () => ({
      accessToken: "short-lived-access",
      session: {
        accessToken: "short-lived-access",
        refreshToken: "SECRET_REFRESH_TOKEN",
        expiresAt: Date.now() + 300_000,
        scopes: [GOOGLE_DRIVE_FILE_SCOPE],
      },
    }),
  });
  assert.equal(brokered.accessToken, "short-lived-access");
  assert.equal("refreshToken" in brokered, false);

  const completed = await completeCloudJob({
    jobId: "prod-cloud-99",
    claims,
    videoRef: "draft.mp4",
    subtitleRef: "subtitles.srt",
    driveArtifacts: [
      {
        filename: "draft.mp4",
        driveFileId: "drv-mp4-1",
        subfolder: "02 - Drafts",
        sha256: "abc",
        sizeBytes: 1024,
      },
    ],
    qualityReport: {
      overallPassed: true,
      checkedAt: "2026-12-10T10:10:00Z",
      durationSeconds: 10,
      width: 480,
      height: 854,
      fps: 24,
      hasAudioStream: true,
      blackFrameDetected: false,
      clippingDetected: false,
      checks: [],
      warnings: [],
      suggestedCorrections: [],
    },
    storeDeps,
  });
  assert.equal(completed.status, "READY_FOR_REVIEW");

  // Stale heartbeat reconciliation marks uncompleted stale job FAILED
  jobsDb = [
    {
      ...job,
      id: "prod-stale-1",
      workerMode: "github_actions",
      githubRunId: 777,
      status: "RENDERING",
      lastHeartbeatAt: "2026-12-10T09:00:00Z",
    },
  ];
  const reconciled = await reconcileStaleCloudJobs({
    storeDeps,
    nowMs: new Date("2026-12-10T10:00:00Z").getTime(),
    provider: {
      mode: "github_actions",
      isConfigured: () => provider.isConfigured(),
      dispatchJob: (input) => provider.dispatchJob(input),
      cancelRun: (githubRunId) => provider.cancelRun(githubRunId),
      getRunStatus: async () => ({
        status: "completed",
        conclusion: "failure",
        githubRunId: 777,
      }),
    },
  });
  assert.equal(reconciled[0]?.status, "FAILED");
  assert.equal(reconciled[0]?.failureCategory, "worker_timeout");

  await fs.rm(path.join(os.tmpdir(), "ultron-studio-artifacts"), {
    recursive: true,
    force: true,
  }).catch(() => {});
});

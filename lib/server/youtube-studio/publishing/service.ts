import crypto from "node:crypto";
import { promises as fs } from "node:fs";
import {
  YOUTUBE_UPLOAD_SCOPE,
  getValidGoogleAccessToken,
} from "@/lib/server/google-oauth";
import { fetchDriveFileResponse } from "../cloud/drive";
import { getValidDriveAccessToken } from "../cloud/drive-oauth";
import { resolveSafeArtifactPath } from "../production/storage";
import {
  getProductionJob,
  saveProductionJob,
  type ProductionStoreDeps,
} from "../production/store";
import type {
  ProductionJob,
  YouTubeMetadataPackage,
} from "../production/types";
import {
  generateYouTubeMetadataPackage,
  validateYouTubeMetadata,
} from "./metadata";

export interface PublishingServiceDeps {
  storeDeps?: ProductionStoreDeps;
  getYouTubeAuth?: typeof getValidGoogleAccessToken;
  getDriveAuth?: typeof getValidDriveAccessToken;
  fetchFn?: typeof fetch;
  now?: () => Date;
}

export interface YouTubePublishingAuthStatus {
  status:
    | "connected"
    | "not_connected"
    | "authorization_required"
    | "authorization_failed";
  hasUploadScope: boolean;
  email: string | null;
  authorizeUrl: string;
  requiredScope: string;
  message: string;
}

export async function getYouTubePublishingAuthStatus(
  deps: Pick<PublishingServiceDeps, "getYouTubeAuth"> = {}
): Promise<YouTubePublishingAuthStatus> {
  const { session, accessToken } = await (
    deps.getYouTubeAuth ?? getValidGoogleAccessToken
  )();
  const authorizeUrl = "/api/auth/google?upload=1&next=/studio";

  if (!session || !accessToken) {
    return {
      status: "not_connected",
      hasUploadScope: false,
      email: session?.email || null,
      authorizeUrl,
      requiredScope: YOUTUBE_UPLOAD_SCOPE,
      message: "Connect your Google account and grant YouTube upload permission.",
    };
  }

  const hasUploadScope = session.scopes.includes(YOUTUBE_UPLOAD_SCOPE);
  if (!hasUploadScope) {
    return {
      status: "authorization_required",
      hasUploadScope: false,
      email: session.email || null,
      authorizeUrl,
      requiredScope: YOUTUBE_UPLOAD_SCOPE,
      message:
        "Google account connected, but youtube.upload permission is required before publishing.",
    };
  }

  return {
    status: "connected",
    hasUploadScope: true,
    email: session.email || null,
    authorizeUrl,
    requiredScope: YOUTUBE_UPLOAD_SCOPE,
    message: "YouTube publishing authorization verified.",
  };
}

const PUBLISHABLE_REVIEW_STATES = new Set<ProductionJob["status"]>([
  "READY_FOR_REVIEW",
  "AWAITING_PUBLISH_APPROVAL",
  "APPROVED",
  "PUBLISH_FAILED",
]);

export async function ensureJobMetadataPackage(
  jobId: string,
  deps: PublishingServiceDeps = {}
): Promise<ProductionJob> {
  const job = await getProductionJob(jobId, deps.storeDeps);
  if (!job) throw new Error("Production job not found.");
  if (job.metadataPackage) return job;

  const pkg = generateYouTubeMetadataPackage({ job, now: deps.now });
  const next: ProductionJob = {
    ...job,
    metadataPackage: pkg,
    updatedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };
  await saveProductionJob(next, deps.storeDeps);
  return next;
}

export async function updateJobMetadataPackage(params: {
  jobId: string;
  patch: Partial<YouTubeMetadataPackage>;
  deps?: PublishingServiceDeps;
}): Promise<ProductionJob> {
  const deps = params.deps ?? {};
  const job = await ensureJobMetadataPackage(params.jobId, deps);
  if (job.status === "PUBLISHED" || job.status === "UPLOADING_TO_YOUTUBE") {
    throw new Error("Cannot edit metadata while uploading or after publishing.");
  }

  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  const current = job.metadataPackage!;
  const updatedPkg: YouTubeMetadataPackage = {
    ...current,
    ...params.patch,
    version: current.version + 1,
    updatedAt: nowIso,
  };

  const validation = validateYouTubeMetadata(updatedPkg);
  if (!validation.valid) {
    throw new Error(validation.errors.join(" "));
  }

  // Editing metadata invalidates any prior publish approval
  const nextStatus: ProductionJob["status"] =
    job.status === "APPROVED" ? "AWAITING_PUBLISH_APPROVAL" : job.status;

  const next: ProductionJob = {
    ...job,
    status: nextStatus,
    metadataPackage: updatedPkg,
    updatedAt: nowIso,
  };
  await saveProductionJob(next, deps.storeDeps);
  return next;
}

export async function requestPublishApproval(
  jobId: string,
  deps: PublishingServiceDeps = {}
): Promise<ProductionJob> {
  const job = await ensureJobMetadataPackage(jobId, deps);
  if (!PUBLISHABLE_REVIEW_STATES.has(job.status)) {
    throw new Error(
      `Job cannot enter publishing review from status ${job.status}.`
    );
  }
  const next: ProductionJob = {
    ...job,
    status: "AWAITING_PUBLISH_APPROVAL",
    updatedAt: (deps.now ?? (() => new Date()))().toISOString(),
  };
  await saveProductionJob(next, deps.storeDeps);
  return next;
}

export async function approveJobForPublishing(params: {
  jobId: string;
  metadataVersion: number;
  privacyStatus: "private" | "unlisted" | "public";
  scheduledPublishAt?: string | null;
  thumbnailApproved?: boolean;
  deps?: PublishingServiceDeps;
}): Promise<ProductionJob> {
  const deps = params.deps ?? {};
  const job = await ensureJobMetadataPackage(params.jobId, deps);
  if (!PUBLISHABLE_REVIEW_STATES.has(job.status)) {
    throw new Error(`Job cannot be approved in status ${job.status}.`);
  }
  const pkg = job.metadataPackage!;
  if (pkg.version !== params.metadataVersion) {
    throw new Error(
      `Metadata version mismatch (expected v${pkg.version}, got v${params.metadataVersion}). Refresh and review before approving.`
    );
  }

  const validation = validateYouTubeMetadata(pkg);
  if (!validation.valid) {
    throw new Error(validation.errors.join(" "));
  }

  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  const approvedPkg: YouTubeMetadataPackage = {
    ...pkg,
    thumbnailApproved:
      params.thumbnailApproved ?? pkg.thumbnailApproved,
    updatedAt: nowIso,
  };

  const next: ProductionJob = {
    ...job,
    status: "APPROVED",
    metadataPackage: approvedPkg,
    publishing: {
      ...job.publishing,
      privacyStatus: params.privacyStatus,
      scheduledPublishAt: params.scheduledPublishAt ?? null,
      approvedAt: nowIso,
      approvedMetadataVersion: approvedPkg.version,
      uploadIdempotencyKey:
        job.publishing?.uploadIdempotencyKey ||
        `yt-up-${job.id}-v${approvedPkg.version}-${crypto.randomUUID().slice(0, 8)}`,
      lastError: undefined,
    },
    updatedAt: nowIso,
  };
  await saveProductionJob(next, deps.storeDeps);
  return next;
}

async function loadVideoBufferForUpload(
  job: ProductionJob,
  deps: PublishingServiceDeps
): Promise<Buffer> {
  const file = job.videoRef || `${job.id}.mp4`;
  const driveMatch = (job.driveArtifacts || []).find((a) => a.filename === file);
  if (driveMatch?.driveFileId) {
    const { accessToken } = await (
      deps.getDriveAuth ?? getValidDriveAccessToken
    )();
    if (!accessToken) {
      throw new Error("Google Drive session is not connected for upload.");
    }
    const res = await fetchDriveFileResponse({
      accessToken,
      fileId: driveMatch.driveFileId,
      fetchFn: deps.fetchFn,
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch video from Google Drive (${res.status}).`);
    }
    return Buffer.from(await res.arrayBuffer());
  }

  const localPath = resolveSafeArtifactPath(job.id, file);
  return fs.readFile(localPath);
}

export async function publishApprovedJobToYouTube(params: {
  jobId: string;
  metadataVersion: number;
  deps?: PublishingServiceDeps;
}): Promise<ProductionJob> {
  const deps = params.deps ?? {};
  const fetchFn = deps.fetchFn ?? fetch;
  const nowFn = deps.now ?? (() => new Date());

  const job = await getProductionJob(params.jobId, deps.storeDeps);
  if (!job) throw new Error("Production job not found.");

  // Duplicate upload prevention
  if (job.status === "PUBLISHED" && job.publishing?.youtubeVideoId) {
    return job;
  }
  if (job.status === "UPLOADING_TO_YOUTUBE") {
    throw new Error("YouTube upload is already in progress for this job.");
  }

  // Strict authorization & metadata version check (never allow background auto-publish)
  const canRetryFailed =
    job.status === "PUBLISH_FAILED" && Boolean(job.publishing?.approvedAt);
  if (job.status !== "APPROVED" && !canRetryFailed) {
    throw new Error(
      `Publishing requires explicit operator approval (current status: ${job.status}).`
    );
  }
  const pkg = job.metadataPackage;
  if (!pkg || job.publishing?.approvedMetadataVersion !== params.metadataVersion || pkg.version !== params.metadataVersion) {
    throw new Error(
      "Approved metadata version mismatch. Re-approve the current metadata before publishing."
    );
  }

  const validation = validateYouTubeMetadata(pkg);
  if (!validation.valid) {
    throw new Error(validation.errors.join(" "));
  }

  const { session, accessToken } = await (
    deps.getYouTubeAuth ?? getValidGoogleAccessToken
  )();
  if (!session || !accessToken) {
    throw new Error(
      "YOUTUBE_UPLOAD_AUTH_REQUIRED: Primary Google/YouTube account is not connected. Authorize at /api/auth/google?upload=1&next=/studio."
    );
  }
  if (!session.scopes.includes(YOUTUBE_UPLOAD_SCOPE)) {
    throw new Error(
      "YOUTUBE_UPLOAD_AUTH_REQUIRED: YouTube publishing permission (youtube.upload) is missing. Click Connect YouTube Publishing (/api/auth/google?upload=1&next=/studio) first."
    );
  }

  // Preserve exact approved privacy status — NEVER silently change public to private/unlisted
  const privacyStatus = job.publishing.privacyStatus;
  const scheduledPublishAt = job.publishing.scheduledPublishAt || undefined;

  const uploadingJob: ProductionJob = {
    ...job,
    status: "UPLOADING_TO_YOUTUBE",
    currentStageLabel: "Uploading approved draft to YouTube",
    updatedAt: nowFn().toISOString(),
  };
  await saveProductionJob(uploadingJob, deps.storeDeps);

  try {
    const videoBytes = await loadVideoBufferForUpload(uploadingJob, deps);

    const snippet = {
      title: pkg.title,
      description: [pkg.description, pkg.hashtags.join(" ")].filter(Boolean).join("\n\n"),
      tags: pkg.tags,
      categoryId: pkg.categoryId || "28",
      defaultLanguage: pkg.defaultLanguage,
      defaultAudioLanguage: pkg.defaultAudioLanguage,
    };
    const statusBody: Record<string, unknown> = {
      privacyStatus,
      selfDeclaredMadeForKids: false,
    };
    if (scheduledPublishAt && privacyStatus === "private") {
      statusBody.publishAt = scheduledPublishAt;
    }

    const initRes = await fetchFn(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Length": String(videoBytes.byteLength),
          "X-Upload-Content-Type": "video/mp4",
        },
        body: JSON.stringify({ snippet, status: statusBody }),
      }
    );
    if (!initRes.ok) {
      const errText = await initRes.text().catch(() => "");
      throw new Error(
        `YouTube upload init failed (${initRes.status})${errText ? `: ${errText.slice(0, 200)}` : ""}`
      );
    }

    const uploadUrl = initRes.headers.get("location");
    if (!uploadUrl) {
      throw new Error("YouTube resumable upload did not return a Location header.");
    }

    const putRes = await fetchFn(uploadUrl, {
      method: "PUT",
      headers: {
        "Content-Type": "video/mp4",
        "Content-Length": String(videoBytes.byteLength),
      },
      body: new Uint8Array(videoBytes),
    });
    if (!putRes.ok) {
      const errText = await putRes.text().catch(() => "");
      throw new Error(
        `YouTube video transfer failed (${putRes.status})${errText ? `: ${errText.slice(0, 200)}` : ""}`
      );
    }

    const uploaded = (await putRes.json()) as { id?: string };
    const youtubeVideoId = String(uploaded.id || "");
    if (!youtubeVideoId) {
      throw new Error("YouTube upload succeeded without returning a video ID.");
    }

    const publishedAt = nowFn().toISOString();
    const publishedJob: ProductionJob = {
      ...uploadingJob,
      status: "PUBLISHED",
      currentStageLabel: "Published to YouTube",
      publishing: {
        ...uploadingJob.publishing!,
        privacyStatus,
        youtubeVideoId,
        youtubeUrl: `https://www.youtube.com/watch?v=${youtubeVideoId}`,
        publishedAt,
        approvedMetadataSnapshot: pkg,
        lastError: undefined,
      },
      updatedAt: publishedAt,
    };
    await saveProductionJob(publishedJob, deps.storeDeps);
    return publishedJob;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "YouTube upload failed.";
    const failedJob: ProductionJob = {
      ...uploadingJob,
      status: "PUBLISH_FAILED",
      currentStageLabel: "YouTube publishing failed (approved state preserved for retry)",
      publishing: {
        ...uploadingJob.publishing!,
        privacyStatus,
        lastError: msg,
      },
      updatedAt: nowFn().toISOString(),
    };
    await saveProductionJob(failedJob, deps.storeDeps);
    throw new Error(msg);
  }
}

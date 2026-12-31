import { NextResponse } from "next/server";
import { getDriveConnectionStatus } from "@/lib/server/youtube-studio/cloud/drive";
import { reconcileStaleCloudJobs } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import {
  GitHubActionsProductionWorkerProvider,
  selectProductionWorkerProvider,
} from "@/lib/server/youtube-studio/cloud/worker-provider";
import {
  cancelProductionJob,
  retryProductionJob,
  startProductionForIdea,
  updateProductionJobScript,
} from "@/lib/server/youtube-studio/production/service";
import {
  deleteProductionJobs,
  listProductionJobs,
} from "@/lib/server/youtube-studio/production/store";
import { getYouTubePublishingAuthStatus } from "@/lib/server/youtube-studio/publishing/service";
import type {
  CaptionMode,
  ProductionScript,
  RenderPresetId,
} from "@/lib/server/youtube-studio/production/types";

export async function GET() {
  try {
    const cloudProvider = new GitHubActionsProductionWorkerProvider();
    const activeProvider = selectProductionWorkerProvider({
      onRunLocal: () => {},
    });
    const providerAvailability = activeProvider.isConfigured();
    const [jobs, driveStatus, youtubePublishing] = await Promise.all([
      reconcileStaleCloudJobs({ provider: cloudProvider }),
      getDriveConnectionStatus(),
      getYouTubePublishingAuthStatus(),
    ]);

    return NextResponse.json(
      {
        jobs,
        cloudStatus: {
          workerMode: activeProvider.mode,
          configured: providerAvailability.available,
          reason: providerAvailability.reason || null,
          drive: driveStatus,
          youtubePublishing,
        },
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    );
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to load production jobs.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "start") {
      const ideaId = String(body?.ideaId || "").trim();
      if (!ideaId) {
        return NextResponse.json(
          { error: "ideaId is required." },
          { status: 400 }
        );
      }
      const preset = body?.preset as RenderPresetId | undefined;
      const narrationProviderOverride =
        body?.narrationProviderOverride === "elevenlabs" ||
        body?.narrationProviderOverride === "kokoro_cloud" ||
        body?.narrationProviderOverride === "piper_cloud" ||
        body?.narrationProviderOverride === "kokoro_local" ||
        body?.narrationProviderOverride === "piper_local"
          ? body.narrationProviderOverride
          : undefined;
      const narrationVoiceOverride =
        typeof body?.narrationVoiceOverride === "string" &&
        body.narrationVoiceOverride.trim()
          ? body.narrationVoiceOverride.trim()
          : undefined;
      const captionMode: CaptionMode =
        body?.captionMode === "none" ? "none" : "word_by_word";
      const languageOverride =
        body?.languageOverride === "english" ||
        body?.languageOverride === "hindi" ||
        body?.languageOverride === "hinglish"
          ? body.languageOverride
          : undefined;
      const job = await startProductionForIdea({
        ideaId,
        preset,
        captionMode,
        languageOverride,
        narrationProviderOverride,
        narrationVoiceOverride,
      });
      const jobs = await listProductionJobs();
      return NextResponse.json({ job, jobs }, { status: 200 });
    }

    if (action === "cancel") {
      const jobId = String(body?.jobId || "").trim();
      if (!jobId) {
        return NextResponse.json(
          { error: "jobId is required." },
          { status: 400 }
        );
      }
      const job = await cancelProductionJob(jobId);
      const jobs = await listProductionJobs();
      return NextResponse.json({ job, jobs }, { status: 200 });
    }

    if (action === "retry") {
      const jobId = String(body?.jobId || "").trim();
      if (!jobId) {
        return NextResponse.json(
          { error: "jobId is required." },
          { status: 400 }
        );
      }
      const job = await retryProductionJob(jobId);
      const jobs = await listProductionJobs();
      return NextResponse.json({ job, jobs }, { status: 200 });
    }

    if (action === "update_script") {
      const jobId = String(body?.jobId || "").trim();
      const script = body?.script as ProductionScript | undefined;
      if (!jobId || !script) {
        return NextResponse.json(
          { error: "jobId and script are required." },
          { status: 400 }
        );
      }
      const job = await updateProductionJobScript({ jobId, script });
      const jobs = await listProductionJobs();
      return NextResponse.json({ job, jobs }, { status: 200 });
    }

    return NextResponse.json(
      { error: "Unsupported production action." },
      { status: 400 }
    );
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Production request failed.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

export async function DELETE(request: Request) {
  try {
    const body = (await request.json().catch(() => ({}))) as {
      jobIds?: unknown;
      deleteDriveDrafts?: boolean;
    };
    const jobIds = Array.isArray(body.jobIds)
      ? body.jobIds.map((id) => String(id).trim()).filter(Boolean)
      : [];

    if (jobIds.length === 0) {
      return NextResponse.json(
        { error: "At least one jobId is required." },
        { status: 400 }
      );
    }

    const result = await deleteProductionJobs({
      jobIds,
      deleteDriveDrafts: Boolean(body.deleteDriveDrafts),
    });

    if (result.deletedIds.length === 0 && result.skippedActiveIds.length > 0) {
      return NextResponse.json(
        {
          error: "Active production jobs cannot be deleted while running.",
          code: "ACTIVE_JOB_DELETE_BLOCKED",
          ...result,
        },
        { status: 409 }
      );
    }

    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (error) {
    const msg =
      error instanceof Error
        ? error.message
        : "Failed to delete production history.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { listProductionJobs } from "@/lib/server/youtube-studio/production/store";
import {
  approveJobForPublishing,
  ensureJobMetadataPackage,
  publishApprovedJobToYouTube,
  requestPublishApproval,
  updateJobMetadataPackage,
} from "@/lib/server/youtube-studio/publishing/service";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");
    const jobId = String(body?.jobId || "").trim();
    if (!jobId) {
      return NextResponse.json(
        { error: "jobId is required." },
        { status: 400 }
      );
    }

    let job;
    if (action === "generate_metadata") {
      job = await ensureJobMetadataPackage(jobId);
    } else if (action === "update_metadata") {
      job = await updateJobMetadataPackage({
        jobId,
        patch: body?.patch || {},
      });
    } else if (action === "request_approval") {
      job = await requestPublishApproval(jobId);
    } else if (action === "approve") {
      job = await approveJobForPublishing({
        jobId,
        metadataVersion: Number(body?.metadataVersion),
        privacyStatus: (body?.privacyStatus || "private") as
          | "private"
          | "unlisted"
          | "public",
        scheduledPublishAt: body?.scheduledPublishAt ?? null,
        thumbnailApproved: Boolean(body?.thumbnailApproved),
      });
    } else if (action === "publish") {
      job = await publishApprovedJobToYouTube({
        jobId,
        metadataVersion: Number(body?.metadataVersion),
      });
    } else {
      return NextResponse.json(
        { error: "Unsupported publishing action." },
        { status: 400 }
      );
    }

    const jobs = await listProductionJobs();
    return NextResponse.json({ job, jobs }, { status: 200 });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Publishing operation failed.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

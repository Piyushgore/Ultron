import { NextResponse } from "next/server";
import { completeCloudJob } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";
import type {
  DriveArtifactRecord,
  ProductionJob,
  ProductionScript,
  QualityReport,
} from "@/lib/server/youtube-studio/production/types";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest<{
    jobId?: string;
    videoRef?: string;
    subtitleRef?: string;
    qualityReport?: QualityReport;
    driveArtifacts?: DriveArtifactRecord[];
    script?: ProductionScript;
    narrationProviderUsed?: ProductionJob["narrationProviderUsed"];
  }>(request);
  if (!auth.ok) return auth.response;

  try {
    if (!auth.body.videoRef || !auth.body.qualityReport) {
      return NextResponse.json(
        { error: "videoRef and qualityReport are required." },
        { status: 400 }
      );
    }
    const completed = await completeCloudJob({
      jobId: auth.jobId,
      claims: auth.claims,
      videoRef: auth.body.videoRef,
      subtitleRef: auth.body.subtitleRef,
      qualityReport: auth.body.qualityReport,
      driveArtifacts: Array.isArray(auth.body.driveArtifacts)
        ? auth.body.driveArtifacts
        : [],
      script: auth.body.script,
      narrationProviderUsed: auth.body.narrationProviderUsed,
    });
    return NextResponse.json(
      { ok: true, status: completed.status },
      { status: 200 }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to complete job.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

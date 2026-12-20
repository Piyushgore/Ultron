import { NextResponse } from "next/server";
import { updateCloudJobProgress } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";
import type {
  ProductionJob,
  ProductionJobStatus,
  ProductionScript,
} from "@/lib/server/youtube-studio/production/types";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest<{
    jobId?: string;
    status?: ProductionJobStatus;
    progressPct?: number;
    currentStageLabel?: string;
    lastSuccessfulStage?: string;
    script?: ProductionScript;
    narrationProviderUsed?: ProductionJob["narrationProviderUsed"];
  }>(request);
  if (!auth.ok) return auth.response;

  try {
    const updated = await updateCloudJobProgress({
      jobId: auth.jobId,
      claims: auth.claims,
      status: auth.body.status || "RENDERING",
      progressPct: Number(auth.body.progressPct ?? 50),
      currentStageLabel: String(auth.body.currentStageLabel || "Running"),
      lastSuccessfulStage: auth.body.lastSuccessfulStage,
      script: auth.body.script,
      narrationProviderUsed: auth.body.narrationProviderUsed,
    });
    return NextResponse.json(
      { ok: true, status: updated.status, progressPct: updated.progressPct },
      { status: 200 }
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Failed to update progress.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

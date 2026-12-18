import { NextResponse } from "next/server";
import { failCloudJob } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";
import type { ProductionJob } from "@/lib/server/youtube-studio/production/types";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest<{
    jobId?: string;
    error?: string;
    failureCategory?: ProductionJob["failureCategory"];
    retryEligible?: boolean;
    pauseJob?: boolean;
  }>(request);
  if (!auth.ok) return auth.response;

  try {
    const failed = await failCloudJob({
      jobId: auth.jobId,
      claims: auth.claims,
      error: String(auth.body.error || "Cloud worker reported failure."),
      failureCategory: auth.body.failureCategory,
      retryEligible: auth.body.retryEligible,
      pauseJob: Boolean(auth.body.pauseJob),
    });
    return NextResponse.json({ ok: true, status: failed.status }, { status: 200 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Failed to record failure.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

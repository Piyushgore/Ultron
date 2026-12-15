import { NextResponse } from "next/server";
import { markCloudJobCancelled } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest(request);
  if (!auth.ok) return auth.response;

  try {
    const cancelled = await markCloudJobCancelled({
      jobId: auth.jobId,
      claims: auth.claims,
    });
    return NextResponse.json(
      { ok: true, status: cancelled.status },
      { status: 200 }
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Failed to confirm cancellation.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

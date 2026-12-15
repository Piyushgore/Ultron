import { NextResponse } from "next/server";
import { heartbeatCloudJob } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest(request);
  if (!auth.ok) return auth.response;

  try {
    const result = await heartbeatCloudJob({
      jobId: auth.jobId,
      claims: auth.claims,
    });
    return NextResponse.json(result, { status: 200 });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Heartbeat failed.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

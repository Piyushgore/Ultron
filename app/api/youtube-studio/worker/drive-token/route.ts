import { NextResponse } from "next/server";
import { issueWorkerDriveAccessToken } from "@/lib/server/youtube-studio/cloud/worker-jobs";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest(request);
  if (!auth.ok) return auth.response;

  try {
    const tokenInfo = await issueWorkerDriveAccessToken({
      jobId: auth.jobId,
      claims: auth.claims,
    });
    return NextResponse.json(tokenInfo, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Failed to issue Drive token.";
    return NextResponse.json({ error: msg }, { status: 403 });
  }
}

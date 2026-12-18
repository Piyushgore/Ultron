import { NextResponse } from "next/server";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";
import { getProductionJob } from "@/lib/server/youtube-studio/production/store";
import {
  NarrationPausedError,
  synthesizeSceneNarrationElevenLabs,
} from "@/lib/server/youtube-studio/voice/elevenlabs-studio";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest<{
    jobId?: string;
    text?: string;
    sceneIndex?: number;
  }>(request);
  if (!auth.ok) return auth.response;

  try {
    const job = await getProductionJob(auth.jobId);
    if (!job) {
      return NextResponse.json(
        { error: "Production job not found." },
        { status: 404 }
      );
    }
    if (job.status === "CANCELLED" || job.status === "PAUSED") {
      return NextResponse.json(
        { error: `Job is ${job.status}.`, pauseJob: true },
        { status: 409 }
      );
    }

    const claimRunId = Number(auth.claims.run_id);
    if (
      job.githubRunId !== undefined &&
      Number.isFinite(claimRunId) &&
      job.githubRunId !== claimRunId
    ) {
      return NextResponse.json(
        { error: "Job is owned by a different GitHub run." },
        { status: 403 }
      );
    }

    const text = String(auth.body.text || "").trim();
    if (!text) {
      return NextResponse.json(
        { error: "Narration text is required." },
        { status: 400 }
      );
    }

    const result = await synthesizeSceneNarrationElevenLabs({ text });
    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof NarrationPausedError) {
      return NextResponse.json(
        { error: err.message, code: err.code, pauseJob: true },
        { status: 402 }
      );
    }
    const msg =
      err instanceof Error ? err.message : "ElevenLabs worker narration failed.";
    return NextResponse.json(
      { error: msg, pauseJob: true },
      { status: 500 }
    );
  }
}

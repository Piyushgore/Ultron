import { NextResponse } from "next/server";
import { authenticateWorkerRequest } from "@/lib/server/youtube-studio/cloud/worker-route-auth";
import { getProductionJob } from "@/lib/server/youtube-studio/production/store";
import {
  NarrationPausedError,
  synthesizeSceneNarrationElevenLabs,
} from "@/lib/server/youtube-studio/voice/elevenlabs-studio";
import { getStudioNarrationSettings } from "@/lib/server/youtube-studio/voice/studio-narration-settings";

export async function POST(request: Request) {
  const auth = await authenticateWorkerRequest<{
    jobId?: string;
    text?: string;
    sceneIndex?: number;
    provider?: string;
    voiceId?: string;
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

    const settings = await getStudioNarrationSettings().catch(() => null);
    const selectedProvider =
      auth.body.provider ||
      job.narrationProviderOverride ||
      settings?.defaultProvider ||
      "elevenlabs";

    if (selectedProvider !== "elevenlabs") {
      return NextResponse.json(
        {
          error: `Selected narration provider '${selectedProvider}' is a local-only runtime and cannot run on cloud workers without local installation. Automatic fallback is disabled; switch provider to ElevenLabs or run locally.`,
          code: "PROVIDER_UNAVAILABLE_ON_CLOUD",
          pauseJob: true,
        },
        { status: 402 }
      );
    }

    const result = await synthesizeSceneNarrationElevenLabs({
      text,
      voiceIdOverride:
        (typeof auth.body.voiceId === "string" && auth.body.voiceId.trim()) ||
        job.narrationVoiceOverride ||
        undefined,
    });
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

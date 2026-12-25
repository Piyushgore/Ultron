import { NextResponse } from "next/server";
import {
  clearFeedbackCacheForTests,
  getPerformanceFeedbackReport,
  updateLearningConfiguration,
} from "@/lib/server/youtube-studio/feedback/service";
import type { LearningConfig } from "@/lib/server/youtube-studio/feedback/types";

export async function GET() {
  try {
    const report = await getPerformanceFeedbackReport();
    return NextResponse.json(report, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to load Phase 10 performance feedback.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "refresh") {
      clearFeedbackCacheForTests();
      const report = await getPerformanceFeedbackReport({ bypassCache: true });
      return NextResponse.json(report, { status: 200 });
    }

    if (action === "update_config") {
      const patch = (body?.config ?? {}) as Partial<LearningConfig>;
      const report = await updateLearningConfiguration(patch);
      return NextResponse.json(report, { status: 200 });
    }

    return NextResponse.json(
      { error: "Unsupported feedback action." },
      { status: 400 }
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to update Phase 10 learning config.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

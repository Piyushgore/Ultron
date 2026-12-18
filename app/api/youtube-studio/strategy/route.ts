import { NextResponse } from "next/server";
import { ensureProductionStartedForApprovedIdea } from "@/lib/server/youtube-studio/production/service";
import {
  generateContentPlan,
  getContentStrategyState,
  updateContentIdea,
  updateStrategyConfiguration,
} from "@/lib/server/youtube-studio/strategy/service";
import type {
  IdeaStatus,
  StrategyConfig,
  StrategyFormatId,
} from "@/lib/server/youtube-studio/strategy/types";

export async function GET() {
  try {
    const state = await getContentStrategyState();
    return NextResponse.json(state, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to load YouTube content strategy.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "generate") {
      const replacePlanned =
        typeof body?.replacePlanned === "boolean" ? body.replacePlanned : true;
      const state = await generateContentPlan({ replacePlanned });
      return NextResponse.json(state, { status: 200 });
    }

    if (action === "update_idea") {
      const ideaId = String(body?.ideaId || "").trim();
      if (!ideaId) {
        return NextResponse.json(
          { error: "ideaId is required." },
          { status: 400 }
        );
      }
      const state = await updateContentIdea({
        ideaId,
        status: body?.status as IdeaStatus | undefined,
        format: body?.format as StrategyFormatId | undefined,
        topic: typeof body?.topic === "string" ? body.topic : undefined,
        priorityRank:
          typeof body?.priorityRank === "number" ? body.priorityRank : undefined,
        userNotes:
          typeof body?.userNotes === "string" ? body.userNotes : undefined,
        laterPerformanceNotes:
          typeof body?.laterPerformanceNotes === "string"
            ? body.laterPerformanceNotes
            : undefined,
      });

      if (body?.status === "approved") {
        const prodResult = await ensureProductionStartedForApprovedIdea({
          ideaId,
        });
        return NextResponse.json(
          {
            ...state,
            productionJob: prodResult.job,
            productionError: prodResult.error || null,
          },
          { status: 200 }
        );
      }

      return NextResponse.json(state, { status: 200 });
    }

    if (action === "update_config") {
      const patch = (body?.config ?? {}) as Partial<StrategyConfig>;
      const state = await updateStrategyConfiguration(patch);
      return NextResponse.json(state, { status: 200 });
    }

    return NextResponse.json(
      { error: "Unsupported strategy action." },
      { status: 400 }
    );
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : "Failed to update YouTube content strategy.";
    const status = /cooldown/i.test(message) ? 429 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}

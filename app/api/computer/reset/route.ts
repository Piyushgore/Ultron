import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import {
  reconcileOutcomeUnknownTask,
  resetEmergencyStop,
} from "@/lib/server/computer/queue";
import {
  BudgetGuardError,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";

export async function POST(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }

  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "reset");

    if (action === "reconcile") {
      const taskId = String(body?.taskId || "").trim();
      const resolution = body?.resolution as
        | "completed"
        | "failed"
        | "aborted";
      if (
        !taskId ||
        !["completed", "failed", "aborted"].includes(resolution)
      ) {
        return NextResponse.json(
          { error: "taskId and valid resolution are required." },
          { status: 400 }
        );
      }
      const rec = await reconcileOutcomeUnknownTask({
        taskId,
        resolution,
        abortCode: body?.abortCode ? String(body.abortCode) : undefined,
      });
      if (!rec.ok) {
        return NextResponse.json(rec, { status: 409 });
      }
      return NextResponse.json(rec);
    }

    const res = await resetEmergencyStop();
    if (!res.ok) {
      return NextResponse.json(res, { status: 409 });
    }
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof BudgetGuardError) {
      return NextResponse.json(
        { error: err.message, code: err.code, budget: err.budget },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }
    if (err instanceof ComputerQueueUnavailableError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 503 }
      );
    }
    const msg = err instanceof Error ? err.message : "Reset failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

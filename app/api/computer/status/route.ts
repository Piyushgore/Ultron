import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { getComputerSystemStatus } from "@/lib/server/computer/queue";
import {
  BudgetGuardError,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";

export async function GET(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }

  const url = new URL(request.url);
  const taskId = url.searchParams.get("taskId") || undefined;

  try {
    const status = await getComputerSystemStatus({ taskId });
    return NextResponse.json({ ok: true, ...status });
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
    const msg =
      err instanceof Error ? err.message : "Failed to read computer status.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

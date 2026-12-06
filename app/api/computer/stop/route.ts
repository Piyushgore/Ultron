import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { triggerEmergencyStop } from "@/lib/server/computer/queue";
import { ComputerQueueUnavailableError } from "@/lib/server/computer/redis";

export async function POST() {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }

  try {
    const res = await triggerEmergencyStop({ reason: "USER_UI_STOP" });
    if (!res.ok || !res.killConfirmed) {
      const status =
        res.code === "EMERGENCY_STOP_RESERVE_EXHAUSTED" ? 429 : 503;
      return NextResponse.json(res, { status });
    }
    return NextResponse.json(res);
  } catch (err) {
    if (err instanceof ComputerQueueUnavailableError) {
      return NextResponse.json(
        {
          ok: false,
          killConfirmed: false,
          localStopRequired: true,
          error: err.message,
          code: err.code,
        },
        { status: 503 }
      );
    }
    const msg = err instanceof Error ? err.message : "Emergency stop failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import {
  BudgetGuardError,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";
import { recordHostHeartbeatAndClaim } from "@/lib/server/voip/outbound-queue";
import { verifyVoipHostAdminBearer } from "@/lib/server/voip/tokens";

export async function POST(request: Request) {
  const auth = verifyVoipHostAdminBearer(request);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error, code: auth.code },
      { status: auth.status }
    );
  }

  try {
    const body = (await request.json().catch(() => ({}))) as {
      hostId?: string;
      activeCallId?: string | null;
      connectedClients?: number;
      memoryRssMb?: number | null;
      uptimeSec?: number | null;
    };

    const result = await recordHostHeartbeatAndClaim({
      hostId: body.hostId || "linux-voip-host",
      activeCallId: body.activeCallId ?? null,
      connectedClients: body.connectedClients ?? 0,
      memoryRssMb: body.memoryRssMb ?? null,
      uptimeSec: body.uptimeSec ?? null,
    });

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof ComputerQueueUnavailableError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    if (err instanceof BudgetGuardError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Host poll failed." },
      { status: 500 }
    );
  }
}

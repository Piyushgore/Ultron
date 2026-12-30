import { NextResponse } from "next/server";
import {
  BudgetGuardError,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";
import {
  ackOutboundCallState,
  type OutboundCallStatus,
} from "@/lib/server/voip/outbound-queue";
import { verifyVoipHostAdminBearer } from "@/lib/server/voip/tokens";

const ALLOWED_ACK_STATUSES = new Set<OutboundCallStatus>([
  "ringing",
  "connecting",
  "connected",
  "missed",
  "rejected",
  "ended",
  "failed",
  "expired",
]);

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
      callId?: string;
      hostId?: string;
      status?: OutboundCallStatus;
      reason?: string;
      error?: string;
    };

    const callId = (body.callId || "").trim();
    const status = body.status;
    if (!callId || !status || !ALLOWED_ACK_STATUSES.has(status)) {
      return NextResponse.json(
        { error: "Valid callId and status are required.", code: "INVALID_ACK" },
        { status: 400 }
      );
    }

    const res = await ackOutboundCallState({
      callId,
      hostId: (body.hostId || "linux-voip-host").trim(),
      status,
      reason: body.reason,
      error: body.error,
    });

    if (!res.ok) {
      return NextResponse.json(
        {
          error:
            res.code === "CALL_OWNERSHIP_MISMATCH"
              ? "Call is owned by a different host."
              : "Outbound call not found.",
          code: res.code,
        },
        { status: res.code === "CALL_OWNERSHIP_MISMATCH" ? 403 : 404 }
      );
    }

    return NextResponse.json(
      { ok: true, call: res.call },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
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
      { error: err instanceof Error ? err.message : "Host ack failed." },
      { status: 500 }
    );
  }
}

import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import {
  BudgetGuardError,
  ComputerQueueUnavailableError,
} from "@/lib/server/computer/redis";
import {
  enqueueOutboundCall,
  getVoipHostHealth,
} from "@/lib/server/voip/outbound-queue";
import { getVoipConfig } from "@/lib/server/voip/tokens";

export async function POST(request: Request) {
  const authed = await isRequestAuthenticated();
  if (!authed) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const cfg = getVoipConfig();
  if (!cfg.wsConfigured || !cfg.turnConfigured) {
    return NextResponse.json(
      {
        error:
          "VoIP is not configured (set ULTRON_VOIP_WS_URL, ULTRON_VOIP_SECRET, and ULTRON_VOIP_ADMIN_TOKEN).",
        code: "VOIP_UNCONFIGURED",
      },
      { status: 503 }
    );
  }

  const body = (await request.json().catch(() => ({}))) as {
    reason?: string;
    idempotencyKey?: string;
    greetingText?: string;
  };
  const reason =
    typeof body?.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 140)
      : "ULTRON incoming audio call";

  try {
    const health = await getVoipHostHealth();
    const enqueued = await enqueueOutboundCall({
      reason,
      subject: "boss",
      idempotencyKey: body?.idempotencyKey,
      greetingText: body?.greetingText,
    });

    if (!enqueued.ok) {
      return NextResponse.json(
        {
          error: "A VoIP call is already active or ringing.",
          code: enqueued.code,
          call: enqueued.existingCall,
          hostOnline: health.online,
        },
        { status: 409 }
      );
    }

    return NextResponse.json(
      {
        ok: true,
        queued: true,
        deduplicated: enqueued.deduplicated,
        hostOnline: health.online,
        call: enqueued.call,
        message: health.online
          ? "Outbound call queued. Your Linux VoIP host will ring your device momentarily."
          : "Outbound call queued (60s TTL), but your Linux VoIP host heartbeat is currently offline.",
      },
      { status: 202, headers: { "Cache-Control": "no-store" } }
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
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to enqueue outbound VoIP call.",
      },
      { status: 500 }
    );
  }
}

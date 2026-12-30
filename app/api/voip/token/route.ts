import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import {
  getVoipConfig,
  issueVoipCallToken,
  issueVoipTurnSessionToken,
} from "@/lib/server/voip/tokens";
import type { VoipRole } from "@/lib/server/voip/types";

export async function POST(request: Request) {
  const authed = await isRequestAuthenticated();
  if (!authed) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const cfg = getVoipConfig();
  if (!cfg.wsConfigured) {
    return NextResponse.json(
      {
        error:
          "Linux VoIP WebSocket is not configured (set ULTRON_VOIP_WS_URL and ULTRON_VOIP_SECRET).",
        code: "VOIP_NOT_CONFIGURED",
      },
      { status: 503 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const role: VoipRole =
    body?.role === "ultron_host" || body?.role === "operator"
      ? body.role
      : "android_client";

  const { token, payload } = issueVoipCallToken({
    secret: cfg.secret,
    subject: "boss",
    role,
    ttlSeconds: 120,
  });
  const { turnToken, expiresAt: turnExpiresAt } = issueVoipTurnSessionToken({
    voipSecret: cfg.secret,
    subject: "boss",
    ttlSeconds: 1800,
  });

  return NextResponse.json(
    {
      token,
      expiresAt: payload.exp * 1000,
      turnToken,
      turnExpiresAt,
      wsUrl: cfg.wsUrl,
      iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

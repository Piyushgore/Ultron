import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { getVoipConfig } from "@/lib/server/voip/tokens";

export async function POST(request: Request) {
  const authed = await isRequestAuthenticated();
  if (!authed) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const cfg = getVoipConfig();
  if (!cfg.httpAdminConfigured) {
    return NextResponse.json(
      {
        error:
          "Incoming laptop-to-Android calls are not yet available through the HTTP route in Tailnet-only mode (ULTRON_VOIP_HTTP_URL is not configured; Redis outbound queue required).",
        code: "VOIP_HTTP_UNAVAILABLE_TAILNET_ONLY",
      },
      { status: 503 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const reason =
    typeof body?.reason === "string" && body.reason.trim()
      ? body.reason.trim().slice(0, 140)
      : "ULTRON incoming audio call";

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`${cfg.httpUrl}/admin/call/outbound`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.adminToken}`,
      },
      body: JSON.stringify({ reason }),
      signal: controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    return NextResponse.json(data, { status: res.status });
  } catch {
    return NextResponse.json(
      {
        error:
          "Cannot reach Linux VoIP server (laptop may be off or Tailscale disconnected).",
      },
      { status: 503 }
    );
  } finally {
    clearTimeout(timer);
  }
}

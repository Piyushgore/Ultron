import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { getVoipConfig } from "@/lib/server/voip/tokens";
import type { VoipServerStatus } from "@/lib/server/voip/types";

export async function GET() {
  const authed = await isRequestAuthenticated();
  if (!authed) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const cfg = getVoipConfig();
  if (!cfg.configured) {
    const status: VoipServerStatus = {
      online: false,
      laptopReachable: false,
      configured: false,
      reason:
        "VoIP server environment variables are not configured on this backend.",
    };
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${cfg.httpUrl}/admin/status`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${cfg.adminToken}`,
      },
      cache: "no-store",
      signal: controller.signal,
    });

    if (!res.ok) {
      const status: VoipServerStatus = {
        online: false,
        laptopReachable: true,
        configured: true,
        wsUrl: cfg.wsUrl,
        reason: `Linux VoIP server returned HTTP ${res.status}.`,
      };
      return NextResponse.json(status, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const data = (await res.json()) as Partial<VoipServerStatus>;
    return NextResponse.json(
      {
        online: Boolean(data.online),
        laptopReachable: true,
        configured: true,
        wsUrl: cfg.wsUrl,
        connectedClients: data.connectedClients ?? 0,
        activeCall: data.activeCall ?? null,
        memoryRssMb: data.memoryRssMb,
        uptimeSec: data.uptimeSec,
      } satisfies VoipServerStatus,
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    const status: VoipServerStatus = {
      online: false,
      laptopReachable: false,
      configured: true,
      wsUrl: cfg.wsUrl,
      reason:
        "Linux VoIP server is offline or your laptop is shut down / Tailscale is disconnected.",
    };
    return NextResponse.json(status, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } finally {
    clearTimeout(timer);
  }
}

import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { getVoipHostHealth } from "@/lib/server/voip/outbound-queue";
import { getVoipConfig } from "@/lib/server/voip/tokens";
import type { VoipServerStatus } from "@/lib/server/voip/types";

export async function GET() {
  const authed = await isRequestAuthenticated();
  if (!authed) {
    return NextResponse.json({ error: "Authentication required." }, { status: 401 });
  }

  const cfg = getVoipConfig();
  if (!cfg.httpAdminConfigured) {
    try {
      const health = await getVoipHostHealth();
      const status: VoipServerStatus = {
        online: health.online,
        laptopReachable: health.online,
        configured: cfg.wsConfigured,
        ...(cfg.wsConfigured ? { wsUrl: cfg.wsUrl } : {}),
        connectedClients: health.heartbeat?.connectedClients ?? 0,
        memoryRssMb: health.heartbeat?.memoryRssMb ?? undefined,
        uptimeSec: health.heartbeat?.uptimeSec ?? undefined,
        activeCall: health.activeCall
          ? {
              callId: health.activeCall.callId,
              direction: "outbound_to_android",
              state:
                health.activeCall.status === "queued" ||
                health.activeCall.status === "expired"
                  ? "idle"
                  : health.activeCall.status,
              reason: health.activeCall.reason,
              startedAt: health.activeCall.createdAt,
              updatedAt: health.activeCall.updatedAt,
              ...(health.activeCall.endedAt
                ? { endedAt: health.activeCall.endedAt }
                : {}),
            }
          : null,
        reason: health.online
          ? "Linux VoIP host is online via Redis heartbeat (Tailnet-only mode)."
          : cfg.wsConfigured
            ? "Linux VoIP host heartbeat is currently offline (laptop off, sleeping, or polling not configured)."
            : "VoIP WebSocket environment variables (ULTRON_VOIP_WS_URL and ULTRON_VOIP_SECRET) are not configured.",
      };
      return NextResponse.json(status, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    } catch {
      const status: VoipServerStatus = {
        online: false,
        laptopReachable: false,
        configured: cfg.wsConfigured,
        ...(cfg.wsConfigured ? { wsUrl: cfg.wsUrl } : {}),
        reason: cfg.wsConfigured
          ? "Direct HTTP status check is unavailable in Tailnet-only mode and Redis heartbeat is unconfigured."
          : "VoIP WebSocket environment variables (ULTRON_VOIP_WS_URL and ULTRON_VOIP_SECRET) are not configured.",
      };
      return NextResponse.json(status, {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      });
    }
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

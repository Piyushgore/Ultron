import { NextResponse, type NextRequest } from "next/server";
import { getAccessPasscodeConfig } from "@/lib/env";
import { ULTRON_AUTH_COOKIE, verifySignedAuthToken } from "@/lib/server/auth";
import { verifyAgentProxyHeaders } from "@/lib/server/computer/agent-auth";
import {
  verifyVoipHostAdminBearer,
  verifyVoipTurnAuthRequest,
} from "@/lib/server/voip/tokens";

const PUBLIC_API_PREFIXES = [
  "/api/health",
  "/api/auth/session",
  "/api/auth/unlock",
  "/api/auth/logout",
  "/api/auth/google/callback",
  "/api/auth/google/drive/callback",
  "/api/webhooks/",
];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (!pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  if (pathname.startsWith("/api/agent/")) {
    const check = verifyAgentProxyHeaders(request);
    if (!check.ok) {
      return NextResponse.json(
        { error: "Agent authentication failed.", code: check.code },
        { status: check.status }
      );
    }
    return NextResponse.next();
  }

  // Cloud production worker endpoints authenticate via GitHub OIDC JWT inside each route handler
  if (pathname.startsWith("/api/youtube-studio/worker/")) {
    return NextResponse.next();
  }

  // Linux VoIP host turn endpoint authenticates via dual-factor host bearer + signed Core user session proof
  if (pathname === "/api/voip/turn") {
    const check = verifyVoipTurnAuthRequest(request);
    if (!check.ok) {
      return NextResponse.json(
        { error: check.error, code: check.code },
        { status: check.status }
      );
    }
    return NextResponse.next();
  }

  // Linux VoIP host poll/ack endpoints authenticate via host admin bearer token
  if (pathname === "/api/voip/host/poll" || pathname === "/api/voip/host/ack") {
    const check = verifyVoipHostAdminBearer(request);
    if (!check.ok) {
      return NextResponse.json(
        { error: check.error, code: check.code },
        { status: check.status }
      );
    }
    return NextResponse.next();
  }

  if (PUBLIC_API_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return NextResponse.next();
  }

  const { configured } = getAccessPasscodeConfig();
  if (!configured) {
    if (process.env.NODE_ENV === "production") {
      return NextResponse.json(
        {
          error:
            "ULTRON_ACCESS_PASSCODE is not configured. Locked in fail-closed mode.",
          code: "PASSCODE_UNCONFIGURED",
        },
        { status: 401 }
      );
    }
    return NextResponse.next();
  }

  const token = request.cookies.get(ULTRON_AUTH_COOKIE)?.value;
  if (!verifySignedAuthToken(token)) {
    return NextResponse.json(
      { error: "Ultron Core is locked. Authenticate to access.", code: "LOCKED" },
      { status: 401 }
    );
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"],
};

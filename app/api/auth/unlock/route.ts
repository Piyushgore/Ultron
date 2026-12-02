import { NextResponse } from "next/server";
import { getAccessPasscodeConfig } from "@/lib/env";
import {
  checkUnlockRateLimit,
  clearFailedUnlockAttempts,
  getClientIdentifier,
  recordFailedUnlockAttempt,
  setAuthSessionCookie,
  verifyPasscode,
} from "@/lib/server/auth";

export async function POST(request: Request) {
  const { configured } = getAccessPasscodeConfig();
  if (!configured) {
    return NextResponse.json(
      {
        error:
          "Set ULTRON_ACCESS_PASSCODE (or ULTRON_PASSCODE_HASH) in environment variables first.",
        code: "PASSCODE_UNCONFIGURED",
      },
      { status: 503 }
    );
  }

  const clientId = getClientIdentifier(request);
  const limit = checkUnlockRateLimit(clientId);
  if (!limit.allowed) {
    return NextResponse.json(
      {
        error: `Too many failed attempts. Try again in ${limit.retryAfterSeconds}s.`,
        retryAfterSeconds: limit.retryAfterSeconds,
      },
      { status: 429 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const passcode = String(body?.passcode || "");

  if (!passcode || !verifyPasscode(passcode)) {
    recordFailedUnlockAttempt(clientId);
    return NextResponse.json(
      { error: "Invalid passcode, Boss." },
      { status: 401 }
    );
  }

  clearFailedUnlockAttempts(clientId);
  await setAuthSessionCookie();
  return NextResponse.json({ ok: true, authenticated: true });
}

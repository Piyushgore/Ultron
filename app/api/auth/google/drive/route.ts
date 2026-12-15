import crypto from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getBaseUrl } from "@/lib/env";
import { encryptPayload } from "@/lib/server/crypto";
import {
  DRIVE_OAUTH_STATE_COOKIE,
  buildDriveAuthUrl,
} from "@/lib/server/youtube-studio/cloud/drive-oauth";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const nextPath = url.searchParams.get("next") || "/studio";
  const safeNext =
    nextPath.startsWith("/") && !nextPath.startsWith("//")
      ? nextPath
      : "/studio";

  const baseUrl = getBaseUrl(request);
  const nonce = crypto.randomBytes(16).toString("hex");
  const authUrl = buildDriveAuthUrl({
    baseUrl,
    state: nonce,
  });

  if (!authUrl) {
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?drive_error=missing_drive_oauth_config`
    );
  }

  const cookieStore = await cookies();
  cookieStore.set(
    DRIVE_OAUTH_STATE_COOKIE,
    encryptPayload({ nonce, next: safeNext }),
    {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 600,
    }
  );

  return NextResponse.redirect(authUrl);
}

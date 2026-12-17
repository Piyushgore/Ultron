import crypto from "node:crypto";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getBaseUrl } from "@/lib/env";
import { encryptPayload } from "@/lib/server/crypto";
import {
  GOOGLE_STATE_COOKIE,
  buildGoogleAuthUrl,
} from "@/lib/server/google-oauth";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const includeWrite = url.searchParams.get("write") === "1";
  const includeGmail = url.searchParams.get("gmail") === "1";
  const includeYouTubeAnalytics = url.searchParams.get("analytics") === "1";
  const includeYouTubeUpload = url.searchParams.get("upload") === "1";
  const nextPath = url.searchParams.get("next") || "/";
  const safeNext = nextPath.startsWith("/") && !nextPath.startsWith("//")
    ? nextPath
    : "/";

  const baseUrl = getBaseUrl(request);
  const nonce = crypto.randomBytes(16).toString("hex");
  const authUrl = buildGoogleAuthUrl({
    baseUrl,
    state: nonce,
    includeCalendarWrite: includeWrite,
    includeGmail,
    includeYouTubeAnalytics,
    includeYouTubeUpload,
    incrementalOnly: includeYouTubeUpload,
  });

  if (!authUrl) {
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?google_error=missing_oauth_config`
    );
  }

  const cookieStore = await cookies();
  cookieStore.set(
    GOOGLE_STATE_COOKIE,
    encryptPayload({
      nonce,
      next: safeNext,
      purpose: includeYouTubeUpload ? "youtube_upload" : "primary",
    }),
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

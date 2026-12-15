import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getBaseUrl } from "@/lib/env";
import { decryptPayload } from "@/lib/server/crypto";
import {
  DRIVE_OAUTH_STATE_COOKIE,
  completeDriveOAuthCallback,
  getDriveRedirectUri,
} from "@/lib/server/youtube-studio/cloud/drive-oauth";

export async function GET(request: Request) {
  const baseUrl = getBaseUrl(request);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");

  const cookieStore = await cookies();
  const stateCookie = cookieStore.get(DRIVE_OAUTH_STATE_COOKIE)?.value;
  cookieStore.delete(DRIVE_OAUTH_STATE_COOKIE);

  const parsedState = stateCookie
    ? decryptPayload<{ nonce: string; next: string }>(stateCookie)
    : null;
  const safeNext =
    parsedState?.next?.startsWith("/") && !parsedState.next.startsWith("//")
      ? parsedState.next
      : "/studio";

  if (oauthError) {
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?drive_error=${encodeURIComponent(oauthError)}`
    );
  }

  if (!code || !state || !parsedState || parsedState.nonce !== state) {
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?drive_error=invalid_drive_oauth_state`
    );
  }

  try {
    await completeDriveOAuthCallback({
      code,
      redirectUri: getDriveRedirectUri(baseUrl),
    });
    return NextResponse.redirect(`${baseUrl}${safeNext}?drive_connected=1`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "drive_oauth_failed";
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?drive_error=${encodeURIComponent(msg)}`
    );
  }
}

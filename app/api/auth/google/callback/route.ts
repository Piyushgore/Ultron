import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getBaseUrl } from "@/lib/env";
import { decryptPayload } from "@/lib/server/crypto";
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  GOOGLE_STATE_COOKIE,
  YOUTUBE_UPLOAD_SCOPE,
  exchangeCodeForTokens,
  fetchGoogleUserProfile,
  getGoogleRedirectUri,
  getGoogleSession,
  saveGoogleSessionCookie,
} from "@/lib/server/google-oauth";

export async function GET(request: Request) {
  const baseUrl = getBaseUrl(request);
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const oauthError = url.searchParams.get("error");

  const cookieStore = await cookies();
  const stateCookie = cookieStore.get(GOOGLE_STATE_COOKIE)?.value;
  cookieStore.delete(GOOGLE_STATE_COOKIE);

  const parsedState = stateCookie
    ? decryptPayload<{ nonce: string; next: string; purpose?: string }>(stateCookie)
    : null;
  const safeNext =
    parsedState?.next?.startsWith("/") && !parsedState.next.startsWith("//")
      ? parsedState.next
      : "/";
  const isUploadFlow = parsedState?.purpose === "youtube_upload";

  if (oauthError) {
    const errParam = isUploadFlow ? "youtube_upload_error" : "google_error";
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?${errParam}=${encodeURIComponent(oauthError)}`
    );
  }

  if (!code || !state || !parsedState || parsedState.nonce !== state) {
    const errParam = isUploadFlow ? "youtube_upload_error" : "google_error";
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?${errParam}=invalid_oauth_state`
    );
  }

  try {
    const redirectUri = getGoogleRedirectUri(baseUrl);
    const tokens = await exchangeCodeForTokens(code, redirectUri);
    const profile = await fetchGoogleUserProfile(tokens.access_token);
    const existingSession = await getGoogleSession();

    const returnedScopes = tokens.scope ? tokens.scope.split(" ") : [];
    const mergedScopes = Array.from(
      new Set([...(existingSession?.scopes || []), ...returnedScopes])
    ).filter((s) => s !== GOOGLE_DRIVE_FILE_SCOPE);

    await saveGoogleSessionCookie({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || existingSession?.refreshToken,
      expiresAt: Date.now() + Number(tokens.expires_in || 3600) * 1000,
      scopes: mergedScopes,
      email: profile.email || existingSession?.email,
      name: profile.name || existingSession?.name,
      picture: profile.picture || existingSession?.picture,
    });

    if (isUploadFlow) {
      if (!mergedScopes.includes(YOUTUBE_UPLOAD_SCOPE)) {
        return NextResponse.redirect(
          `${baseUrl}${safeNext}?youtube_upload_error=upload_scope_not_granted`
        );
      }
      return NextResponse.redirect(
        `${baseUrl}${safeNext}?youtube_upload_connected=1`
      );
    }

    return NextResponse.redirect(`${baseUrl}${safeNext}?google_connected=1`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "oauth_failed";
    const errParam = isUploadFlow ? "youtube_upload_error" : "google_error";
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?${errParam}=${encodeURIComponent(msg)}`
    );
  }
}

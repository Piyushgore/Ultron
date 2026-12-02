import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { getBaseUrl } from "@/lib/env";
import { decryptPayload } from "@/lib/server/crypto";
import {
  GOOGLE_STATE_COOKIE,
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
    ? decryptPayload<{ nonce: string; next: string }>(stateCookie)
    : null;
  const safeNext = parsedState?.next?.startsWith("/") ? parsedState.next : "/";

  if (oauthError) {
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?google_error=${encodeURIComponent(oauthError)}`
    );
  }

  if (!code || !state || !parsedState || parsedState.nonce !== state) {
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?google_error=invalid_oauth_state`
    );
  }

  try {
    const redirectUri = getGoogleRedirectUri(baseUrl);
    const tokens = await exchangeCodeForTokens(code, redirectUri);
    const profile = await fetchGoogleUserProfile(tokens.access_token);
    const existingSession = await getGoogleSession();

    const scopes = tokens.scope
      ? tokens.scope.split(" ")
      : existingSession?.scopes || [];

    await saveGoogleSessionCookie({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || existingSession?.refreshToken,
      expiresAt: Date.now() + Number(tokens.expires_in || 3600) * 1000,
      scopes,
      email: profile.email || existingSession?.email,
      name: profile.name || existingSession?.name,
      picture: profile.picture || existingSession?.picture,
    });

    return NextResponse.redirect(`${baseUrl}${safeNext}?google_connected=1`);
  } catch (error) {
    const msg = error instanceof Error ? error.message : "oauth_failed";
    return NextResponse.redirect(
      `${baseUrl}${safeNext}?google_error=${encodeURIComponent(msg)}`
    );
  }
}

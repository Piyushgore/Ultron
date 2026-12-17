import { NextResponse } from "next/server";
import { getGoogleOAuthConfig } from "@/lib/env";
import {
  GOOGLE_CALENDAR_WRITE_SCOPE,
  GOOGLE_GMAIL_SCOPES,
  YOUTUBE_UPLOAD_SCOPE,
  getValidGoogleAccessToken,
} from "@/lib/server/google-oauth";

export async function GET() {
  const { clientId, clientSecret } = getGoogleOAuthConfig();
  const configured = Boolean(clientId && clientSecret);
  const { session, accessToken } = await getValidGoogleAccessToken();

  const scopes = session?.scopes || [];
  return NextResponse.json({
    connected: Boolean(session && accessToken),
    configured,
    email: session?.email,
    name: session?.name,
    picture: session?.picture,
    scopes,
    hasCalendarWrite: scopes.includes(GOOGLE_CALENDAR_WRITE_SCOPE),
    hasGmailAccess: GOOGLE_GMAIL_SCOPES.every((s) => scopes.includes(s)),
    hasYouTubeUpload: scopes.includes(YOUTUBE_UPLOAD_SCOPE),
  });
}

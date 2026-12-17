import { cookies } from "next/headers";
import { getGoogleOAuthConfig } from "@/lib/env";
import { decryptPayload, encryptPayload } from "@/lib/server/crypto";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";

export const GOOGLE_SESSION_COOKIE = "ultron_google_session";
export const GOOGLE_STATE_COOKIE = "ultron_oauth_state";
const VAULT_GOOGLE_KEY = "google_session";

export const GOOGLE_CALENDAR_WRITE_SCOPE =
  "https://www.googleapis.com/auth/calendar.events";

export const YOUTUBE_ANALYTICS_SCOPE =
  "https://www.googleapis.com/auth/yt-analytics.readonly";

export const YOUTUBE_UPLOAD_SCOPE =
  "https://www.googleapis.com/auth/youtube.upload";

export const GOOGLE_DRIVE_FILE_SCOPE =
  "https://www.googleapis.com/auth/drive.file";

export const GOOGLE_GMAIL_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
];

export const GOOGLE_DEFAULT_SCOPES = [
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/youtube.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  GOOGLE_CALENDAR_WRITE_SCOPE,
  ...GOOGLE_GMAIL_SCOPES,
];

export interface GoogleSessionData {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scopes: string[];
  email?: string;
  name?: string;
  picture?: string;
}

export function getGoogleRedirectUri(baseUrl: string): string {
  return `${baseUrl}/api/auth/google/callback`;
}

export function buildGoogleAuthUrl(params: {
  baseUrl: string;
  state: string;
  includeCalendarWrite?: boolean;
  includeGmail?: boolean;
  includeYouTubeAnalytics?: boolean;
  includeYouTubeUpload?: boolean;
  incrementalOnly?: boolean;
}): string | null {
  const { clientId } = getGoogleOAuthConfig();
  if (!clientId) {
    return null;
  }
  const scopes = new Set<string>(
    params.incrementalOnly ? [] : GOOGLE_DEFAULT_SCOPES
  );
  if (params.includeCalendarWrite) {
    scopes.add(GOOGLE_CALENDAR_WRITE_SCOPE);
  }
  if (params.includeGmail) {
    for (const s of GOOGLE_GMAIL_SCOPES) scopes.add(s);
  }
  if (params.includeYouTubeAnalytics) {
    scopes.add(YOUTUBE_ANALYTICS_SCOPE);
  }
  if (params.includeYouTubeUpload) {
    scopes.add(YOUTUBE_UPLOAD_SCOPE);
  }
  if (scopes.size === 0) {
    for (const s of GOOGLE_DEFAULT_SCOPES) scopes.add(s);
  }
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", getGoogleRedirectUri(params.baseUrl));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", Array.from(scopes).join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("state", params.state);
  return url.toString();
}

export async function exchangeCodeForTokens(
  code: string,
  redirectUri: string
): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}> {
  const { clientId, clientSecret } = getGoogleOAuthConfig();
  if (!clientId || !clientSecret) {
    throw new Error("Google OAuth credentials are not configured.");
  }
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error_description || data.error || "OAuth token error");
  }
  return data;
}

export async function fetchGoogleUserProfile(accessToken: string): Promise<{
  email?: string;
  name?: string;
  picture?: string;
}> {
  const res = await fetch("https://www.googleapis.com/oauth2/v2/userinfo", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    return {};
  }
  const data = await res.json();
  return {
    email: data.email,
    name: data.name,
    picture: data.picture,
  };
}

export async function getGoogleSession(): Promise<GoogleSessionData | null> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(GOOGLE_SESSION_COOKIE)?.value;
  if (raw) {
    const parsed = decryptPayload<GoogleSessionData>(raw);
    if (parsed) {
      return parsed;
    }
  }
  const fromVault = await readEncryptedVaultKey<GoogleSessionData>(VAULT_GOOGLE_KEY);
  return fromVault || null;
}

export async function saveGoogleSessionCookie(
  session: GoogleSessionData
): Promise<void> {
  await writeEncryptedVaultKey(VAULT_GOOGLE_KEY, session);
  const cookieStore = await cookies();
  const encrypted = encryptPayload(session);
  cookieStore.set(GOOGLE_SESSION_COOKIE, encrypted, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 400,
  });
}

export async function clearGoogleSessionCookie(): Promise<void> {
  await writeEncryptedVaultKey<GoogleSessionData | null>(VAULT_GOOGLE_KEY, null);
  const cookieStore = await cookies();
  cookieStore.delete(GOOGLE_SESSION_COOKIE);
}

export async function getValidGoogleAccessToken(): Promise<{
  session: GoogleSessionData | null;
  accessToken: string | null;
}> {
  const session = await getGoogleSession();
  if (!session) {
    return { session: null, accessToken: null };
  }
  const bufferMs = 60 * 1000;
  if (Date.now() < session.expiresAt - bufferMs) {
    return { session, accessToken: session.accessToken };
  }
  if (!session.refreshToken) {
    return { session: null, accessToken: null };
  }
  const { clientId, clientSecret } = getGoogleOAuthConfig();
  if (!clientId || !clientSecret) {
    return { session: null, accessToken: null };
  }
  try {
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: session.refreshToken,
      grant_type: "refresh_token",
    });
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      if (errData?.error === "invalid_grant") {
        await clearGoogleSessionCookie();
        return { session: null, accessToken: null };
      }
      return { session, accessToken: null };
    }
    const data = await response.json();
    const updated: GoogleSessionData = {
      ...session,
      accessToken: data.access_token,
      expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000,
      scopes: data.scope ? String(data.scope).split(" ") : session.scopes,
    };
    await saveGoogleSessionCookie(updated);
    return { session: updated, accessToken: updated.accessToken };
  } catch {
    return { session, accessToken: null };
  }
}

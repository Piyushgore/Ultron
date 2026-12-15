import { getGoogleDriveOAuthConfig } from "@/lib/env";
import { fetchGoogleUserProfile } from "@/lib/server/google-oauth";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";

export const DRIVE_OAUTH_STATE_COOKIE = "ultron_drive_oauth_state";
const DRIVE_AUTH_VAULT_KEY = "yt_studio_drive_auth_v1";

export const GOOGLE_DRIVE_FILE_SCOPE =
  "https://www.googleapis.com/auth/drive.file";

export const DRIVE_OAUTH_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  GOOGLE_DRIVE_FILE_SCOPE,
] as const;

export interface DriveAuthSession {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  scopes: string[];
  email?: string;
  connectedAt: string;
}

export interface DriveAuthStoreDeps {
  read?: () => Promise<DriveAuthSession | null>;
  write?: (session: DriveAuthSession | null) => Promise<void>;
  fetchFn?: typeof fetch;
  now?: () => number;
  oauthConfig?: {
    clientId: string;
    clientSecret: string;
    usingDedicatedClient: boolean;
  };
}

const defaultAuthStore: Required<Pick<DriveAuthStoreDeps, "read" | "write">> = {
  read: () => readEncryptedVaultKey<DriveAuthSession>(DRIVE_AUTH_VAULT_KEY),
  write: async (session) => {
    await writeEncryptedVaultKey(DRIVE_AUTH_VAULT_KEY, session);
  },
};

export function getDriveRedirectUri(baseUrl: string): string {
  return `${baseUrl}/api/auth/google/drive/callback`;
}

export function buildDriveAuthUrl(params: {
  baseUrl: string;
  state: string;
  clientIdOverride?: string;
}): string | null {
  const clientId =
    params.clientIdOverride ?? getGoogleDriveOAuthConfig().clientId;
  if (!clientId) {
    return null;
  }

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", getDriveRedirectUri(params.baseUrl));
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", DRIVE_OAUTH_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  // Strictly isolated: never set include_granted_scopes=true so Drive never mixes with YouTube scopes
  url.searchParams.set("state", params.state);
  return url.toString();
}

export async function exchangeDriveCodeForTokens(
  code: string,
  redirectUri: string,
  deps: DriveAuthStoreDeps = {}
): Promise<{
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}> {
  const { clientId, clientSecret } =
    deps.oauthConfig ?? getGoogleDriveOAuthConfig();
  if (!clientId || !clientSecret) {
    throw new Error("Google Drive OAuth credentials are not configured.");
  }

  const fetchFn = deps.fetchFn ?? fetch;
  const body = new URLSearchParams({
    code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });

  const response = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(
      data.error_description || data.error || "Drive OAuth token exchange failed"
    );
  }
  return data;
}

export async function getDriveAuthSession(
  deps: DriveAuthStoreDeps = {}
): Promise<DriveAuthSession | null> {
  return (deps.read ?? defaultAuthStore.read)().catch(() => null);
}

export async function saveDriveAuthSession(
  session: DriveAuthSession,
  deps: DriveAuthStoreDeps = {}
): Promise<void> {
  await (deps.write ?? defaultAuthStore.write)(session);
}

export async function clearDriveAuthSession(
  deps: DriveAuthStoreDeps = {}
): Promise<void> {
  await (deps.write ?? defaultAuthStore.write)(null);
}

export async function completeDriveOAuthCallback(params: {
  code: string;
  redirectUri: string;
  deps?: DriveAuthStoreDeps;
  fetchProfile?: typeof fetchGoogleUserProfile;
}): Promise<DriveAuthSession> {
  const deps = params.deps ?? {};
  const tokens = await exchangeDriveCodeForTokens(
    params.code,
    params.redirectUri,
    deps
  );
  const scopes = tokens.scope ? String(tokens.scope).split(" ") : [];
  if (!scopes.includes(GOOGLE_DRIVE_FILE_SCOPE)) {
    throw new Error(
      "Google did not grant the required drive.file permission."
    );
  }

  const existing = await getDriveAuthSession(deps);
  const profile = await (params.fetchProfile ?? fetchGoogleUserProfile)(
    tokens.access_token
  ).catch(() => ({} as { email?: string }));

  const nowMs = (deps.now ?? Date.now)();
  const session: DriveAuthSession = {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || existing?.refreshToken,
    expiresAt: nowMs + Number(tokens.expires_in || 3600) * 1000,
    scopes,
    email: profile.email || existing?.email,
    connectedAt: existing?.connectedAt || new Date(nowMs).toISOString(),
  };

  await saveDriveAuthSession(session, deps);
  return session;
}

export async function getValidDriveAccessToken(
  deps: DriveAuthStoreDeps = {}
): Promise<{
  session: DriveAuthSession | null;
  accessToken: string | null;
}> {
  const session = await getDriveAuthSession(deps);
  if (!session) {
    return { session: null, accessToken: null };
  }

  const nowMs = (deps.now ?? Date.now)();
  const bufferMs = 60 * 1000;
  if (nowMs < session.expiresAt - bufferMs && session.accessToken) {
    return { session, accessToken: session.accessToken };
  }

  if (!session.refreshToken) {
    return { session: null, accessToken: null };
  }

  const { clientId, clientSecret } =
    deps.oauthConfig ?? getGoogleDriveOAuthConfig();
  if (!clientId || !clientSecret) {
    return { session, accessToken: null };
  }

  const fetchFn = deps.fetchFn ?? fetch;
  try {
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: session.refreshToken,
      grant_type: "refresh_token",
    });
    const response = await fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
    if (!response.ok) {
      const errData = await response.json().catch(() => ({}));
      if (errData?.error === "invalid_grant") {
        await clearDriveAuthSession(deps);
        return { session: null, accessToken: null };
      }
      return { session, accessToken: null };
    }

    const data = await response.json();
    const updated: DriveAuthSession = {
      ...session,
      accessToken: data.access_token,
      expiresAt: nowMs + Number(data.expires_in || 3600) * 1000,
      scopes: data.scope ? String(data.scope).split(" ") : session.scopes,
    };
    await saveDriveAuthSession(updated, deps);
    return { session: updated, accessToken: updated.accessToken };
  } catch {
    return { session, accessToken: null };
  }
}

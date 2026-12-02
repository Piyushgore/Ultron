import crypto from "node:crypto";
import { cookies } from "next/headers";
import { getAccessPasscodeConfig, getSessionSecret } from "@/lib/env";

export const ULTRON_AUTH_COOKIE = "ultron_auth_session";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 365;

interface AuthTokenPayload {
  sub: "boss";
  iat: number;
  exp: number;
  v: number;
}

const failedAttempts = new Map<
  string,
  { count: number; lockedUntil: number; lastAttempt: number }
>();

export function getClientIdentifier(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip") || "local";
}

export function checkUnlockRateLimit(clientId: string): {
  allowed: boolean;
  retryAfterSeconds: number;
} {
  const entry = failedAttempts.get(clientId);
  if (!entry) {
    return { allowed: true, retryAfterSeconds: 0 };
  }
  const now = Date.now();
  if (entry.lockedUntil > now) {
    return {
      allowed: false,
      retryAfterSeconds: Math.ceil((entry.lockedUntil - now) / 1000),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

export function recordFailedUnlockAttempt(clientId: string): void {
  const now = Date.now();
  const prev = failedAttempts.get(clientId);
  const count =
    prev && now - prev.lastAttempt < 15 * 60 * 1000 ? prev.count + 1 : 1;
  let lockedUntil = 0;
  if (count >= 5) {
    const exponent = Math.min(6, count - 5);
    lockedUntil = now + 30 * 1000 * 2 ** exponent;
  }
  failedAttempts.set(clientId, { count, lockedUntil, lastAttempt: now });
}

export function clearFailedUnlockAttempts(clientId: string): void {
  failedAttempts.delete(clientId);
}

export function verifyPasscode(candidate: string): boolean {
  const { passcode, passcodeHash } = getAccessPasscodeConfig();
  if (passcodeHash) {
    const parts = passcodeHash.split(":");
    if (parts.length !== 2) {
      return false;
    }
    const [saltHex, expectedHex] = parts;
    const derived = crypto.scryptSync(candidate, saltHex, 64);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) {
      return false;
    }
    return crypto.timingSafeEqual(derived, expected);
  }

  if (passcode) {
    const a = crypto.createHash("sha256").update(candidate).digest();
    const b = crypto.createHash("sha256").update(passcode).digest();
    return crypto.timingSafeEqual(a, b);
  }

  return false;
}

function signToken(payload: AuthTokenPayload): string {
  const data = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

export function verifySignedAuthToken(token: string | undefined): boolean {
  if (!token || !token.includes(".")) {
    return false;
  }
  const [data, sig] = token.split(".");
  if (!data || !sig) {
    return false;
  }
  try {
    const expectedSig = crypto
      .createHmac("sha256", getSessionSecret())
      .update(data)
      .digest();
    const actualSig = Buffer.from(sig, "base64url");
    if (
      expectedSig.length !== actualSig.length ||
      !crypto.timingSafeEqual(expectedSig, actualSig)
    ) {
      return false;
    }
    const parsed = JSON.parse(
      Buffer.from(data, "base64url").toString("utf8")
    ) as AuthTokenPayload;
    if (parsed.sub !== "boss" || typeof parsed.exp !== "number") {
      return false;
    }
    return Date.now() < parsed.exp;
  } catch {
    return false;
  }
}

export function isAuthEnforced(): boolean {
  const { configured } = getAccessPasscodeConfig();
  if (configured) {
    return true;
  }
  return process.env.NODE_ENV === "production";
}

export async function isRequestAuthenticated(): Promise<boolean> {
  const { configured } = getAccessPasscodeConfig();
  if (!configured) {
    return process.env.NODE_ENV !== "production";
  }
  const cookieStore = await cookies();
  const token = cookieStore.get(ULTRON_AUTH_COOKIE)?.value;
  return verifySignedAuthToken(token);
}

export async function setAuthSessionCookie(): Promise<void> {
  const now = Date.now();
  const token = signToken({
    sub: "boss",
    iat: now,
    exp: now + SESSION_TTL_MS,
    v: 1,
  });
  const cookieStore = await cookies();
  cookieStore.set(ULTRON_AUTH_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export async function clearAuthSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(ULTRON_AUTH_COOKIE);
}

import { NextResponse } from "next/server";
import { validateSafeJobId } from "../production/storage";
import {
  verifyGitHubOidcToken,
  type GitHubOidcClaims,
  type OidcVerifyDeps,
} from "./github-oidc";

export async function authenticateWorkerRequest<
  T extends { jobId?: string } = { jobId?: string },
>(
  request: Request,
  oidcDeps?: OidcVerifyDeps
): Promise<
  | { ok: true; claims: GitHubOidcClaims; jobId: string; body: T }
  | { ok: false; response: NextResponse }
> {
  let claims: GitHubOidcClaims;
  try {
    claims = await verifyGitHubOidcToken(
      request.headers.get("authorization"),
      oidcDeps
    );
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "Worker OIDC authentication failed.";
    return {
      ok: false,
      response: NextResponse.json({ error: msg, code: "OIDC_UNAUTHORIZED" }, { status: 401 }),
    };
  }

  const body = (await request.json().catch(() => ({}))) as T;
  let jobId: string;
  try {
    jobId = validateSafeJobId(String(body?.jobId || ""));
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Invalid jobId.";
    return {
      ok: false,
      response: NextResponse.json({ error: msg }, { status: 400 }),
    };
  }

  return { ok: true, claims, jobId, body };
}

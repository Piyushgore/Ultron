import { NextResponse } from "next/server";
import { clearGoogleSessionCookie } from "@/lib/server/google-oauth";

export async function POST() {
  await clearGoogleSessionCookie();
  return NextResponse.json({ ok: true });
}

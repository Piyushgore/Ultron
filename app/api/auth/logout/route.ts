import { NextResponse } from "next/server";
import { clearAuthSessionCookie } from "@/lib/server/auth";

export async function POST() {
  await clearAuthSessionCookie();
  return NextResponse.json({ ok: true, authenticated: false });
}

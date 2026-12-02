import { NextResponse } from "next/server";
import {
  createCalendarEvent,
  fetchTodayCalendarEvents,
} from "@/lib/server/google-apis";
import {
  GOOGLE_CALENDAR_WRITE_SCOPE,
  getValidGoogleAccessToken,
} from "@/lib/server/google-oauth";

export async function GET() {
  const { accessToken } = await getValidGoogleAccessToken();
  if (!accessToken) {
    return NextResponse.json(
      { error: "Google account not connected." },
      { status: 401 }
    );
  }
  try {
    const events = await fetchTodayCalendarEvents(accessToken);
    return NextResponse.json({ events });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to load calendar.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const { session, accessToken } = await getValidGoogleAccessToken();
  if (!accessToken || !session) {
    return NextResponse.json(
      { error: "Google account not connected." },
      { status: 401 }
    );
  }

  if (!session.scopes.includes(GOOGLE_CALENDAR_WRITE_SCOPE)) {
    return NextResponse.json(
      {
        error:
          "Calendar write permission not granted yet. Authorize Calendar write access to create events.",
        needsWriteScope: true,
      },
      { status: 403 }
    );
  }

  try {
    const body = await request.json();
    const summary = String(body?.summary || "").trim();
    const startIso = String(body?.startIso || "").trim();
    const endIso = String(body?.endIso || "").trim();
    if (!summary || !startIso || !endIso) {
      return NextResponse.json(
        { error: "summary, startIso, and endIso are required." },
        { status: 400 }
      );
    }

    const created = await createCalendarEvent(accessToken, {
      summary,
      startIso,
      endIso,
      description: body?.description ? String(body.description) : undefined,
      location: body?.location ? String(body.location) : undefined,
    });

    return NextResponse.json({ ok: true, event: created });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to create event.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

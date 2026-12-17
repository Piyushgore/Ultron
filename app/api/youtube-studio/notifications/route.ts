import { NextResponse } from "next/server";
import {
  acknowledgeStudioNotification,
  listStudioNotifications,
} from "@/lib/server/youtube-studio/notifications";

export async function GET() {
  try {
    const notifications = await listStudioNotifications();
    return NextResponse.json(
      { notifications },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const msg =
      error instanceof Error
        ? error.message
        : "Failed to load Studio notifications.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");
    if (action === "acknowledge") {
      const id = String(body?.id || "").trim();
      if (!id) {
        return NextResponse.json(
          { error: "Notification id is required." },
          { status: 400 }
        );
      }
      const notifications = await acknowledgeStudioNotification(id);
      return NextResponse.json({ notifications }, { status: 200 });
    }
    return NextResponse.json(
      { error: "Unsupported notification action." },
      { status: 400 }
    );
  } catch (error) {
    const msg =
      error instanceof Error
        ? error.message
        : "Failed to update notification.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

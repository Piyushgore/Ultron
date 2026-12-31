import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { dispatchChannelReply } from "@/lib/server/comms-providers";
import { updateCommsItem, upsertCommsItems } from "@/lib/server/comms-vault";
import type { CommsChannel } from "@/lib/types";

const SENDABLE_CHANNELS = new Set([
  "gmail",
  "whatsapp",
  "telegram",
  "sms",
  "facebook",
  "instagram",
]);

export async function POST(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const channel = String(body?.channel || "") as Exclude<
      CommsChannel,
      "voice_call"
    >;
    const to = String(body?.to || "").trim();
    const text = String(body?.body || "").trim();
    const subject = body?.subject ? String(body.subject) : undefined;
    const threadId = body?.threadId ? String(body.threadId) : undefined;
    const inReplyTo = body?.inReplyTo ? String(body.inReplyTo) : undefined;
    const references = body?.references ? String(body.references) : undefined;
    const commsItemId = body?.commsItemId ? String(body.commsItemId) : undefined;

    if (!SENDABLE_CHANNELS.has(channel) || !to || !text) {
      return NextResponse.json(
        { error: "channel, to, and body are required." },
        { status: 400 }
      );
    }

    const sent = await dispatchChannelReply({
      channel,
      to,
      body: text,
      subject,
      threadId,
      inReplyTo,
      references,
    });

    if (commsItemId) {
      await updateCommsItem(commsItemId, {
        status: "replied",
        draftReply: text,
      });
    }

    await upsertCommsItems([
      {
        id: `out-${channel}-${Date.now()}`,
        externalId: sent.externalId,
        threadId,
        channel,
        direction: "outbound",
        from: "ULTRON (Boss Approved)",
        to,
        subject,
        body: text,
        timestamp: new Date().toISOString(),
        status: "replied",
      },
    ]);

    return NextResponse.json({ ok: true, externalId: sent.externalId });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Failed to send message.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

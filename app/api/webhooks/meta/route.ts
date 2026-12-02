import { NextResponse } from "next/server";
import { getCommsEnvConfig } from "@/lib/env";
import { verifyMetaSignature } from "@/lib/server/comms-providers";
import { upsertCommsItems } from "@/lib/server/comms-vault";
import type { CommsItem } from "@/lib/types";

export async function GET(request: Request) {
  const url = new URL(request.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  const { metaVerifyToken } = getCommsEnvConfig();

  if (
    mode === "subscribe" &&
    metaVerifyToken &&
    token === metaVerifyToken &&
    challenge
  ) {
    return new Response(challenge, { status: 200 });
  }
  return NextResponse.json({ error: "Verification failed" }, { status: 403 });
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  const sig = request.headers.get("x-hub-signature-256");
  if (!verifyMetaSignature(rawBody, sig)) {
    return NextResponse.json({ error: "Invalid Meta signature" }, { status: 401 });
  }

  const payload = JSON.parse(rawBody || "{}");
  const objectType = String(payload?.object || "");
  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  const items: CommsItem[] = [];

  for (const entry of entries) {
    if (objectType === "whatsapp_business_account") {
      const changes = Array.isArray(entry.changes) ? entry.changes : [];
      for (const ch of changes) {
        const val = ch?.value;
        const contacts = Array.isArray(val?.contacts) ? val.contacts : [];
        const messages = Array.isArray(val?.messages) ? val.messages : [];
        for (const m of messages) {
          const contactName =
            contacts.find((c: { wa_id?: string }) => c.wa_id === m.from)
              ?.profile?.name || m.from;
          const bodyText =
            m.text?.body || m.button?.text || `[${m.type || "media"} message]`;
          items.push({
            id: `wa-${m.id}`,
            externalId: m.id,
            threadId: m.from,
            channel: "whatsapp",
            direction: "inbound",
            from: `${contactName} (${m.from})`,
            body: String(bodyText),
            timestamp: m.timestamp
              ? new Date(Number(m.timestamp) * 1000).toISOString()
              : new Date().toISOString(),
            status: "unread",
          });
        }
      }
    } else if (objectType === "page" || objectType === "instagram") {
      const channel = objectType === "instagram" ? "instagram" : "facebook";
      const messaging = Array.isArray(entry.messaging) ? entry.messaging : [];
      for (const ev of messaging) {
        if (!ev?.message?.text || ev.message?.is_echo) continue;
        const senderId = String(ev.sender?.id || "unknown");
        items.push({
          id: `${channel}-${ev.message.mid || Date.now()}`,
          externalId: ev.message.mid,
          threadId: senderId,
          channel,
          direction: "inbound",
          from: senderId,
          body: String(ev.message.text),
          timestamp: ev.timestamp
            ? new Date(Number(ev.timestamp)).toISOString()
            : new Date().toISOString(),
          status: "unread",
        });
      }
    }
  }

  if (items.length > 0) {
    await upsertCommsItems(items);
  }

  return NextResponse.json({ ok: true, ingested: items.length });
}

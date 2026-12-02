import { NextResponse } from "next/server";
import { getCommsEnvConfig } from "@/lib/env";
import { verifyTelegramSecret } from "@/lib/server/comms-providers";
import { upsertCommsItems } from "@/lib/server/comms-vault";

export async function POST(request: Request) {
  const secretHeader = request.headers.get("x-telegram-bot-api-secret-token");
  if (!verifyTelegramSecret(secretHeader)) {
    return NextResponse.json({ error: "Unauthorized webhook" }, { status: 401 });
  }

  const update = await request.json().catch(() => null);
  const msg = update?.message || update?.edited_message;
  if (!msg || !msg.text) {
    return NextResponse.json({ ok: true });
  }

  const { telegramAllowedChatId } = getCommsEnvConfig();
  const chatId = String(msg.chat?.id || "");
  if (telegramAllowedChatId && chatId !== telegramAllowedChatId) {
    return NextResponse.json({ ok: true });
  }

  const senderName = [msg.from?.first_name, msg.from?.last_name]
    .filter(Boolean)
    .join(" ") || msg.from?.username || chatId;

  await upsertCommsItems([
    {
      id: `tg-${msg.message_id}-${chatId}`,
      externalId: String(msg.message_id),
      threadId: chatId,
      channel: "telegram",
      direction: "inbound",
      from: `${senderName} (${chatId})`,
      body: String(msg.text),
      timestamp: msg.date
        ? new Date(Number(msg.date) * 1000).toISOString()
        : new Date().toISOString(),
      status: "unread",
    },
  ]);

  return NextResponse.json({ ok: true });
}

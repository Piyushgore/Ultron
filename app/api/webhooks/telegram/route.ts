import { NextResponse } from "next/server";
import { getCommsEnvConfig } from "@/lib/env";
import { verifyTelegramSecret } from "@/lib/server/comms-providers";
import { upsertCommsItems } from "@/lib/server/comms-vault";
import { generateTelegramReply } from "@/lib/server/gemini";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
} from "@/lib/server/memory-file";
import type { MemoryItem } from "@/lib/types";

async function loadMemoriesForTelegram(): Promise<MemoryItem[]> {
  try {
    const stored = await readMemoriesFromFile();
    return stored && stored.length > 0 ? stored : DEFAULT_SEED_MEMORIES;
  } catch (err) {
    console.error("Telegram memory load failed:", err);
    return DEFAULT_SEED_MEMORIES;
  }
}

async function sendTelegramMessage(chatId: string, text: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is missing");

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: text.slice(0, 4096),
    }),
  });

  if (!res.ok) {
    throw new Error(`Telegram sendMessage error: ${res.status} ${await res.text()}`);
  }
}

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

  const senderName =
    [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") ||
    msg.from?.username ||
    chatId;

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

  try {
    const memories = await loadMemoriesForTelegram();
    const reply = await generateTelegramReply({
      message: String(msg.text),
      memories,
    });
    await sendTelegramMessage(chatId, reply);

    await upsertCommsItems([
      {
        id: `tg-reply-${msg.message_id}-${chatId}`,
        externalId: `reply-${msg.message_id}`,
        threadId: chatId,
        channel: "telegram",
        direction: "outbound",
        from: "Ultron",
        body: reply,
        timestamp: new Date().toISOString(),
        status: "unread",
      },
    ]);
  } catch (err) {
    console.error("Telegram auto-reply failed:", err);
  }

  return NextResponse.json({ ok: true });
}

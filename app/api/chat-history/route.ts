import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import type { ChatMessage } from "@/lib/types";

const VAULT_CHAT_KEY = "chat_history";
const MAX_STORED_MESSAGES = 60;

export async function GET() {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  const messages = await readEncryptedVaultKey<ChatMessage[]>(VAULT_CHAT_KEY);
  return NextResponse.json({
    messages: Array.isArray(messages) ? messages : [],
  });
}

export async function POST(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  try {
    const body = await request.json();
    const messages = Array.isArray(body?.messages)
      ? (body.messages as ChatMessage[]).slice(-MAX_STORED_MESSAGES)
      : null;

    if (!messages) {
      return NextResponse.json(
        { error: "Expected messages array." },
        { status: 400 }
      );
    }

    const saved = await writeEncryptedVaultKey(VAULT_CHAT_KEY, messages);
    return NextResponse.json({ ok: saved, messages });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to save chat history.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function DELETE() {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  await writeEncryptedVaultKey(VAULT_CHAT_KEY, []);
  return NextResponse.json({ ok: true });
}

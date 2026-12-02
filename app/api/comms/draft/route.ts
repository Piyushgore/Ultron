import { NextResponse } from "next/server";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { readCommsVault, updateCommsItem } from "@/lib/server/comms-vault";
import { generateCommsReplyDraft } from "@/lib/server/gemini";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
} from "@/lib/server/memory-file";

export async function POST(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  try {
    const body = await request.json();
    const id = String(body?.id || "");
    const instruction = body?.instruction ? String(body.instruction) : undefined;
    if (!id) {
      return NextResponse.json({ error: "id is required." }, { status: 400 });
    }

    const items = await readCommsVault();
    const target = items.find((i) => i.id === id);
    if (!target) {
      return NextResponse.json({ error: "Message not found." }, { status: 404 });
    }

    const memories = (await readMemoriesFromFile()) || DEFAULT_SEED_MEMORIES;
    const draft = await generateCommsReplyDraft({
      item: target,
      instruction,
      memories,
    });

    const updated = await updateCommsItem(id, {
      status: "drafted",
      draftReply: draft,
    });

    return NextResponse.json({ ok: true, draft, item: updated });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Failed to draft reply.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

import { NextResponse } from "next/server";
import { getBaseUrl } from "@/lib/env";
import { isRequestAuthenticated } from "@/lib/server/auth";
import { initiateOutboundAiCall } from "@/lib/server/comms-providers";
import { upsertCommsItems } from "@/lib/server/comms-vault";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
  writeMemoriesToFile,
} from "@/lib/server/memory-file";
import { writeEncryptedVaultKey } from "@/lib/server/vault-store";

export interface OutboundCallTask {
  taskId: string;
  toName: string;
  toPhone: string;
  objective: string;
  language: string;
  transcript: string[];
  createdAt: string;
}

export async function POST(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }

  try {
    const body = await request.json();
    const toName = String(body?.toName || "Contact").trim();
    const toPhone = String(body?.toPhone || "").trim();
    const objective = String(body?.objective || "").trim();
    const language = String(body?.language || "Marathi").trim() || "Marathi";

    if (!toPhone || !objective) {
      return NextResponse.json(
        { error: "Phone number (with country code like +91...) and message/objective are required." },
        { status: 400 }
      );
    }

    const taskId = `ct-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const task: OutboundCallTask = {
      taskId,
      toName,
      toPhone,
      objective,
      language,
      transcript: [],
      createdAt: new Date().toISOString(),
    };
    await writeEncryptedVaultKey(`call_task:${taskId}`, task);

    const existingMemories =
      (await readMemoriesFromFile()) || DEFAULT_SEED_MEMORIES;
    const contactFact = `${toName} phone number: ${toPhone}`;
    if (
      !existingMemories.some(
        (m) =>
          m.content.toLowerCase().includes(toPhone.toLowerCase()) &&
          m.content.toLowerCase().includes(toName.toLowerCase())
      )
    ) {
      const now = new Date().toISOString();
      await writeMemoriesToFile([
        ...existingMemories,
        {
          id: `mem-contact-${Date.now()}`,
          category: "person",
          content: contactFact,
          source: "chat",
          createdAt: now,
          updatedAt: now,
        },
      ]);
    }

    const webhookUrl = `${getBaseUrl(request)}/api/webhooks/twilio-voice?taskId=${encodeURIComponent(
      taskId
    )}`;
    const { callSid } = await initiateOutboundAiCall({
      toPhone,
      webhookUrl,
    });

    await upsertCommsItems([
      {
        id: `call-${callSid || taskId}`,
        externalId: callSid,
        threadId: toPhone,
        channel: "voice_call",
        direction: "outbound",
        from: "ULTRON AI Call",
        to: `${toName} (${toPhone})`,
        subject: `Outbound AI Call (${language}) — ${toName}`,
        body: `Objective: ${objective}`,
        timestamp: new Date().toISOString(),
        status: "logged",
      },
    ]);

    return NextResponse.json({ ok: true, callSid, taskId });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to initiate AI call.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

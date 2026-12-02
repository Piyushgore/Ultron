import type { OutboundCallTask } from "@/app/api/comms/call/route";
import { getBaseUrl } from "@/lib/env";
import {
  resolveTwilioSpeechLocale,
  verifyTwilioSignature,
} from "@/lib/server/comms-providers";
import { upsertCommsItems } from "@/lib/server/comms-vault";
import {
  generateOutboundCallDialogue,
  generateVoiceCallResponse,
} from "@/lib/server/gemini";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
} from "@/lib/server/memory-file";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export async function POST(request: Request) {
  const reqUrl = new URL(request.url);
  const taskId = reqUrl.searchParams.get("taskId");

  const formData = await request.formData();
  const params: Record<string, string> = {};
  for (const [k, v] of formData.entries()) {
    params[k] = String(v);
  }

  const fullUrl = `${getBaseUrl(request)}/api/webhooks/twilio-voice${
    reqUrl.search || ""
  }`;
  const sig = request.headers.get("x-twilio-signature");
  if (!verifyTwilioSignature(fullUrl, params, sig)) {
    return new Response("Forbidden", { status: 403 });
  }

  const callSid = params.CallSid || `call-${Date.now()}`;
  const speechResult = (params.SpeechResult || "").trim();

  if (taskId) {
    const task = await readEncryptedVaultKey<OutboundCallTask>(
      `call_task:${taskId}`
    );
    if (!task) {
      return new Response(
        '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Call session expired. Goodbye.</Say><Hangup/></Response>',
        { status: 200, headers: { "Content-Type": "text/xml" } }
      );
    }

    const locale = resolveTwilioSpeechLocale(task.language);
    if (speechResult) {
      task.transcript.push(`${task.toName}: ${speechResult}`);
    }

    const dialogue = await generateOutboundCallDialogue({
      toName: task.toName,
      objective: task.objective,
      language: task.language,
      transcriptSoFar: task.transcript,
      calleeSpeech: speechResult || undefined,
    });

    task.transcript.push(`Ultron: ${dialogue.spokenLine}`);
    await writeEncryptedVaultKey(`call_task:${taskId}`, task);

    await upsertCommsItems([
      {
        id: `call-${callSid}`,
        externalId: callSid,
        threadId: task.toPhone,
        channel: "voice_call",
        direction: "outbound",
        from: "ULTRON AI Call",
        to: `${task.toName} (${task.toPhone})`,
        subject: `Outbound AI Call (${task.language}) — ${task.toName}`,
        body: task.transcript.join("\n"),
        timestamp: new Date().toISOString(),
        status: dialogue.endCall ? "replied" : "unread",
      },
    ]);

    const twiml = dialogue.endCall
      ? `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say language="${escapeXml(locale)}">${escapeXml(dialogue.spokenLine)}</Say>
  <Hangup/>
</Response>`
      : `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" language="${escapeXml(locale)}" timeout="6" speechTimeout="auto" action="${escapeXml(fullUrl)}" method="POST">
    <Say language="${escapeXml(locale)}">${escapeXml(dialogue.spokenLine)}</Say>
  </Gather>
  <Say language="${escapeXml(locale)}">${escapeXml(dialogue.spokenLine)}</Say>
  <Hangup/>
</Response>`;

    return new Response(twiml, {
      status: 200,
      headers: { "Content-Type": "text/xml" },
    });
  }

  const caller = params.From || "Unknown Caller";
  if (!speechResult) {
    await upsertCommsItems([
      {
        id: `call-${callSid}`,
        externalId: callSid,
        threadId: caller,
        channel: "voice_call",
        direction: "inbound",
        from: caller,
        to: params.To,
        subject: "Incoming Call Answered by Ultron",
        body: "Call answered by Ultron AI receptionist; awaiting caller speech.",
        timestamp: new Date().toISOString(),
        status: "logged",
      },
    ]);

    const twiml = `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" timeout="5" speechTimeout="auto" action="${escapeXml(fullUrl)}" method="POST">
    <Say>Hello, you have reached Piyush's assistant, Ultron. Please state your name and message after the tone.</Say>
  </Gather>
  <Say>I did not hear a message. Goodbye.</Say>
  <Hangup/>
</Response>`;
    return new Response(twiml, {
      status: 200,
      headers: { "Content-Type": "text/xml" },
    });
  }

  const memories = (await readMemoriesFromFile()) || DEFAULT_SEED_MEMORIES;
  const aiReply = await generateVoiceCallResponse({
    caller,
    speechText: speechResult,
    memories,
  });

  await upsertCommsItems([
    {
      id: `call-${callSid}`,
      externalId: callSid,
      threadId: caller,
      channel: "voice_call",
      direction: "inbound",
      from: caller,
      to: params.To,
      subject: "AI Call Transcript",
      body: `Caller said: "${speechResult}"\nUltron replied: "${aiReply.spokenResponse}"`,
      timestamp: new Date().toISOString(),
      status: "unread",
    },
  ]);

  const twiml = aiReply.endCall
    ? `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Say>${escapeXml(aiReply.spokenResponse)}</Say>
  <Hangup/>
</Response>`
    : `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Gather input="speech" timeout="5" speechTimeout="auto" action="${escapeXml(fullUrl)}" method="POST">
    <Say>${escapeXml(aiReply.spokenResponse)}</Say>
  </Gather>
  <Say>Thank you. Goodbye.</Say>
  <Hangup/>
</Response>`;

  return new Response(twiml, {
    status: 200,
    headers: { "Content-Type": "text/xml" },
  });
}

import { getBaseUrl } from "@/lib/env";
import { verifyTwilioSignature } from "@/lib/server/comms-providers";
import { upsertCommsItems } from "@/lib/server/comms-vault";

export async function POST(request: Request) {
  const formData = await request.formData();
  const params: Record<string, string> = {};
  for (const [k, v] of formData.entries()) {
    params[k] = String(v);
  }

  const fullUrl = `${getBaseUrl(request)}/api/webhooks/twilio-sms`;
  const sig = request.headers.get("x-twilio-signature");
  if (!verifyTwilioSignature(fullUrl, params, sig)) {
    return new Response("Forbidden", { status: 403 });
  }

  const from = params.From || "Unknown";
  const body = params.Body || "";
  const sid = params.MessageSid || `sms-${Date.now()}`;

  if (body.trim()) {
    await upsertCommsItems([
      {
        id: `sms-${sid}`,
        externalId: sid,
        threadId: from,
        channel: "sms",
        direction: "inbound",
        from,
        to: params.To,
        body,
        timestamp: new Date().toISOString(),
        status: "unread",
      },
    ]);
  }

  return new Response("<Response/>", {
    status: 200,
    headers: { "Content-Type": "text/xml" },
  });
}

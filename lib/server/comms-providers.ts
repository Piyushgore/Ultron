import crypto from "node:crypto";
import { getCommsEnvConfig } from "@/lib/env";
import { sendGmailReply } from "@/lib/server/google-apis";
import {
  GOOGLE_GMAIL_SCOPES,
  getValidGoogleAccessToken,
} from "@/lib/server/google-oauth";
import type { CommsChannel } from "@/lib/types";

export function verifyMetaSignature(
  rawBody: string,
  signatureHeader: string | null
): boolean {
  const { metaAppSecret } = getCommsEnvConfig();
  if (!metaAppSecret || !signatureHeader) {
    return false;
  }
  const expected =
    "sha256=" +
    crypto.createHmac("sha256", metaAppSecret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyTelegramSecret(headerValue: string | null): boolean {
  const { telegramWebhookSecret } = getCommsEnvConfig();
  if (!telegramWebhookSecret) {
    return false;
  }
  if (!headerValue) {
    return false;
  }
  const a = Buffer.from(telegramWebhookSecret);
  const b = Buffer.from(headerValue);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function verifyTwilioSignature(
  fullUrl: string,
  params: Record<string, string>,
  signatureHeader: string | null
): boolean {
  const { twilioAuthToken } = getCommsEnvConfig();
  if (!twilioAuthToken || !signatureHeader) {
    return false;
  }
  const sortedKeys = Object.keys(params).sort();
  let payload = fullUrl;
  for (const key of sortedKeys) {
    payload += key + params[key];
  }
  const expected = crypto
    .createHmac("sha1", twilioAuthToken)
    .update(payload)
    .digest("base64");
  const a = Buffer.from(expected);
  const b = Buffer.from(signatureHeader);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function dispatchChannelReply(params: {
  channel: Exclude<CommsChannel, "voice_call">;
  to: string;
  body: string;
  subject?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
}): Promise<{ externalId?: string }> {
  const env = getCommsEnvConfig();

  if (params.channel === "gmail") {
    const { session, accessToken } = await getValidGoogleAccessToken();
    const hasGmail = Boolean(
      session &&
        accessToken &&
        GOOGLE_GMAIL_SCOPES.every((s) => session.scopes.includes(s))
    );
    if (!hasGmail || !accessToken) {
      throw new Error(
        "Gmail send scope not connected. Authorize Gmail in Google Hub first."
      );
    }
    const res = await sendGmailReply(accessToken, {
      to: params.to,
      subject: params.subject,
      body: params.body,
      threadId: params.threadId,
      inReplyTo: params.inReplyTo,
      references: params.references,
    });
    return { externalId: res.id };
  }

  if (params.channel === "telegram") {
    if (!env.telegramBotToken) {
      throw new Error("TELEGRAM_BOT_TOKEN is not configured.");
    }
    const chatId = params.to || env.telegramAllowedChatId;
    if (!chatId) {
      throw new Error("Telegram chat ID is required.");
    }
    const res = await fetch(
      `https://api.telegram.org/bot${env.telegramBotToken}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: params.body }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      throw new Error(data?.description || "Telegram sendMessage failed.");
    }
    return { externalId: String(data.result?.message_id || "") };
  }

  if (params.channel === "whatsapp") {
    if (!env.whatsappToken || !env.whatsappPhoneNumberId) {
      throw new Error(
        "WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are required."
      );
    }
    const res = await fetch(
      `https://graph.facebook.com/v21.0/${encodeURIComponent(
        env.whatsappPhoneNumberId
      )}/messages`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.whatsappToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          to: params.to.replace(/[^\d+]/g, ""),
          type: "text",
          text: { body: params.body },
        }),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        data?.error?.message || `WhatsApp Cloud API error (${res.status})`
      );
    }
    return { externalId: data?.messages?.[0]?.id };
  }

  if (params.channel === "facebook" || params.channel === "instagram") {
    if (!env.metaPageToken) {
      throw new Error("META_PAGE_ACCESS_TOKEN is required for FB/IG replies.");
    }
    const endpoint =
      params.channel === "instagram" && env.instagramAccountId
        ? `https://graph.facebook.com/v21.0/${encodeURIComponent(
            env.instagramAccountId
          )}/messages`
        : "https://graph.facebook.com/v21.0/me/messages";
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.metaPageToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        recipient: { id: params.to },
        message: { text: params.body },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        data?.error?.message || `${params.channel} send failed (${res.status})`
      );
    }
    return { externalId: data?.message_id };
  }

  if (params.channel === "sms") {
    if (
      !env.twilioAccountSid ||
      !env.twilioAuthToken ||
      !env.twilioPhoneNumber
    ) {
      throw new Error("Twilio SMS credentials are not configured.");
    }
    const auth = Buffer.from(
      `${env.twilioAccountSid}:${env.twilioAuthToken}`
    ).toString("base64");
    const form = new URLSearchParams({
      From: env.twilioPhoneNumber,
      To: params.to,
      Body: params.body,
    });
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
        env.twilioAccountSid
      )}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${auth}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
      }
    );
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.message || `Twilio SMS failed (${res.status})`);
    }
    return { externalId: data?.sid };
  }

  throw new Error(`Unsupported channel: ${params.channel}`);
}

export function resolveTwilioSpeechLocale(language: string): string {
  const lower = (language || "marathi").toLowerCase();
  if (lower.includes("marathi") || lower.includes("mr")) return "mr-IN";
  if (lower.includes("hindi") || lower.includes("hi")) return "hi-IN";
  if (lower.includes("gujarati")) return "gu-IN";
  if (lower.includes("tamil")) return "ta-IN";
  if (lower.includes("telugu")) return "te-IN";
  if (lower.includes("kannada")) return "kn-IN";
  if (lower.includes("bengali")) return "bn-IN";
  if (lower.includes("punjabi")) return "pa-IN";
  if (lower.includes("spanish")) return "es-ES";
  if (lower.includes("french")) return "fr-FR";
  if (lower.includes("german")) return "de-DE";
  if (lower.includes("english") || lower.includes("en")) return "en-IN";
  return "mr-IN";
}

export async function initiateOutboundAiCall(params: {
  toPhone: string;
  webhookUrl: string;
}): Promise<{ callSid: string }> {
  const env = getCommsEnvConfig();
  if (
    !env.twilioAccountSid ||
    !env.twilioAuthToken ||
    !env.twilioPhoneNumber
  ) {
    throw new Error(
      "Twilio credentials (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_PHONE_NUMBER) are not configured."
    );
  }
  const cleanTo = params.toPhone.replace(/[^\d+]/g, "");
  if (!cleanTo || cleanTo.length < 8) {
    throw new Error("A valid phone number with country code (e.g. +91...) is required.");
  }

  const auth = Buffer.from(
    `${env.twilioAccountSid}:${env.twilioAuthToken}`
  ).toString("base64");
  const form = new URLSearchParams({
    From: env.twilioPhoneNumber,
    To: cleanTo,
    Url: params.webhookUrl,
    Method: "POST",
  });

  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(
      env.twilioAccountSid
    )}/Calls.json`,
    {
      method: "POST",
      headers: {
        Authorization: `Basic ${auth}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: form.toString(),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || `Twilio Call failed (${res.status})`);
  }
  return { callSid: String(data.sid || "") };
}

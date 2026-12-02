import { NextResponse } from "next/server";
import { getCommsEnvConfig } from "@/lib/env";
import { isRequestAuthenticated } from "@/lib/server/auth";
import {
  readCommsVault,
  updateCommsItem,
  upsertCommsItems,
} from "@/lib/server/comms-vault";
import { fetchRecentGmailMessages } from "@/lib/server/google-apis";
import {
  GOOGLE_GMAIL_SCOPES,
  getValidGoogleAccessToken,
} from "@/lib/server/google-oauth";
import type { CommsItemStatus } from "@/lib/types";

export async function GET(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }

  const url = new URL(request.url);
  const syncGmail = url.searchParams.get("syncGmail") !== "0";

  const { session, accessToken } = await getValidGoogleAccessToken();
  const hasGmailAccess = Boolean(
    session &&
      accessToken &&
      GOOGLE_GMAIL_SCOPES.every((s) => session.scopes.includes(s))
  );

  let gmailError: string | null = null;
  if (syncGmail && hasGmailAccess && accessToken) {
    try {
      const gmailItems = await fetchRecentGmailMessages(accessToken, 8);
      if (gmailItems.length > 0) {
        await upsertCommsItems(gmailItems);
      }
    } catch (err) {
      gmailError = err instanceof Error ? err.message : "Gmail sync failed";
    }
  }

  const items = await readCommsVault();
  const env = getCommsEnvConfig();

  return NextResponse.json({
    items,
    gmailError,
    channels: {
      gmail: hasGmailAccess,
      telegram: Boolean(env.telegramBotToken),
      whatsapp: Boolean(env.whatsappToken && env.whatsappPhoneNumberId),
      facebook: Boolean(env.metaPageToken),
      instagram: Boolean(env.metaPageToken),
      sms: Boolean(
        env.twilioAccountSid && env.twilioAuthToken && env.twilioPhoneNumber
      ),
      voice_call: Boolean(
        env.twilioAccountSid && env.twilioAuthToken && env.twilioPhoneNumber
      ),
    },
  });
}

export async function PATCH(request: Request) {
  if (!(await isRequestAuthenticated())) {
    return NextResponse.json({ error: "Locked" }, { status: 401 });
  }
  const body = await request.json().catch(() => ({}));
  const id = String(body?.id || "");
  if (!id) {
    return NextResponse.json({ error: "id is required" }, { status: 400 });
  }
  const updated = await updateCommsItem(id, {
    status: body?.status as CommsItemStatus | undefined,
    draftReply:
      typeof body?.draftReply === "string" ? body.draftReply : undefined,
  });
  if (!updated) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }
  return NextResponse.json({ ok: true, item: updated });
}

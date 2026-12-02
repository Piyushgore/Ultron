import { NextResponse } from "next/server";
import {
  getAccessPasscodeConfig,
  getCommsEnvConfig,
  getElevenLabsConfig,
  getGeminiApiKey,
  getGoogleOAuthConfig,
  getRemoteVaultConfig,
} from "@/lib/env";

export async function GET() {
  const gemini = getGeminiApiKey();
  const eleven = getElevenLabsConfig();
  const google = getGoogleOAuthConfig();
  const passcode = getAccessPasscodeConfig();
  const remoteVault = getRemoteVaultConfig();
  const comms = getCommsEnvConfig();

  return NextResponse.json({
    ok: true,
    geminiConfigured: Boolean(gemini),
    elevenLabsConfigured: Boolean(eleven.apiKey),
    googleOAuthConfigured: Boolean(google.clientId && google.clientSecret),
    passcodeConfigured: passcode.configured,
    remoteVaultConfigured: remoteVault.configured,
    channels: {
      telegram: Boolean(comms.telegramBotToken),
      whatsapp: Boolean(comms.whatsappToken && comms.whatsappPhoneNumberId),
      metaMessaging: Boolean(comms.metaPageToken),
      twilioSmsVoice: Boolean(
        comms.twilioAccountSid && comms.twilioAuthToken && comms.twilioPhoneNumber
      ),
    },
  });
}

import { NextResponse } from "next/server";
import {
  getAccessPasscodeConfig,
  getAiProviderConfig,
  getCommsEnvConfig,
  getElevenLabsConfig,
  getGeminiApiKey,
  getGoogleOAuthConfig,
  getGroqConfig,
  getRemoteVaultConfig,
} from "@/lib/env";

export async function GET() {
  const gemini = getGeminiApiKey();
  const groq = getGroqConfig();
  const aiConfig = getAiProviderConfig();
  const eleven = getElevenLabsConfig();
  const google = getGoogleOAuthConfig();
  const passcode = getAccessPasscodeConfig();
  const remoteVault = getRemoteVaultConfig();
  const comms = getCommsEnvConfig();

  const geminiConfigured = Boolean(gemini);
  const groqConfigured = Boolean(groq.apiKey);

  return NextResponse.json({
    ok: true,
    geminiConfigured,
    groqConfigured,
    aiConfigured: geminiConfigured || groqConfigured,
    aiProvider: aiConfig.provider,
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

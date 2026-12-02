import { NextResponse } from "next/server";
import { getAccessPasscodeConfig, getRemoteVaultConfig } from "@/lib/env";
import { isAuthEnforced, isRequestAuthenticated } from "@/lib/server/auth";

export async function GET() {
  const { configured } = getAccessPasscodeConfig();
  const remoteVault = getRemoteVaultConfig();
  const authenticated = await isRequestAuthenticated();

  return NextResponse.json({
    authenticated,
    passcodeConfigured: configured,
    authEnforced: isAuthEnforced(),
    remoteVaultConfigured: remoteVault.configured,
  });
}

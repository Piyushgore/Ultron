import { NextResponse } from "next/server";
import {
  createOrSelectDefaultStudioFolder,
  disconnectDriveConfig,
  getDriveConnectionStatus,
  verifyAndPrepareStudioFolder,
} from "@/lib/server/youtube-studio/cloud/drive";
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  clearDriveAuthSession,
  getValidDriveAccessToken,
} from "@/lib/server/youtube-studio/cloud/drive-oauth";

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const includePickerToken = url.searchParams.get("picker") === "1";
    const status = await getDriveConnectionStatus();

    let pickerToken: string | null = null;
    if (includePickerToken && status.hasDriveScope) {
      const { accessToken } = await getValidDriveAccessToken();
      pickerToken = accessToken;
    }

    return NextResponse.json(
      {
        ...status,
        pickerToken,
        pickerApiKey: process.env.NEXT_PUBLIC_GOOGLE_PICKER_API_KEY || null,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to inspect Drive status.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const action = String(body?.action || "");

    if (action === "disconnect") {
      await disconnectDriveConfig();
      await clearDriveAuthSession();
      const status = await getDriveConnectionStatus();
      return NextResponse.json(status, { status: 200 });
    }

    const { session, accessToken } = await getValidDriveAccessToken();
    if (!session || !accessToken) {
      return NextResponse.json(
        { error: "Google Drive is not connected." },
        { status: 401 }
      );
    }
    if (!session.scopes.includes(GOOGLE_DRIVE_FILE_SCOPE)) {
      return NextResponse.json(
        {
          error:
            "Google Drive (drive.file) scope is not granted. Click Connect Google Drive first.",
        },
        { status: 403 }
      );
    }

    if (action === "select_folder") {
      const folderId = String(body?.folderId || "").trim();
      if (!folderId) {
        return NextResponse.json(
          { error: "folderId is required." },
          { status: 400 }
        );
      }
      await verifyAndPrepareStudioFolder(accessToken, folderId);
      const status = await getDriveConnectionStatus();
      return NextResponse.json(status, { status: 200 });
    }

    if (action === "create_default") {
      await createOrSelectDefaultStudioFolder(accessToken);
      const status = await getDriveConnectionStatus();
      return NextResponse.json(status, { status: 200 });
    }

    return NextResponse.json(
      { error: "Unsupported Drive action." },
      { status: 400 }
    );
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Drive configuration failed.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

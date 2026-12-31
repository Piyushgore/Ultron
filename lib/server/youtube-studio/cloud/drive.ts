import { getGoogleDriveOAuthConfig } from "@/lib/env";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import {
  GOOGLE_DRIVE_FILE_SCOPE,
  getValidDriveAccessToken,
} from "./drive-oauth";

const DRIVE_VAULT_KEY = "yt_studio_drive_v1";

export const ULTRON_DRIVE_SUBFOLDERS = [
  "01 - Generated Videos",
  "02 - Drafts",
  "03 - Scripts",
  "04 - Audio",
  "05 - Subtitles",
  "06 - Assets",
  "07 - Project Data",
] as const;

export type UltronDriveSubfolderName =
  (typeof ULTRON_DRIVE_SUBFOLDERS)[number];

export interface DriveConnectionConfig {
  parentFolderId: string;
  parentFolderName: string;
  subfolders: Record<UltronDriveSubfolderName, string>;
  verifiedAt: string;
}

export interface DriveStoreDeps {
  read?: () => Promise<DriveConnectionConfig | null>;
  write?: (cfg: DriveConnectionConfig | null) => Promise<void>;
  fetchFn?: typeof fetch;
}

const defaultStore: Required<Pick<DriveStoreDeps, "read" | "write">> = {
  read: () => readEncryptedVaultKey<DriveConnectionConfig>(DRIVE_VAULT_KEY),
  write: async (cfg) => {
    await writeEncryptedVaultKey(DRIVE_VAULT_KEY, cfg);
  },
};

export async function getDriveConnectionStatus(deps: DriveStoreDeps = {}) {
  const { session, accessToken } = await getValidDriveAccessToken();
  const oauthCfg = getGoogleDriveOAuthConfig();
  const hasDriveScope = Boolean(
    session?.scopes.includes(GOOGLE_DRIVE_FILE_SCOPE)
  );
  const config = await (deps.read ?? defaultStore.read)().catch(() => null);

  return {
    driveConnected: Boolean(session && accessToken && hasDriveScope),
    driveEmail: session?.email || null,
    usingDedicatedDriveClient: oauthCfg.usingDedicatedClient,
    driveOAuthConfigured: Boolean(oauthCfg.clientId && oauthCfg.clientSecret),
    hasDriveScope,
    requiredScope: GOOGLE_DRIVE_FILE_SCOPE,
    authorizeUrl: "/api/auth/google/drive?next=/studio",
    folderSelected: Boolean(config?.parentFolderId),
    folderVerified: Boolean(
      config?.parentFolderId &&
        config?.subfolders?.["07 - Project Data"] &&
        hasDriveScope
    ),
    config: config
      ? {
          parentFolderId: config.parentFolderId,
          parentFolderName: config.parentFolderName,
          subfolders: config.subfolders,
          verifiedAt: config.verifiedAt,
        }
      : null,
  };
}

export async function readDriveConfig(
  deps: DriveStoreDeps = {}
): Promise<DriveConnectionConfig | null> {
  return (deps.read ?? defaultStore.read)().catch(() => null);
}

export async function disconnectDriveConfig(
  deps: DriveStoreDeps = {}
): Promise<void> {
  await (deps.write ?? defaultStore.write)(null);
}

async function createDriveFolder(params: {
  accessToken: string;
  name: string;
  parentId?: string;
  fetchFn: typeof fetch;
}): Promise<{ id: string; name: string }> {
  const res = await params.fetchFn(
    "https://www.googleapis.com/drive/v3/files?fields=id,name",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: params.name,
        mimeType: "application/vnd.google-apps.folder",
        ...(params.parentId ? { parents: [params.parentId] } : {}),
      }),
    }
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err?.error?.message || `Failed to create Drive folder (${res.status}).`
    );
  }
  return (await res.json()) as { id: string; name: string };
}

export async function createOrSelectDefaultStudioFolder(
  accessToken: string,
  deps: DriveStoreDeps = {}
): Promise<DriveConnectionConfig> {
  const fetchFn = deps.fetchFn ?? fetch;
  // With drive.file, we can create a dedicated "ULTRON Studio" folder directly
  // if the user hasn't picked an existing one via Google Picker.
  const q = encodeURIComponent(
    "name = 'ULTRON Studio' and mimeType = 'application/vnd.google-apps.folder' and trashed = false"
  );
  const searchRes = await fetchFn(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=5`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (searchRes.ok) {
    const found = (await searchRes.json()) as {
      files?: Array<{ id: string; name: string }>;
    };
    if (found.files && found.files.length > 0) {
      return verifyAndPrepareStudioFolder(
        accessToken,
        found.files[0].id,
        deps
      );
    }
  }

  const created = await createDriveFolder({
    accessToken,
    name: "ULTRON Studio",
    fetchFn,
  });
  return verifyAndPrepareStudioFolder(accessToken, created.id, deps);
}

export async function verifyAndPrepareStudioFolder(
  accessToken: string,
  folderId: string,
  deps: DriveStoreDeps = {}
): Promise<DriveConnectionConfig> {
  const fetchFn = deps.fetchFn ?? fetch;
  const cleanId = folderId.trim();
  if (!cleanId) {
    throw new Error("Drive folder ID is required.");
  }

  // 1. Verify folder accessibility & mimeType
  const metaRes = await fetchFn(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      cleanId
    )}?fields=id,name,mimeType,trashed`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!metaRes.ok) {
    const err = await metaRes.json().catch(() => ({}));
    throw new Error(
      err?.error?.message ||
        `Cannot access selected Drive folder (${metaRes.status}). Re-select via Google Picker or create a dedicated ULTRON Studio folder.`
    );
  }
  const meta = (await metaRes.json()) as {
    id: string;
    name: string;
    mimeType: string;
    trashed?: boolean;
  };
  if (meta.trashed) {
    throw new Error("Selected Drive folder is in Trash.");
  }
  if (meta.mimeType !== "application/vnd.google-apps.folder") {
    throw new Error("Selected Drive item is not a folder.");
  }

  // 2. List existing child folders
  const q = encodeURIComponent(
    `'${cleanId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`
  );
  const listRes = await fetchFn(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=50`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  );
  if (!listRes.ok) {
    throw new Error(
      `Failed to verify child folders inside "${meta.name}" (${listRes.status}).`
    );
  }
  const listed = (await listRes.json()) as {
    files?: Array<{ id: string; name: string }>;
  };
  const existingByName = new Map(
    (listed.files || []).map((f) => [f.name, f.id])
  );

  const subfolders = {} as Record<UltronDriveSubfolderName, string>;
  for (const childName of ULTRON_DRIVE_SUBFOLDERS) {
    const existingId = existingByName.get(childName);
    if (existingId) {
      subfolders[childName] = existingId;
    } else {
      const created = await createDriveFolder({
        accessToken,
        name: childName,
        parentId: cleanId,
        fetchFn,
      });
      subfolders[childName] = created.id;
    }
  }

  const config: DriveConnectionConfig = {
    parentFolderId: meta.id,
    parentFolderName: meta.name,
    subfolders,
    verifiedAt: new Date().toISOString(),
  };
  await (deps.write ?? defaultStore.write)(config);
  return config;
}

export async function uploadJsonManifestToDrive(params: {
  accessToken: string;
  folderId: string;
  filename: string;
  payload: unknown;
  existingFileId?: string;
  fetchFn?: typeof fetch;
}): Promise<{ id: string; name: string }> {
  const fetchFn = params.fetchFn ?? fetch;
  const jsonBody = JSON.stringify(params.payload, null, 2);

  if (params.existingFileId) {
    const res = await fetchFn(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        params.existingFileId
      )}?uploadType=media&fields=id,name`,
      {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${params.accessToken}`,
          "Content-Type": "application/json",
        },
        body: jsonBody,
      }
    );
    if (res.ok) {
      return (await res.json()) as { id: string; name: string };
    }
  }

  const boundary = `ultron-${Date.now()}`;
  const metadata = JSON.stringify({
    name: params.filename,
    parents: [params.folderId],
    mimeType: "application/json",
  });
  const multipart =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${jsonBody}\r\n--${boundary}--`;

  const res = await fetchFn(
    "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": `multipart/related; boundary=${boundary}`,
      },
      body: multipart,
    }
  );
  if (!res.ok) {
    throw new Error(`Failed to upload Drive manifest (${res.status}).`);
  }
  return (await res.json()) as { id: string; name: string };
}

export async function fetchDriveFileResponse(params: {
  accessToken: string;
  fileId: string;
  rangeHeader?: string | null;
  fetchFn?: typeof fetch;
}): Promise<Response> {
  const fetchFn = params.fetchFn ?? fetch;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${params.accessToken}`,
  };
  if (params.rangeHeader) {
    headers.Range = params.rangeHeader;
  }
  return fetchFn(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      params.fileId
    )}?alt=media`,
    { headers }
  );
}

export async function trashDriveFile(params: {
  accessToken: string;
  fileId: string;
  fetchFn?: typeof fetch;
}): Promise<boolean> {
  const fetchFn = params.fetchFn ?? fetch;
  const res = await fetchFn(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      params.fileId
    )}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${params.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ trashed: true }),
    }
  );
  return res.ok;
}

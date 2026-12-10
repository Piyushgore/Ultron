import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import type { YouTubeChannelSnapshot } from "./types";

const SNAPSHOT_VAULT_KEY = "yt_studio_snapshots_v1";
const MAX_STORED_SNAPSHOTS = 90;

export interface SnapshotStoreDeps {
  read?: () => Promise<YouTubeChannelSnapshot[] | null>;
  write?: (snapshots: YouTubeChannelSnapshot[]) => Promise<void>;
}

const defaultStoreDeps: Required<SnapshotStoreDeps> = {
  read: () => readEncryptedVaultKey<YouTubeChannelSnapshot[]>(SNAPSHOT_VAULT_KEY),
  write: async (snapshots) => {
    await writeEncryptedVaultKey(SNAPSHOT_VAULT_KEY, snapshots);
  },
};

export function toUtcSnapshotDate(isoOrDate: Date | string = new Date()): string {
  const d = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  return d.toISOString().slice(0, 10);
}

export async function listChannelSnapshots(
  channelId?: string,
  deps: SnapshotStoreDeps = {}
): Promise<YouTubeChannelSnapshot[]> {
  const read = deps.read ?? defaultStoreDeps.read;
  const existing = (await read().catch(() => null)) ?? [];
  const filtered = channelId
    ? existing.filter((s) => s.channelId === channelId)
    : existing;
  return [...filtered].sort((a, b) =>
    a.snapshotDate.localeCompare(b.snapshotDate)
  );
}

export async function recordChannelSnapshot(
  snapshot: YouTubeChannelSnapshot,
  deps: SnapshotStoreDeps = {}
): Promise<YouTubeChannelSnapshot[]> {
  const read = deps.read ?? defaultStoreDeps.read;
  const write = deps.write ?? defaultStoreDeps.write;
  const existing = (await read().catch(() => null)) ?? [];

  // Deduplicate by (channelId, snapshotDate) so same-day refreshes update instead of duplicating
  const filtered = existing.filter(
    (s) =>
      !(
        s.channelId === snapshot.channelId &&
        s.snapshotDate === snapshot.snapshotDate
      )
  );
  filtered.push(snapshot);
  filtered.sort((a, b) => a.snapshotDate.localeCompare(b.snapshotDate));

  const trimmed =
    filtered.length > MAX_STORED_SNAPSHOTS
      ? filtered.slice(filtered.length - MAX_STORED_SNAPSHOTS)
      : filtered;

  await write(trimmed);
  return trimmed.filter((s) => s.channelId === snapshot.channelId);
}

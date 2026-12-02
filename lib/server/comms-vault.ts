import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import type { CommsItem, CommsItemStatus } from "@/lib/types";

const VAULT_COMMS_KEY = "comms_items";
const MAX_COMMS_ITEMS = 150;

export async function readCommsVault(): Promise<CommsItem[]> {
  const stored = await readEncryptedVaultKey<CommsItem[]>(VAULT_COMMS_KEY);
  if (!Array.isArray(stored)) {
    return [];
  }
  return stored.sort(
    (a, b) => Date.parse(b.timestamp || "") - Date.parse(a.timestamp || "")
  );
}

export async function upsertCommsItems(
  incoming: CommsItem[]
): Promise<CommsItem[]> {
  const existing = await readCommsVault();
  const map = new Map<string, CommsItem>();
  for (const item of existing) {
    map.set(item.id, item);
  }
  for (const item of incoming) {
    const prev = map.get(item.id);
    map.set(item.id, prev ? { ...prev, ...item, status: prev.status === "replied" ? "replied" : item.status } : item);
  }
  const merged = Array.from(map.values())
    .sort(
      (a, b) => Date.parse(b.timestamp || "") - Date.parse(a.timestamp || "")
    )
    .slice(0, MAX_COMMS_ITEMS);
  await writeEncryptedVaultKey(VAULT_COMMS_KEY, merged);
  return merged;
}

export async function updateCommsItem(
  id: string,
  patch: { status?: CommsItemStatus; draftReply?: string }
): Promise<CommsItem | null> {
  const existing = await readCommsVault();
  let updatedItem: CommsItem | null = null;
  const next = existing.map((item) => {
    if (item.id !== id) return item;
    updatedItem = { ...item, ...patch };
    return updatedItem;
  });
  if (updatedItem) {
    await writeEncryptedVaultKey(VAULT_COMMS_KEY, next);
  }
  return updatedItem;
}

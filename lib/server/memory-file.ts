import fs from "node:fs/promises";
import path from "node:path";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import type { MemoryItem } from "@/lib/types";

const DATA_DIR = path.join(process.cwd(), ".ultron-data");
const LEGACY_MEMORY_FILE = path.join(DATA_DIR, "memories.json");
const VAULT_MEMORIES_KEY = "memories";

export const DEFAULT_SEED_MEMORIES: MemoryItem[] = [
  {
    id: "seed-identity-1",
    category: "identity",
    content: "Boss is Piyush, based in Pune, India.",
    source: "seed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    pinned: true,
  },
  {
    id: "seed-academic-1",
    category: "academic",
    content: "Second-Year BSc Computer Science (SYBSc CS) student in Pune.",
    source: "seed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    pinned: true,
  },
  {
    id: "seed-brand-1",
    category: "empowerlife4u",
    content: "Building fitness coaching brand EMPOWERLIFE4U.",
    source: "seed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    pinned: true,
  },
  {
    id: "seed-watchlist-1",
    category: "watchlist",
    content: "Stock watchlist: NIFTY 50, RELIANCE, TCS, TATAMOTORS, HDFCBANK",
    source: "seed",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  },
];

function deduplicateServerMemories(items: MemoryItem[]): MemoryItem[] {
  const byId = new Map<string, MemoryItem>();
  for (const item of items) {
    if (!item?.content?.trim()) continue;
    const id = item.id || `mem-${Math.random().toString(36).slice(2, 9)}`;
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, { ...item, id });
    } else {
      const existingTime = Date.parse(existing.updatedAt || existing.createdAt || "") || 0;
      const incomingTime = Date.parse(item.updatedAt || item.createdAt || "") || 0;
      if (incomingTime > existingTime) {
        byId.set(id, { ...item, id });
      }
    }
  }
  const byContent = new Map<string, MemoryItem>();
  for (const item of byId.values()) {
    const key = item.content.toLowerCase().trim();
    if (!byContent.has(key)) {
      byContent.set(key, item);
    }
  }
  return Array.from(byContent.values());
}

export async function readMemoriesFromFile(): Promise<MemoryItem[] | null> {
  const fromVault = await readEncryptedVaultKey<MemoryItem[]>(VAULT_MEMORIES_KEY);
  if (Array.isArray(fromVault)) {
    return deduplicateServerMemories(fromVault);
  }

  try {
    const raw = await fs.readFile(LEGACY_MEMORY_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const cleaned = deduplicateServerMemories(parsed);
      const migrated = await writeEncryptedVaultKey(VAULT_MEMORIES_KEY, cleaned);
      if (migrated) {
        await fs.unlink(LEGACY_MEMORY_FILE).catch(() => undefined);
      }
      return cleaned;
    }
  } catch {
    return null;
  }
  return null;
}

export async function writeMemoriesToFile(
  memories: MemoryItem[]
): Promise<boolean> {
  return writeEncryptedVaultKey(
    VAULT_MEMORIES_KEY,
    deduplicateServerMemories(memories)
  );
}

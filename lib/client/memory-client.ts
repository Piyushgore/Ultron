"use client";

import type { MemoryItem } from "@/lib/types";

const STORAGE_KEY = "ultron_memories_v1";

export const CLIENT_SEED_MEMORIES: MemoryItem[] = [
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

export function deduplicateMemories(items: MemoryItem[]): MemoryItem[] {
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

export function readClientMemories(): MemoryItem[] {
  if (typeof window === "undefined") {
    return CLIENT_SEED_MEMORIES;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(CLIENT_SEED_MEMORIES)
      );
      return CLIENT_SEED_MEMORIES;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return CLIENT_SEED_MEMORIES;
    }
    const cleaned = deduplicateMemories(parsed);
    if (cleaned.length !== parsed.length) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(cleaned));
    }
    return cleaned.length > 0 ? cleaned : CLIENT_SEED_MEMORIES;
  } catch {
    return CLIENT_SEED_MEMORIES;
  }
}

export async function syncLoadMemories(): Promise<MemoryItem[]> {
  const local = readClientMemories();
  try {
    const res = await fetch("/api/memories", { cache: "no-store" });
    if (!res.ok) {
      return local;
    }
    const data = await res.json();
    if (data?.persistedToDisk && Array.isArray(data.memories)) {
      const merged = mergeMemories(local, data.memories);
      saveClientMemoriesOnly(merged);
      return merged;
    }
  } catch {
    return local;
  }
  return local;
}

export function saveClientMemoriesOnly(memories: MemoryItem[]): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(memories));
  } catch {
    return;
  }
}

export async function persistMemories(memories: MemoryItem[]): Promise<void> {
  saveClientMemoriesOnly(memories);
  try {
    await fetch("/api/memories", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memories }),
    });
  } catch {
    return;
  }
}

export function mergeMemories(
  existing: MemoryItem[],
  incoming: MemoryItem[]
): MemoryItem[] {
  return deduplicateMemories([...existing, ...incoming]);
}

export function extractWatchlistFromMemories(memories: MemoryItem[]): string[] {
  const list = memories
    .filter((m) => m.category === "watchlist")
    .flatMap((m) =>
      m.content
        .replace(/^stock watchlist:\s*/i, "")
        .split(/[,;\n]+/)
        .map((item) => item.trim())
        .filter(Boolean)
    );
  return list.length > 0
    ? Array.from(new Set(list))
    : ["NIFTY 50", "RELIANCE", "TCS", "TATAMOTORS", "HDFCBANK"];
}

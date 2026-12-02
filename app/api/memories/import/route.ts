import { NextResponse } from "next/server";
import { organizeBulkMemories } from "@/lib/server/gemini";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
  writeMemoriesToFile,
} from "@/lib/server/memory-file";
import type { MemoryItem } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const rawText = String(body?.rawText || "").trim();
    const hasClientMemories = Array.isArray(body?.memories);
    const clientMemories = hasClientMemories
      ? (body.memories as MemoryItem[])
      : [];

    if (!rawText || rawText.length < 5) {
      return NextResponse.json(
        { error: "Paste some memory or profile text to import." },
        { status: 400 }
      );
    }

    const fileMemories = await readMemoriesFromFile();
    const baseMemories = hasClientMemories
      ? clientMemories
      : fileMemories || DEFAULT_SEED_MEMORIES;

    const organized = await organizeBulkMemories({
      rawText,
      existingMemories: baseMemories,
    });

    const existingMap = new Map<string, MemoryItem>();
    for (const item of baseMemories) {
      if (item?.content) {
        existingMap.set(item.content.toLowerCase().trim(), item);
      }
    }

    const now = new Date().toISOString();
    const imported: MemoryItem[] = [];

    for (let i = 0; i < organized.length; i++) {
      const entry = organized[i];
      const key = entry.content.toLowerCase().trim();
      if (!existingMap.has(key)) {
        const mem: MemoryItem = {
          id: `mem-imp-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
          category: entry.category,
          content: entry.content,
          source: "import",
          createdAt: now,
          updatedAt: now,
          pinned: entry.category === "rules",
        };
        existingMap.set(key, mem);
        imported.push(mem);
      }
    }

    const allMemories = Array.from(existingMap.values());
    const persistedToDisk = await writeMemoriesToFile(allMemories);

    return NextResponse.json({
      ok: true,
      imported,
      memories: allMemories,
      persistedToDisk,
    });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to organize memories.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

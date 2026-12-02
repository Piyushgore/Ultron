import { NextResponse } from "next/server";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
  writeMemoriesToFile,
} from "@/lib/server/memory-file";
import type { MemoryItem } from "@/lib/types";

export async function GET() {
  const fromFile = await readMemoriesFromFile();
  return NextResponse.json({
    memories: fromFile || DEFAULT_SEED_MEMORIES,
    persistedToDisk: Boolean(fromFile),
  });
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const memories = Array.isArray(body?.memories)
      ? (body.memories as MemoryItem[])
      : null;

    if (!memories) {
      return NextResponse.json(
        { error: "Expected memories array." },
        { status: 400 }
      );
    }

    const saved = await writeMemoriesToFile(memories);
    return NextResponse.json({ ok: true, persistedToDisk: saved, memories });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to save memories.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

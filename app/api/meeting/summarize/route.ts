import { NextResponse } from "next/server";
import { summarizeMeetingTranscript } from "@/lib/server/gemini";
import {
  DEFAULT_SEED_MEMORIES,
  readMemoriesFromFile,
  writeMemoriesToFile,
} from "@/lib/server/memory-file";
import type { MemoryItem } from "@/lib/types";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const transcript = String(body?.transcript || "").trim();
    const modeLabel = String(body?.modeLabel || "meeting/lecture").trim();
    const clientMemories = Array.isArray(body?.memories)
      ? (body.memories as MemoryItem[])
      : [];

    if (!transcript || transcript.length < 15) {
      return NextResponse.json(
        { error: "Transcript is too short to summarize." },
        { status: 400 }
      );
    }

    const fileMemories = await readMemoriesFromFile();
    const activeMemories = [
      ...DEFAULT_SEED_MEMORIES,
      ...(fileMemories || []),
      ...clientMemories,
    ];

    const summary = await summarizeMeetingTranscript({
      transcript,
      modeLabel,
      memories: activeMemories,
    });

    const now = new Date().toISOString();
    const newMemories: MemoryItem[] = [
      {
        id: `mem-mtg-${Date.now()}`,
        category: "meeting",
        content: `${summary.title}: ${summary.summary}${
          summary.actionItems.length > 0
            ? ` | Action items: ${summary.actionItems.join("; ")}`
            : ""
        }`,
        source: "meeting",
        createdAt: now,
        updatedAt: now,
      },
      ...summary.memoriesExtracted.map((item, idx) => ({
        id: `mem-ext-${Date.now()}-${idx}`,
        category: item.category,
        content: item.content,
        source: "meeting" as const,
        createdAt: now,
        updatedAt: now,
      })),
    ];

    const deduped = new Map<string, MemoryItem>();
    for (const m of [...activeMemories, ...newMemories]) {
      deduped.set(m.content.toLowerCase().trim(), m);
    }
    await writeMemoriesToFile(Array.from(deduped.values()));

    return NextResponse.json({
      ...summary,
      savedMemories: newMemories,
    });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Failed to summarize meeting.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

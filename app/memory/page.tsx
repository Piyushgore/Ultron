"use client";

import {
  Brain,
  Check,
  Download,
  Edit3,
  FileText,
  Loader2,
  Pin,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PwaRegistrar } from "@/components/PwaRegistrar";
import { UltronNav } from "@/components/UltronNav";
import {
  CLIENT_SEED_MEMORIES,
  mergeMemories,
  persistMemories,
  readClientMemories,
  syncLoadMemories,
} from "@/lib/client/memory-client";
import type { GoogleStatus, MemoryCategory, MemoryItem } from "@/lib/types";

const CATEGORIES: MemoryCategory[] = [
  "rules",
  "identity",
  "projects",
  "fitness",
  "tasks",
  "academic",
  "empowerlife4u",
  "goal",
  "person",
  "reminder",
  "meeting",
  "watchlist",
  "other",
];

function buildMarkdownExport(memories: MemoryItem[]): string {
  const grouped = new Map<string, MemoryItem[]>();
  for (const mem of memories) {
    const list = grouped.get(mem.category) || [];
    list.push(mem);
    grouped.set(mem.category, list);
  }
  const lines: string[] = [
    "# ULTRON Memory Vault Backup",
    `Exported: ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST`,
    `Total Entries: ${memories.length}`,
    "",
  ];
  for (const [category, items] of grouped.entries()) {
    lines.push(`## ${category.toUpperCase()} (${items.length})`);
    for (const item of items) {
      lines.push(`- ${item.pinned ? "[PINNED] " : ""}${item.content} _(source: ${item.source})_`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export default function MemoryPage() {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [query, setQuery] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<
    MemoryCategory | "all"
  >("all");
  const [newContent, setNewContent] = useState("");
  const [newCategory, setNewCategory] = useState<MemoryCategory>("rules");
  const [bulkText, setBulkText] = useState("");
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [editingCategory, setEditingCategory] =
    useState<MemoryCategory>("other");
  const [googleStatus, setGoogleStatus] = useState<GoogleStatus | null>(null);

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (active) {
        setMemories(readClientMemories());
      }
    });
    syncLoadMemories().then((loaded) => {
      if (active) {
        setMemories(loaded);
      }
    });
    fetch("/api/auth/google/status")
      .then((r) => r.json())
      .then((st) => {
        if (active) {
          setGoogleStatus(st);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const filtered = useMemo(() => {
    return memories
      .filter((m) =>
        selectedCategory === "all" ? true : m.category === selectedCategory
      )
      .filter((m) =>
        query.trim()
          ? m.content.toLowerCase().includes(query.toLowerCase()) ||
            m.category.toLowerCase().includes(query.toLowerCase())
          : true
      )
      .sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)));
  }, [memories, query, selectedCategory]);

  const updateAndSave = (next: MemoryItem[]) => {
    setMemories(next);
    persistMemories(next);
  };

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const content = newContent.trim();
    if (!content) {
      return;
    }
    const now = new Date().toISOString();
    const created: MemoryItem = {
      id: `mem-${Date.now()}`,
      category: newCategory,
      content,
      source: "manual",
      createdAt: now,
      updatedAt: now,
      pinned: newCategory === "rules",
    };
    updateAndSave([created, ...memories]);
    setNewContent("");
  };

  const handleBulkImport = async () => {
    const trimmed = bulkText.trim();
    if (!trimmed) {
      setImportError("Paste your ChatGPT memories or profile notes first.");
      return;
    }

    setImporting(true);
    setImportError(null);
    setImportStatus(null);
    try {
      const res = await fetch("/api/memories/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rawText: trimmed,
          memories,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to import memories.");
      }

      const importedItems: MemoryItem[] = Array.isArray(data.imported)
        ? data.imported
        : [];
      const updatedList = mergeMemories(memories, importedItems);
      updateAndSave(updatedList);
      setBulkText("");
      setImportStatus(
        importedItems.length > 0
          ? `Imported & organized ${importedItems.length} new memory entries via Gemini Neural Core.`
          : "All entries from this dump were already in ULTRON's memory."
      );
    } catch (err) {
      setImportError(
        err instanceof Error ? err.message : "Bulk import failed."
      );
    } finally {
      setImporting(false);
    }
  };

  const handleDelete = (id: string) => {
    updateAndSave(memories.filter((m) => m.id !== id));
  };

  const handleTogglePin = (id: string) => {
    updateAndSave(
      memories.map((m) => (m.id === id ? { ...m, pinned: !m.pinned } : m))
    );
  };

  const handleSaveEdit = (id: string) => {
    if (!editingText.trim()) {
      return;
    }
    updateAndSave(
      memories.map((m) =>
        m.id === id
          ? {
              ...m,
              content: editingText.trim(),
              category: editingCategory,
              updatedAt: new Date().toISOString(),
            }
          : m
      )
    );
    setEditingId(null);
  };

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(memories, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ultron-memories.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportMarkdown = () => {
    const md = buildMarkdownExport(memories);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ultron-memories.md";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex min-h-screen flex-col">
      <PwaRegistrar />
      <UltronNav googleStatus={googleStatus} />

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-5 px-3 py-6 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#ff3046]/25 bg-[#07070d]/90 p-5">
          <div>
            <div className="flex items-center gap-2">
              <Brain className="h-5 w-5 text-[#ff3046]" />
              <h1 className="font-[family-name:var(--font-orbitron)] text-lg font-bold tracking-wider text-white">
                MEMORY VAULT
              </h1>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              All memories and Rules are injected into Gemini Neural Core on every chat &amp; voice request.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportJson}
              className="flex items-center gap-1.5 rounded-xl border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3 py-2 text-xs font-mono text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Memories (JSON)</span>
            </button>
            <button
              type="button"
              onClick={handleExportMarkdown}
              className="flex items-center gap-1.5 rounded-xl border border-[#ff3046]/40 bg-[#ff3046]/10 px-3 py-2 text-xs font-mono text-zinc-100 hover:bg-[#ff3046]/20 cursor-pointer"
            >
              <FileText className="h-3.5 w-3.5 text-[#ff3046]" />
              <span>Export Markdown</span>
            </button>
            <button
              type="button"
              onClick={() => updateAndSave(CLIENT_SEED_MEMORIES)}
              className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-mono text-zinc-300 hover:bg-white/10 cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Seeds</span>
            </button>
          </div>
        </div>

        <section className="space-y-3 rounded-2xl border border-[#00e5ff]/25 bg-[#060811]/95 p-5 shadow-[0_0_30px_rgba(0,229,255,0.06)]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Upload className="h-4 w-4 text-[#00e5ff]" />
              <h2 className="font-[family-name:var(--font-orbitron)] text-sm font-bold tracking-wider text-white">
                BULK IMPORT (CHATGPT / PROFILE EXPORT)
              </h2>
            </div>
            <span className="text-[11px] font-mono text-[#00e5ff]/80">
              Auto-sorted into Rules, Identity, Projects, Fitness &amp; Tasks
            </span>
          </div>

          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            rows={5}
            placeholder="Paste your ChatGPT Saved Memories, Custom Instructions, behavioral rules, EMPOWERLIFE4U details, fitness/diet targets, or SYBSc CS tasks here..."
            className="w-full rounded-xl border border-white/15 bg-black/75 p-3.5 text-sm text-zinc-200 placeholder:text-zinc-600 focus:border-[#00e5ff]/60 focus:outline-none"
          />

          {importError && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300">
              {importError}
            </div>
          )}

          {importStatus && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3.5 py-2 text-xs font-mono text-emerald-300">
              {importStatus}
            </div>
          )}

          <div className="flex items-center justify-end gap-2">
            {bulkText && (
              <button
                type="button"
                onClick={() => {
                  setBulkText("");
                  setImportError(null);
                  setImportStatus(null);
                }}
                className="rounded-xl border border-white/10 px-3 py-2 text-xs font-mono text-zinc-400 hover:text-white cursor-pointer"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              disabled={importing || !bulkText.trim()}
              onClick={handleBulkImport}
              className="flex items-center gap-2 rounded-xl bg-[#ff3046] px-4 py-2 text-xs font-semibold text-white shadow-[0_0_20px_rgba(255,48,70,0.35)] hover:bg-[#ff475b] disabled:opacity-45 cursor-pointer"
            >
              {importing ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="h-4 w-4" />
              )}
              <span>{importing ? "Organizing..." : "Import & Organize"}</span>
            </button>
          </div>
        </section>

        <form
          onSubmit={handleAdd}
          className="flex flex-col gap-2 rounded-2xl border border-white/10 bg-[#06070c] p-4 sm:flex-row"
        >
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as MemoryCategory)}
            className="rounded-xl border border-white/15 bg-black px-3 py-2 text-xs font-mono text-[#00e5ff] focus:outline-none"
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c.toUpperCase()}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="Add a rule, identity fact, project note, fitness target, or task..."
            className="flex-1 rounded-xl border border-white/15 bg-black/70 px-3.5 py-2 text-sm text-white placeholder:text-zinc-600 focus:border-[#ff3046]/60 focus:outline-none"
          />
          <button
            type="submit"
            className="flex items-center justify-center gap-1.5 rounded-xl bg-[#ff3046] px-4 py-2 text-xs font-semibold text-white hover:bg-[#ff475b] cursor-pointer"
          >
            <Plus className="h-4 w-4" />
            <span>Add Memory</span>
          </button>
        </form>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search memories..."
              className="w-full rounded-xl border border-white/15 bg-black/60 pl-9 pr-3 py-2 text-xs text-white placeholder:text-zinc-600 focus:border-[#00e5ff]/60 focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setSelectedCategory("all")}
              className={`rounded-full px-2.5 py-1 text-[11px] font-mono cursor-pointer ${
                selectedCategory === "all"
                  ? "bg-[#ff3046] text-white"
                  : "border border-white/10 text-zinc-400 hover:text-white"
              }`}
            >
              ALL ({memories.length})
            </button>
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`rounded-full px-2.5 py-1 text-[11px] font-mono cursor-pointer ${
                  selectedCategory === cat
                    ? "bg-[#00e5ff]/25 text-[#00e5ff] border border-[#00e5ff]/50"
                    : "border border-white/10 text-zinc-400 hover:text-white"
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-2.5">
          {filtered.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-black/40 p-8 text-center text-sm text-zinc-500">
              No matching memories found, Boss.
            </div>
          ) : (
            filtered.map((mem) => (
              <div
                key={mem.id}
                className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center ${
                  mem.category === "rules"
                    ? "border-[#ff3046]/35 bg-[#11060b]/85"
                    : "border-white/10 bg-[#080911]/90"
                }`}
              >
                <div className="flex-1 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-[10px] font-mono uppercase ${
                        mem.category === "rules"
                          ? "border-[#ff3046]/50 bg-[#ff3046]/20 text-[#ff6b7d]"
                          : "border-[#00e5ff]/35 bg-[#00e5ff]/10 text-[#00e5ff]"
                      }`}
                    >
                      {mem.category}
                    </span>
                    <span className="text-[10px] font-mono uppercase text-zinc-500">
                      source: {mem.source}
                    </span>
                    {mem.pinned && (
                      <span className="text-[10px] font-mono uppercase text-[#ff3046]">
                        PINNED
                      </span>
                    )}
                  </div>

                  {editingId === mem.id ? (
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <select
                        value={editingCategory}
                        onChange={(e) =>
                          setEditingCategory(e.target.value as MemoryCategory)
                        }
                        className="rounded-lg border border-white/20 bg-black px-2 py-1 text-xs font-mono text-[#00e5ff]"
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        className="flex-1 rounded-lg border border-[#00e5ff]/50 bg-black px-3 py-1 text-sm text-white focus:outline-none"
                      />
                    </div>
                  ) : (
                    <p className="text-sm text-zinc-200">{mem.content}</p>
                  )}
                </div>

                <div className="flex items-center gap-1.5 self-end sm:self-center">
                  {editingId === mem.id ? (
                    <>
                      <button
                        type="button"
                        onClick={() => handleSaveEdit(mem.id)}
                        className="rounded-lg bg-emerald-500/20 p-2 text-emerald-300 hover:bg-emerald-500/30 cursor-pointer"
                      >
                        <Check className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg bg-white/10 p-2 text-zinc-300 hover:bg-white/20 cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleTogglePin(mem.id)}
                        title="Pin memory"
                        className={`rounded-lg p-2 cursor-pointer ${
                          mem.pinned
                            ? "bg-[#ff3046]/20 text-[#ff3046]"
                            : "text-zinc-500 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        <Pin className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(mem.id);
                          setEditingText(mem.content);
                          setEditingCategory(mem.category);
                        }}
                        title="Edit memory"
                        className="rounded-lg p-2 text-zinc-400 hover:bg-white/10 hover:text-[#00e5ff] cursor-pointer"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(mem.id)}
                        title="Delete memory"
                        className="rounded-lg p-2 text-zinc-400 hover:bg-red-500/20 hover:text-red-400 cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </main>
    </div>
  );
}

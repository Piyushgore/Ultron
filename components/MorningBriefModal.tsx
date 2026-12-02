"use client";

import {
  AlertTriangle,
  Calendar,
  ExternalLink,
  Loader2,
  PlaySquare,
  RefreshCw,
  TrendingUp,
  Volume2,
  X,
} from "lucide-react";
import { useState } from "react";
import { extractWatchlistFromMemories } from "@/lib/client/memory-client";
import type { MemoryItem, MorningBriefResult } from "@/lib/types";

export function MorningBriefModal(props: {
  open: boolean;
  memories: MemoryItem[];
  muted: boolean;
  onClose: () => void;
  onSpeak: (text: string) => void;
  onUpdateWatchlistMemory: (tickers: string[]) => void;
}) {
  const { open, memories, muted, onClose, onSpeak, onUpdateWatchlistMemory } =
    props;

  const [watchlistInput, setWatchlistInput] = useState(() =>
    extractWatchlistFromMemories(memories).join(", ")
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [brief, setBrief] = useState<MorningBriefResult | null>(null);

  if (!open) {
    return null;
  }

  const runBrief = async () => {
    const tickers = watchlistInput
      .split(/[,;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    if (tickers.length > 0) {
      onUpdateWatchlistMemory(tickers);
    }

    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/morning-brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          watchlist: tickers,
          memories,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate morning brief.");
      }
      setBrief(data);
      if (!muted && data.spokenSummary) {
        onSpeak(data.spokenSummary);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load morning brief."
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-3 backdrop-blur-md">
      <div className="relative flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#00e5ff]/40 bg-[#07080f] shadow-[0_0_50px_rgba(0,229,255,0.2)]">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <TrendingUp className="h-4 w-4 text-[#00e5ff]" />
            <h2 className="font-[family-name:var(--font-orbitron)] text-sm font-bold tracking-wider text-white">
              PRE-MARKET MORNING BRIEF
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          <div className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3.5 py-2 text-xs font-mono text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>General info, not investment advice</span>
          </div>

          <div className="space-y-1.5">
            <label className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
              Watchlist (comma-separated)
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={watchlistInput}
                onChange={(e) => setWatchlistInput(e.target.value)}
                placeholder="NIFTY 50, RELIANCE, TCS, TATAMOTORS, HDFCBANK"
                className="flex-1 rounded-xl border border-white/15 bg-black/70 px-3 py-2 text-xs font-mono text-white focus:border-[#00e5ff]/60 focus:outline-none"
              />
              <button
                type="button"
                disabled={loading}
                onClick={runBrief}
                className="flex items-center gap-1.5 rounded-xl bg-[#ff3046] px-4 py-2 text-xs font-semibold text-white hover:bg-[#ff475b] disabled:opacity-50 cursor-pointer"
              >
                {loading ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <RefreshCw className="h-4 w-4" />
                )}
                <span>{brief ? "Refresh" : "Run Brief"}</span>
              </button>
            </div>
          </div>

          {error && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2 text-xs text-red-300">
              {error}
            </div>
          )}

          {brief && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-black/50 p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase text-[#00e5ff] mb-2">
                    <Calendar className="h-3.5 w-3.5" />
                    <span>Today&apos;s Calendar ({brief.calendarEvents.length})</span>
                  </div>
                  {brief.calendarEvents.length > 0 ? (
                    <ul className="space-y-1 text-xs text-zinc-300">
                      {brief.calendarEvents.slice(0, 4).map((ev) => (
                        <li key={ev.id} className="truncate">
                          &bull; {ev.summary}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-xs text-zinc-500">
                      {brief.googleConnected
                        ? "No events scheduled today."
                        : "Connect Google in Hub for calendar sync."}
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-white/10 bg-black/50 p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-mono uppercase text-[#ff3046] mb-2">
                    <PlaySquare className="h-3.5 w-3.5" />
                    <span>YouTube Pulse</span>
                  </div>
                  {brief.youtubeChannel ? (
                    <div className="text-xs text-zinc-300 space-y-0.5">
                      <p className="font-semibold text-white truncate">
                        {brief.youtubeChannel.title}
                      </p>
                      <p className="font-mono text-[11px] text-zinc-400">
                        {Number(brief.youtubeChannel.subscribers).toLocaleString()}{" "}
                        subs &middot;{" "}
                        {Number(brief.youtubeChannel.views).toLocaleString()} views
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-zinc-500">
                      {brief.googleConnected
                        ? "No YouTube channel data."
                        : "Connect Google in Hub for YouTube stats."}
                    </p>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-[#00e5ff]/25 bg-[#04070d] p-4">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-[#00e5ff]">
                    Gemini Neural Core + Search Grounding
                  </span>
                  <button
                    type="button"
                    onClick={() => onSpeak(brief.spokenSummary)}
                    className="inline-flex items-center gap-1 rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2.5 py-1 text-[11px] font-mono text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer"
                  >
                    <Volume2 className="h-3 w-3" />
                    Read Aloud
                  </button>
                </div>
                <div className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-200">
                  {brief.briefMarkdown}
                </div>

                {brief.groundingSources.length > 0 && (
                  <div className="mt-3 border-t border-white/10 pt-2.5">
                    <p className="text-[10px] font-mono uppercase text-zinc-500 mb-1.5">
                      Live Search Sources
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {brief.groundingSources.map((src, i) => (
                        <a
                          key={i}
                          href={src.uri}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] text-zinc-300 hover:border-[#00e5ff]/50 hover:text-[#00e5ff]"
                        >
                          <span className="max-w-[180px] truncate">
                            {src.title}
                          </span>
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

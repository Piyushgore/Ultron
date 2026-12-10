"use client";

import Link from "next/link";
import {
  Calendar,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  LogIn,
  LogOut,
  Plus,
  PlaySquare,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { PwaRegistrar } from "@/components/PwaRegistrar";
import { UltronNav } from "@/components/UltronNav";
import { readClientMemories } from "@/lib/client/memory-client";
import type {
  CalendarEventItem,
  GoogleStatus,
  YouTubeDashboardData,
} from "@/lib/types";

interface VideoIdea {
  title: string;
  hook: string;
  angle: string;
}

interface CommentDraft {
  commentId: string;
  author: string;
  originalComment: string;
  draftReply: string;
  approved?: boolean;
}

export default function GoogleHubPage() {
  const [status, setStatus] = useState<GoogleStatus | null>(null);
  const [events, setEvents] = useState<CalendarEventItem[]>([]);
  const [youtube, setYoutube] = useState<YouTubeDashboardData | null>(null);
  const [ideas, setIdeas] = useState<VideoIdea[]>([]);
  const [drafts, setDrafts] = useState<CommentDraft[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [generatingAi, setGeneratingAi] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [eventSummary, setEventSummary] = useState("");
  const [eventStart, setEventStart] = useState("");
  const [eventEnd, setEventEnd] = useState("");
  const [creatingEvent, setCreatingEvent] = useState(false);

  const loadHubData = useCallback(async () => {
    setLoadingData(true);
    setError(null);
    try {
      const statusRes = await fetch("/api/auth/google/status", {
        cache: "no-store",
      });
      const st = (await statusRes.json()) as GoogleStatus;
      setStatus(st);

      if (st.connected) {
        const [calRes, ytRes] = await Promise.all([
          fetch("/api/google/calendar"),
          fetch("/api/google/youtube"),
        ]);
        if (calRes.ok) {
          const calJson = await calRes.json();
          setEvents(calJson.events || []);
        }
        if (ytRes.ok) {
          const ytJson = await ytRes.json();
          setYoutube(ytJson);
        }
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Google data."
      );
    } finally {
      setLoadingData(false);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadHubData();
    }, 0);
    return () => clearTimeout(id);
  }, [loadHubData]);

  const handleDisconnect = async () => {
    await fetch("/api/auth/google/logout", { method: "POST" });
    setEvents([]);
    setYoutube(null);
    setIdeas([]);
    setDrafts([]);
    loadHubData();
  };

  const handleGenerateYouTubeAi = async () => {
    if (!youtube) {
      return;
    }
    setGeneratingAi(true);
    setError(null);
    try {
      const res = await fetch("/api/google/youtube", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          youtubeData: youtube,
          memories: readClientMemories(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to generate YouTube drafts.");
      }
      setIdeas(data.videoIdeas || []);
      setDrafts(data.commentDrafts || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "AI generation failed.");
    } finally {
      setGeneratingAi(false);
    }
  };

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!eventSummary.trim() || !eventStart || !eventEnd) {
      return;
    }
    setCreatingEvent(true);
    setError(null);
    try {
      const res = await fetch("/api/google/calendar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          summary: eventSummary.trim(),
          startIso: new Date(eventStart).toISOString(),
          endIso: new Date(eventEnd).toISOString(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Could not create event.");
      }
      setEventSummary("");
      setEventStart("");
      setEventEnd("");
      await loadHubData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Calendar write failed.");
    } finally {
      setCreatingEvent(false);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1600);
  };

  return (
    <div className="flex min-h-screen flex-col">
      <PwaRegistrar />
      <UltronNav googleStatus={status} />

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-5 px-3 py-6 sm:px-6">
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#00e5ff]/25 bg-[#070810]/90 p-5">
          <div>
            <h1 className="font-[family-name:var(--font-orbitron)] text-lg font-bold tracking-wider text-white">
              GOOGLE &amp; CREATOR HUB
            </h1>
            <p className="mt-1 text-xs text-zinc-400">
              Persistent Read + Write OAuth (Calendar, Gmail, YouTube) with No-Delete protection. Stays linked until you manually disconnect.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {status?.connected ? (
              <>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-mono text-emerald-300">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {status.email || "Connected"}
                </span>
                {!status.hasCalendarWrite && (
                  <a
                    href="/api/auth/google?write=1&next=/hub"
                    className="rounded-xl border border-[#00e5ff]/50 bg-[#00e5ff]/15 px-3 py-2 text-xs font-mono text-[#00e5ff] hover:bg-[#00e5ff]/25"
                  >
                    Enable Calendar Write
                  </a>
                )}
                {!status.hasGmailAccess && (
                  <a
                    href="/api/auth/google?gmail=1&write=1&next=/hub"
                    className="rounded-xl border border-[#ff3046]/50 bg-[#ff3046]/15 px-3 py-2 text-xs font-mono text-[#ff6b7d] hover:bg-[#ff3046]/25"
                  >
                    Enable Gmail Read &amp; Reply
                  </a>
                )}
                <button
                  type="button"
                  onClick={loadHubData}
                  disabled={loadingData}
                  className="flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-mono text-zinc-200 hover:bg-white/10 cursor-pointer"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loadingData ? "animate-spin" : ""}`}
                  />
                  <span>Refresh</span>
                </button>
                <button
                  type="button"
                  onClick={handleDisconnect}
                  className="flex items-center gap-1.5 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-mono text-red-300 hover:bg-red-500/20 cursor-pointer"
                >
                  <LogOut className="h-3.5 w-3.5" />
                  <span>Disconnect</span>
                </button>
              </>
            ) : (
              <a
                href="/api/auth/google?next=/hub"
                className="flex items-center gap-2 rounded-xl bg-[#ff3046] px-4 py-2.5 text-xs font-semibold text-white shadow-[0_0_20px_rgba(255,48,70,0.4)] hover:bg-[#ff475b]"
              >
                <LogIn className="h-4 w-4" />
                <span>Connect Google (Read + Write)</span>
              </a>
            )}
          </div>
        </section>

        {status && !status.configured && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs font-mono text-amber-200">
            GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set in .env.local yet. Configure them in Google Cloud Console first.
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-300">
            {error}
          </div>
        )}

        {status?.connected && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <section className="space-y-4 rounded-2xl border border-white/10 bg-[#07080f] p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Calendar className="h-4 w-4 text-[#00e5ff]" />
                  <h2 className="font-[family-name:var(--font-orbitron)] text-sm font-bold text-white">
                    TODAY&apos;S SCHEDULE
                  </h2>
                </div>
                <span className="text-[11px] font-mono text-zinc-500">
                  Asia/Kolkata
                </span>
              </div>

              {events.length === 0 ? (
                <p className="rounded-xl border border-white/10 bg-black/40 p-4 text-xs text-zinc-500">
                  No meetings or lectures on your primary Google Calendar today.
                </p>
              ) : (
                <div className="space-y-2">
                  {events.map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between rounded-xl border border-white/10 bg-black/50 p-3 text-xs"
                    >
                      <div>
                        <p className="font-semibold text-white">{ev.summary}</p>
                        <p className="font-mono text-[11px] text-zinc-400">
                          {ev.allDay
                            ? "All Day"
                            : new Date(ev.start).toLocaleTimeString("en-IN", {
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                          {ev.location ? ` · ${ev.location}` : ""}
                        </p>
                      </div>
                      {ev.htmlLink && (
                        <a
                          href={ev.htmlLink}
                          target="_blank"
                          rel="noreferrer"
                          className="text-[#00e5ff] hover:underline"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <form
                onSubmit={handleCreateEvent}
                className="space-y-2.5 border-t border-white/10 pt-4"
              >
                <p className="text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                  Quick Create Event
                </p>
                <input
                  type="text"
                  value={eventSummary}
                  onChange={(e) => setEventSummary(e.target.value)}
                  placeholder="Event title (e.g. EMPOWERLIFE4U Client Call)"
                  className="w-full rounded-xl border border-white/15 bg-black/70 px-3 py-2 text-xs text-white focus:border-[#00e5ff]/60 focus:outline-none"
                />
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    type="datetime-local"
                    value={eventStart}
                    onChange={(e) => setEventStart(e.target.value)}
                    className="rounded-xl border border-white/15 bg-black/70 px-3 py-2 text-xs text-zinc-200 focus:outline-none"
                  />
                  <input
                    type="datetime-local"
                    value={eventEnd}
                    onChange={(e) => setEventEnd(e.target.value)}
                    className="rounded-xl border border-white/15 bg-black/70 px-3 py-2 text-xs text-zinc-200 focus:outline-none"
                  />
                </div>
                {status.hasCalendarWrite ? (
                  <button
                    type="submit"
                    disabled={creatingEvent}
                    className="flex items-center gap-1.5 rounded-xl bg-[#00e5ff]/20 border border-[#00e5ff]/50 px-3.5 py-2 text-xs font-mono text-[#00e5ff] hover:bg-[#00e5ff]/30 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>
                      {creatingEvent ? "Scheduling..." : "Add to Google Calendar"}
                    </span>
                  </button>
                ) : (
                  <a
                    href="/api/auth/google?write=1&next=/hub"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-xs font-mono text-amber-200"
                  >
                    Grant Calendar Write Scope to Create Events
                  </a>
                )}
              </form>
            </section>

            <section className="space-y-4 rounded-2xl border border-white/10 bg-[#07080f] p-5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <PlaySquare className="h-4 w-4 text-[#ff3046]" />
                  <h2 className="font-[family-name:var(--font-orbitron)] text-sm font-bold text-white">
                    YOUTUBE CHANNEL
                  </h2>
                </div>
                <div className="flex items-center gap-2">
                  <Link
                    href="/studio"
                    className="rounded-xl border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3 py-1.5 text-xs font-mono text-[#00e5ff] hover:bg-[#00e5ff]/20"
                  >
                    YouTube Studio
                  </Link>
                  {youtube?.channel && (
                    <button
                      type="button"
                      disabled={generatingAi}
                      onClick={handleGenerateYouTubeAi}
                      className="flex items-center gap-1.5 rounded-xl bg-[#ff3046] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#ff475b] disabled:opacity-50 cursor-pointer"
                    >
                      {generatingAi ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="h-3.5 w-3.5" />
                      )}
                      <span>Ideas &amp; Draft Replies</span>
                    </button>
                  )}
                </div>
              </div>

              {youtube?.channel ? (
                <>
                  <div className="grid grid-cols-3 gap-2 rounded-xl border border-[#ff3046]/25 bg-black/50 p-3 text-center">
                    <div>
                      <p className="text-[10px] font-mono uppercase text-zinc-500">
                        Subscribers
                      </p>
                      <p className="text-base font-bold text-white">
                        {Number(youtube.channel.subscribers).toLocaleString()}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-mono uppercase text-zinc-500">
                        Total Views
                      </p>
                      <p className="text-base font-bold text-[#00e5ff]">
                        {Number(youtube.channel.views).toLocaleString()}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] font-mono uppercase text-zinc-500">
                        Videos
                      </p>
                      <p className="text-base font-bold text-white">
                        {Number(youtube.channel.videos).toLocaleString()}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-[11px] font-mono uppercase text-zinc-400">
                      Latest Uploads
                    </p>
                    {youtube.latestVideos.slice(0, 4).map((v) => (
                      <div
                        key={v.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/40 p-2.5 text-xs"
                      >
                        <p className="truncate font-medium text-zinc-200">
                          {v.title}
                        </p>
                        <span className="shrink-0 font-mono text-[11px] text-zinc-400">
                          {Number(v.views).toLocaleString()} views
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="space-y-2">
                    <p className="text-[11px] font-mono uppercase text-zinc-400">
                      Top Comments
                    </p>
                    {youtube.topComments.slice(0, 4).map((c) => (
                      <div
                        key={c.id}
                        className="rounded-xl border border-white/10 bg-black/40 p-2.5 text-xs"
                      >
                        <p className="font-mono text-[11px] text-[#00e5ff]">
                          {c.author}
                        </p>
                        <p className="mt-0.5 text-zinc-300 line-clamp-2">
                          {c.text}
                        </p>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="rounded-xl border border-white/10 bg-black/40 p-4 text-xs text-zinc-500">
                  No YouTube channel returned for this Google account.
                </p>
              )}
            </section>
          </div>
        )}

        {(ideas.length > 0 || drafts.length > 0) && (
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="space-y-3 rounded-2xl border border-[#ff3046]/25 bg-[#07080f] p-5">
              <h3 className="font-[family-name:var(--font-orbitron)] text-sm font-bold text-[#ff3046]">
                SUGGESTED VIDEO IDEAS &amp; TITLES
              </h3>
              {ideas.map((idea, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-white/10 bg-black/50 p-3.5 text-xs space-y-1"
                >
                  <p className="font-semibold text-white">{idea.title}</p>
                  <p className="text-[#00e5ff]">Hook: {idea.hook}</p>
                  <p className="text-zinc-400">{idea.angle}</p>
                </div>
              ))}
            </div>

            <div className="space-y-3 rounded-2xl border border-[#00e5ff]/25 bg-[#07080f] p-5">
              <h3 className="font-[family-name:var(--font-orbitron)] text-sm font-bold text-[#00e5ff]">
                COMMENT REPLY DRAFTS (APPROVAL REQUIRED)
              </h3>
              {drafts.map((d, idx) => (
                <div
                  key={d.commentId || idx}
                  className="rounded-xl border border-white/10 bg-black/50 p-3.5 text-xs space-y-2"
                >
                  <p className="text-zinc-400">
                    <span className="text-white font-semibold">{d.author}:</span>{" "}
                    &ldquo;{d.originalComment}&rdquo;
                  </p>
                  <textarea
                    value={d.draftReply}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDrafts((prev) =>
                        prev.map((item, i) =>
                          i === idx ? { ...item, draftReply: val } : item
                        )
                      );
                    }}
                    rows={2}
                    className="w-full rounded-lg border border-white/15 bg-black p-2 text-xs text-zinc-200 focus:border-[#00e5ff]/60 focus:outline-none"
                  />
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setDrafts((prev) =>
                          prev.map((item, i) =>
                            i === idx ? { ...item, approved: true } : item
                          )
                        );
                        handleCopy(d.commentId || String(idx), d.draftReply);
                      }}
                      className="flex items-center gap-1 rounded-lg bg-emerald-500/20 border border-emerald-500/40 px-2.5 py-1 text-[11px] font-mono text-emerald-300 cursor-pointer"
                    >
                      {copiedId === (d.commentId || String(idx)) ? (
                        <Check className="h-3 w-3" />
                      ) : (
                        <Copy className="h-3 w-3" />
                      )}
                      <span>
                        {d.approved ? "Approved & Copied" : "Approve & Copy"}
                      </span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BarChart3,
  CheckCircle2,
  Film,
  Lock,
  RefreshCw,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { UltronNav } from "@/components/UltronNav";
import { YouTubeProductionPanel } from "@/components/YouTubeProductionPanel";
import { YouTubePerformanceFeedbackPanel } from "@/components/YouTubePerformanceFeedbackPanel";
import { YouTubeStrategistPanel } from "@/components/YouTubeStrategistPanel";
import { YouTubeStudioVoicePanel } from "@/components/YouTubeStudioVoicePanel";
import type { GoogleStatus } from "@/lib/types";
import type {
  YouTubeGroupSummary,
  YouTubeStudioIntelligenceReport,
  YouTubeVideoComparison,
} from "@/lib/server/youtube-studio/types";

function formatNumber(n: number | string | null | undefined): string {
  if (n === null || n === undefined) return "—";
  const num = Number(n);
  if (!Number.isFinite(num)) return "—";
  return num.toLocaleString();
}

function formatPctDelta(val: number | null): string {
  if (val === null) return "—";
  return `${val >= 0 ? "+" : ""}${val.toFixed(1)}%`;
}

function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return "—";
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function GroupTable(props: {
  title: string;
  groups: YouTubeGroupSummary[];
}) {
  const { title, groups } = props;
  return (
    <div className="rounded-2xl border border-white/10 bg-[#08080f] p-4">
      <h3 className="text-xs font-mono uppercase tracking-wider text-zinc-400 mb-3">
        {title}
      </h3>
      {groups.length === 0 ? (
        <p className="text-xs text-zinc-500 font-mono">No grouped video data yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead>
              <tr className="border-b border-white/10 text-zinc-400">
                <th className="py-2 pr-3">Group</th>
                <th className="py-2 px-2">Videos</th>
                <th className="py-2 px-2">Avg Views</th>
                <th className="py-2 px-2">vs Baseline</th>
                <th className="py-2 px-2">Engagement</th>
                <th className="py-2 pl-2">Retention</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.key} className="border-b border-white/5 text-zinc-200">
                  <td className="py-2 pr-3">
                    <span className="font-semibold">{g.label}</span>
                    {g.lowSampleWarning && (
                      <span className="ml-2 rounded border border-amber-400/40 bg-amber-400/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                        Low sample
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-2">{g.videoCount}</td>
                  <td className="py-2 px-2">{formatNumber(g.avgViews)}</td>
                  <td
                    className={`py-2 px-2 ${
                      (g.performanceVsBaselinePct ?? 0) >= 0
                        ? "text-emerald-300"
                        : "text-rose-300"
                    }`}
                  >
                    {formatPctDelta(g.performanceVsBaselinePct)}
                  </td>
                  <td className="py-2 px-2">{g.avgEngagementRatePct.toFixed(2)}%</td>
                  <td className="py-2 pl-2">
                    {g.avgRetentionPct !== null ? `${g.avgRetentionPct}%` : "N/A"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function VideoListCard(props: {
  title: string;
  items: YouTubeVideoComparison[];
  emptyText: string;
  positive?: boolean;
}) {
  const { title, items, emptyText, positive } = props;
  return (
    <div className="rounded-2xl border border-white/10 bg-[#08080f] p-4">
      <div className="flex items-center gap-2 mb-3">
        {positive ? (
          <TrendingUp className="h-4 w-4 text-emerald-400" />
        ) : (
          <TrendingDown className="h-4 w-4 text-rose-400" />
        )}
        <h3 className="text-xs font-mono uppercase tracking-wider text-zinc-300">
          {title}
        </h3>
      </div>
      {items.length === 0 ? (
        <p className="text-xs font-mono text-zinc-500">{emptyText}</p>
      ) : (
        <div className="space-y-2.5">
          {items.map((item) => (
            <div
              key={item.video.id}
              className="rounded-xl border border-white/10 bg-black/40 p-3 text-xs font-mono"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-zinc-100 truncate">
                    {item.video.title}
                  </div>
                  <div className="mt-1 text-[11px] text-zinc-400">
                    {item.video.format} &bull; {item.video.topic} &bull;{" "}
                    {formatDuration(item.video.durationSeconds)}
                  </div>
                </div>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] ${
                    (item.viewsVsBaselinePct ?? 0) >= 0
                      ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                      : "border-rose-400/40 bg-rose-400/10 text-rose-300"
                  }`}
                >
                  {formatPctDelta(item.viewsVsBaselinePct)}
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-3 text-[11px] text-zinc-300">
                <span>Views: {formatNumber(item.video.views)}</span>
                <span>Likes: {formatNumber(item.video.likes)}</span>
                <span>Comments: {formatNumber(item.video.comments)}</span>
                <span>Eng: {item.engagementRatePct.toFixed(2)}%</span>
                {item.video.watchTimeMinutes !== null && (
                  <span>Watch: {item.video.watchTimeMinutes}m</span>
                )}
                {item.video.averageViewPercentage !== null && (
                  <span>Retention: {item.video.averageViewPercentage}%</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function YouTubeStudioPage() {
  const [report, setReport] = useState<YouTubeStudioIntelligenceReport | null>(
    null
  );
  const [googleStatus, setGoogleStatus] = useState<GoogleStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadIntelligence = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/intelligence", {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to load YouTube Studio.");
      }
      setReport(data as YouTubeStudioIntelligenceReport);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load YouTube Studio."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/google/status", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((st) => {
        if (!cancelled && st) setGoogleStatus(st as GoogleStatus);
      })
      .catch(() => {});

    fetch("/api/youtube-studio/intelligence", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || "Failed to load YouTube Studio.");
        }
        return data as YouTubeStudioIntelligenceReport;
      })
      .then((data) => {
        if (!cancelled) {
          setReport(data);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to load YouTube Studio."
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="min-h-screen bg-[#040408] text-zinc-100 flex flex-col">
      <UltronNav googleStatus={googleStatus} />
      <main className="flex-1 px-4 py-6 sm:px-6">
        <div className="mx-auto max-w-6xl space-y-6">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-3 py-1.5 text-xs font-mono text-zinc-300 hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>ULTRON Core</span>
            </Link>
            <div>
              <h1 className="text-lg font-mono font-bold tracking-wide text-white flex items-center gap-2">
                <Film className="h-5 w-5 text-[#ff3046]" />
                <span>ULTRON AUTONOMOUS YOUTUBE STUDIO</span>
              </h1>
              <p className="text-xs font-mono text-zinc-400">
                Channel Intelligence (Phase 1), Content Strategist (Phase 2) &amp; Video Production (Phase 3)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/hub"
              className="rounded-full border border-white/15 bg-black/50 px-3 py-1.5 text-xs font-mono text-zinc-300 hover:text-white"
            >
              Integrations Hub
            </Link>
            <button
              type="button"
              onClick={() => void loadIntelligence()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3.5 py-1.5 text-xs font-mono text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              <span>Refresh</span>
            </button>
          </div>
        </header>

        {error && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-500/10 p-4 text-xs font-mono text-rose-200">
            {error}
          </div>
        )}

        <YouTubeStrategistPanel />
        <YouTubePerformanceFeedbackPanel />
        <YouTubeStudioVoicePanel />
        <YouTubeProductionPanel />

        {report && (
          <>
            {/* Connection & Analytics Scope Status */}
            <section
              className={`rounded-2xl border p-4 text-xs font-mono ${
                report.connection.status === "connected"
                  ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-200"
                  : report.connection.status === "scope_missing"
                    ? "border-amber-400/40 bg-amber-400/10 text-amber-200"
                    : "border-rose-500/40 bg-rose-500/10 text-rose-200"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  {report.connection.status === "connected" ? (
                    <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                  ) : report.connection.status === "scope_missing" ? (
                    <Lock className="h-4 w-4 shrink-0 mt-0.5" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  )}
                  <div>
                    <div className="font-semibold uppercase">
                      Analytics Status: {report.connection.status.replace("_", " ")}
                    </div>
                    <p className="mt-1 text-[11px] opacity-90">
                      {report.connection.message}
                    </p>
                    {report.connection.status === "scope_missing" && (
                      <p className="mt-1 text-[11px] opacity-80">
                        Required Scope: <code>{report.connection.requiredScope}</code>
                      </p>
                    )}
                  </div>
                </div>

                {report.connection.status === "scope_missing" && (
                  <a
                    href={report.connection.authorizeUrl}
                    className="rounded-full border border-amber-300/60 bg-amber-300/20 px-4 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-300/30"
                  >
                    Authorize YouTube Analytics
                  </a>
                )}
                {report.connection.status === "disconnected" && (
                  <Link
                    href="/hub"
                    className="rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-xs font-semibold text-white hover:bg-white/20"
                  >
                    Connect Google in Hub
                  </Link>
                )}
              </div>
            </section>

            {/* Channel Overview KPIs */}
            <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-3.5 font-mono">
                <div className="text-[11px] text-zinc-400">Channel</div>
                <div className="mt-1 text-sm font-bold text-white truncate">
                  {report.channel?.title || "Not Connected"}
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-3.5 font-mono">
                <div className="text-[11px] text-zinc-400">Subscribers</div>
                <div className="mt-1 text-base font-bold text-[#00e5ff]">
                  {formatNumber(report.channel?.subscribers)}
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-3.5 font-mono">
                <div className="text-[11px] text-zinc-400">Total Views</div>
                <div className="mt-1 text-base font-bold text-white">
                  {formatNumber(report.channel?.views)}
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-3.5 font-mono">
                <div className="text-[11px] text-zinc-400">
                  Median Views ({report.baseline.sampleSize})
                </div>
                <div className="mt-1 text-base font-bold text-white">
                  {formatNumber(report.baseline.medianViews)}
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-3.5 font-mono">
                <div className="text-[11px] text-zinc-400">Avg Engagement</div>
                <div className="mt-1 text-base font-bold text-emerald-300">
                  {report.baseline.meanEngagementRatePct.toFixed(2)}%
                </div>
              </div>
              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-3.5 font-mono">
                <div className="text-[11px] text-zinc-400">Avg Retention</div>
                <div className="mt-1 text-base font-bold text-zinc-200">
                  {report.baseline.meanRetentionPct !== null
                    ? `${report.baseline.meanRetentionPct}%`
                    : "Scope Needed"}
                </div>
              </div>
            </section>

            {/* Shorts & Strategist Readiness */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-4 font-mono text-xs">
                <h3 className="uppercase tracking-wider text-zinc-400 mb-2 flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-[#00e5ff]" />
                  <span>Strategist Readiness (Phase 2 Input)</span>
                </h3>
                <div className="text-zinc-200">
                  Confidence:{" "}
                  <span className="font-bold uppercase text-[#00e5ff]">
                    {report.strategistSignals.confidence}
                  </span>
                </div>
                <div className="mt-2 text-zinc-300">
                  Proven Formats Above Baseline:{" "}
                  {report.strategistSignals.recommendedFormats.length > 0
                    ? report.strategistSignals.recommendedFormats.join(", ")
                    : "Insufficient multi-video baseline yet"}
                </div>
                {report.strategistSignals.dataGaps.length > 0 && (
                  <ul className="mt-2 list-disc list-inside space-y-1 text-[11px] text-amber-300/90">
                    {report.strategistSignals.dataGaps.map((gap) => (
                      <li key={gap}>{gap}</li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-[10px] text-zinc-500">{report.quotaNote}</p>
              </div>

              <div className="rounded-2xl border border-white/10 bg-[#08080f] p-4 font-mono text-xs">
                <h3 className="uppercase tracking-wider text-zinc-400 mb-2">
                  Shorts Performance Summary
                </h3>
                {report.shortsSummary ? (
                  <div className="grid grid-cols-2 gap-3 text-zinc-200">
                    <div>
                      <div className="text-[11px] text-zinc-400">Shorts Count</div>
                      <div className="text-sm font-bold">
                        {report.shortsSummary.count}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-zinc-400">Shorts Views</div>
                      <div className="text-sm font-bold">
                        {formatNumber(report.shortsSummary.totalViews)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-zinc-400">Avg Shorts Views</div>
                      <div className="text-sm font-bold">
                        {formatNumber(report.shortsSummary.avgViews)}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-zinc-400">Share of Views</div>
                      <div className="text-sm font-bold text-[#00e5ff]">
                        {report.shortsSummary.shareOfRecentViewsPct}%
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-zinc-500">
                    No YouTube Shorts detected in the recent upload window.
                  </p>
                )}
              </div>
            </section>

            {/* Format, Topic & Duration Comparisons */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <GroupTable title="Performance by Format" groups={report.byFormat} />
              <GroupTable title="Performance by Topic" groups={report.byTopic} />
            </section>

            <GroupTable
              title="Performance by Duration Bucket"
              groups={report.byDuration}
            />

            {/* Top & Underperforming Videos */}
            <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <VideoListCard
                title="Top-Performing Videos"
                items={report.topVideos}
                emptyText="No recent uploads available."
                positive
              />
              <VideoListCard
                title="Underperforming Videos (≤ -30% vs Median)"
                items={report.underperformingVideos}
                emptyText="No videos fell more than 30% below channel median."
              />
            </section>

            {/* Historical Snapshots */}
            <section className="rounded-2xl border border-white/10 bg-[#08080f] p-4 font-mono text-xs">
              <h3 className="uppercase tracking-wider text-zinc-400 mb-3">
                Historical Channel Snapshots ({report.snapshots.length})
              </h3>
              {report.snapshots.length === 0 ? (
                <p className="text-zinc-500">
                  No historical snapshots stored yet. Refresh while connected to record today&apos;s baseline.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left">
                    <thead>
                      <tr className="border-b border-white/10 text-zinc-400">
                        <th className="py-2 pr-3">Date (UTC)</th>
                        <th className="py-2 px-2">Subscribers</th>
                        <th className="py-2 px-2">Total Views</th>
                        <th className="py-2 px-2">Videos</th>
                        <th className="py-2 px-2">Avg Recent Views</th>
                        <th className="py-2 pl-2">Analytics</th>
                      </tr>
                    </thead>
                    <tbody>
                      {report.snapshots.map((snap) => (
                        <tr
                          key={`${snap.channelId}-${snap.snapshotDate}`}
                          className="border-b border-white/5 text-zinc-200"
                        >
                          <td className="py-2 pr-3">{snap.snapshotDate}</td>
                          <td className="py-2 px-2">
                            {formatNumber(snap.subscribers)}
                          </td>
                          <td className="py-2 px-2">
                            {formatNumber(snap.totalViews)}
                          </td>
                          <td className="py-2 px-2">{snap.videoCount}</td>
                          <td className="py-2 px-2">
                            {formatNumber(snap.avgViewsRecent)}
                          </td>
                          <td className="py-2 pl-2">
                            {snap.analyticsAvailable ? "Full" : "Data API Only"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
        </div>
      </main>
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  BookOpen,
  Lightbulb,
  RefreshCw,
  TrendingUp,
} from "lucide-react";
import type { PerformanceFeedbackReport } from "@/lib/server/youtube-studio/feedback/types";

type FeedbackTab =
  | "overview"
  | "pillars"
  | "series"
  | "recommendations"
  | "timeline";

export function YouTubePerformanceFeedbackPanel() {
  const [report, setReport] = useState<PerformanceFeedbackReport | null>(null);
  const [tab, setTab] = useState<FeedbackTab>("overview");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/youtube-studio/feedback", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load feedback.");
        return data as PerformanceFeedbackReport;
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
              : "Failed to load performance feedback."
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleRefresh = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/feedback", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh" }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Refresh failed.");
      setReport(data as PerformanceFeedbackReport);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Refresh failed.");
    } finally {
      setBusy(false);
    }
  };

  if (!report) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#07080f] p-4 font-mono text-xs text-zinc-400">
        {error ? (
          <span className="text-rose-300">{error}</span>
        ) : (
          "Loading Story Performance Feedback Loop (Phase 10)..."
        )}
      </section>
    );
  }

  return (
    <section className="space-y-4 rounded-2xl border border-[#ff3046]/25 bg-[#07080f] p-4 font-mono text-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Activity className="h-4 w-4 text-[#ff3046]" />
            <span>STORY PERFORMANCE FEEDBACK LOOP — PHASE 10</span>
          </h2>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            {report.ageNormalizationNote}
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void handleRefresh()}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3 py-1 text-[11px] text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer disabled:opacity-40"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
          <span>Refresh Analytics</span>
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
          {error}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {(
          [
            ["overview", "Overview", TrendingUp],
            ["pillars", "Pillars & Hooks", BarChart3],
            ["series", `Series (${report.seriesReports.length})`, BookOpen],
            [
              "recommendations",
              `Learning (${report.recommendations.length})`,
              Lightbulb,
            ],
            ["timeline", `Videos (${report.videos.length})`, Activity],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] cursor-pointer ${
              tab === id
                ? "border-[#ff3046]/60 bg-[#ff3046]/15 text-white"
                : "border-white/10 bg-black/40 text-zinc-400 hover:text-white"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="rounded-xl border border-white/10 bg-black/40 p-3">
              <div className="text-[10px] text-zinc-400">Analyzed Videos</div>
              <div className="text-base font-bold text-white mt-0.5">
                {report.channelOverview.analyzedVideos}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/40 p-3">
              <div className="text-[10px] text-zinc-400">Median Views / Day</div>
              <div className="text-base font-bold text-[#00e5ff] mt-0.5">
                {report.channelOverview.medianViewsPerDay ?? "Unavailable"}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/40 p-3">
              <div className="text-[10px] text-zinc-400">Avg Engagement</div>
              <div className="text-base font-bold text-emerald-300 mt-0.5">
                {report.channelOverview.avgEngagementRatePct !== null
                  ? `${report.channelOverview.avgEngagementRatePct}%`
                  : "Unavailable"}
              </div>
            </div>
            <div className="rounded-xl border border-white/10 bg-black/40 p-3">
              <div className="text-[10px] text-zinc-400">Avg Retention</div>
              <div className="text-base font-bold text-amber-300 mt-0.5">
                {report.channelOverview.avgRetentionPct !== null
                  ? `${report.channelOverview.avgRetentionPct}%`
                  : "Unavailable"}
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-1">
            <div className="text-[10px] uppercase text-zinc-400">
              Retention &amp; Data Honesty
            </div>
            {report.retentionInsights.map((line, i) => (
              <div key={i} className="text-zinc-300">
                {line}
              </div>
            ))}
          </div>
        </div>
      )}

      {tab === "pillars" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-2">
            <div className="text-[11px] uppercase text-zinc-400">
              Story Pillar Comparison
            </div>
            {report.pillarInsights.length === 0 ? (
              <div className="text-zinc-500">No published videos categorized yet.</div>
            ) : (
              report.pillarInsights.map((pi) => (
                <div
                  key={pi.key}
                  className="rounded-lg border border-white/10 bg-[#090910] p-2 space-y-0.5"
                >
                  <div className="flex justify-between text-white font-semibold">
                    <span>{pi.label}</span>
                    <span className="text-[#00e5ff]">
                      n={pi.sampleCount} ({pi.confidence})
                    </span>
                  </div>
                  <div className="text-[10px] text-zinc-400">
                    Views/day: {pi.avgViewsPerDay ?? "N/A"} &bull; Eng:{" "}
                    {pi.avgEngagementRatePct !== null
                      ? `${pi.avgEngagementRatePct}%`
                      : "N/A"}{" "}
                    &bull; Retention:{" "}
                    {pi.avgRetentionPct !== null ? `${pi.avgRetentionPct}%` : "N/A"}
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-2">
            <div className="text-[11px] uppercase text-zinc-400">
              Hook &amp; Structure Effectiveness
            </div>
            {report.hookInsights.length === 0 ? (
              <div className="text-zinc-500">No hook samples recorded yet.</div>
            ) : (
              report.hookInsights.map((hi) => (
                <div
                  key={hi.key}
                  className="rounded-lg border border-white/10 bg-[#090910] p-2 space-y-0.5"
                >
                  <div className="flex justify-between text-white font-semibold">
                    <span className="capitalize">{hi.label}</span>
                    <span className="text-emerald-300">
                      n={hi.sampleCount} ({hi.confidence})
                    </span>
                  </div>
                  <div className="text-[10px] text-zinc-400">{hi.note}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {tab === "series" && (
        <div className="space-y-2.5">
          {report.seriesReports.length === 0 ? (
            <div className="text-zinc-500">No series tracked yet.</div>
          ) : (
            report.seriesReports.map((sr) => (
              <div
                key={sr.seriesId}
                className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-white">{sr.seriesTitle}</span>
                  <span className="rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2 py-0.5 text-[10px] uppercase text-[#00e5ff]">
                    {sr.recommendation}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-300">
                  {sr.recommendationReason}
                </div>
                <div className="text-[10px] text-zinc-400">
                  Episodes: {sr.episodeCount} ({sr.publishedCount} published) &bull; Total views: {sr.totalViews.toLocaleString()} &bull; Retention trend: {sr.retentionTrend}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {tab === "recommendations" && (
        <div className="space-y-2.5">
          {report.recommendations.map((rec) => (
            <div
              key={rec.id}
              className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-1"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-white">{rec.title}</span>
                <span className="text-[10px] text-[#00e5ff]">
                  n={rec.sampleSize} &bull; {rec.confidence} confidence
                  {rec.isExperiment ? " • Experiment" : ""}
                </span>
              </div>
              <div className="text-zinc-300">{rec.action}</div>
              <div className="text-[10px] text-zinc-400">
                Evidence: {rec.evidence} &bull; Expected: {rec.expectedImprovement}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "timeline" && (
        <div className="space-y-2">
          {report.videos.length === 0 ? (
            <div className="text-zinc-500">No published videos found.</div>
          ) : (
            report.videos.map((v) => (
              <div
                key={v.videoId}
                className="rounded-lg border border-white/10 bg-black/40 p-2.5 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <div className="text-white font-semibold">{v.title}</div>
                  <div className="text-[10px] text-zinc-400">
                    Pillar: {v.pillar} &bull; Age: {v.ageDays}d ({v.ageBucket}) &bull; Hook: {v.hookStyle}
                  </div>
                </div>
                <div className="text-right text-[11px] text-zinc-300">
                  <div>{v.latestMetrics.views.toLocaleString()} views ({v.viewsPerDay ?? "N/A"}/day)</div>
                  <div className="text-[10px] text-zinc-400">
                    Eng: {v.engagementRatePct}% &bull; Retention:{" "}
                    {v.latestMetrics.averageViewPercentage !== null
                      ? `${v.latestMetrics.averageViewPercentage}%`
                      : "null"}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}

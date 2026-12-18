"use client";

import { useEffect, useState } from "react";
import {
  Check,
  Compass,
  FlaskConical,
  History,
  ListChecks,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import type {
  ContentIdea,
  ContentPlanState,
  StrategyFormatId,
} from "@/lib/server/youtube-studio/strategy/types";

const FORMAT_LABELS: Record<StrategyFormatId, string> = {
  "3d_animated_short": "3D Animated Shorts",
  cinematic_documentary: "Cinematic Documentaries",
  animated_story: "Animated Stories",
  explainer: "Explainers & Deep Dives",
  experimental: "Experimental Formats",
};

type StudioTab = "strategist" | "ideas" | "calendar" | "history";

export function YouTubeStrategistPanel() {
  const [strategy, setStrategy] = useState<ContentPlanState | null>(null);
  const [activeTab, setActiveTab] = useState<StudioTab>("strategist");
  const [busy, setBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [expandedBriefId, setExpandedBriefId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/youtube-studio/strategy", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to load strategy.");
        return data as ContentPlanState;
      })
      .then((data) => {
        if (!cancelled) {
          setStrategy(data);
          setStatusError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStatusError(
            err instanceof Error ? err.message : "Failed to load strategy."
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const postStrategy = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setStatusError(null);
    try {
      const res = await fetch("/api/youtube-studio/strategy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Strategy update failed.");
      }
      setStrategy(data as ContentPlanState);
      if (data.productionError) {
        setStatusError(
          `Idea approved, but production dispatch reported: ${String(data.productionError)}`
        );
      }
      if (
        payload.status === "approved" ||
        data.productionJob ||
        data.productionError
      ) {
        window.dispatchEvent(new CustomEvent("ultron:studio-refresh"));
      }
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : "Strategy update failed."
      );
    } finally {
      setBusy(false);
    }
  };

  if (!strategy) {
    return (
      <section className="rounded-2xl border border-white/10 bg-[#08080f] p-4 font-mono text-xs text-zinc-400">
        {statusError ? (
          <span className="text-rose-300">{statusError}</span>
        ) : (
          "Loading Autonomous Content Strategist (Phase 2)..."
        )}
      </section>
    );
  }

  const plannedOrApproved = strategy.ideas.filter(
    (i) => i.status === "planned" || i.status === "approved"
  );
  const experimentCount = plannedOrApproved.filter((i) => i.isExperiment).length;

  return (
    <section className="space-y-4 rounded-2xl border border-[#00e5ff]/25 bg-[#07080f] p-4 font-mono">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Compass className="h-4 w-4 text-[#00e5ff]" />
            <span>AUTONOMOUS CONTENT STRATEGIST — PHASE 2</span>
          </h2>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Analytics-driven format scoring, exploration/exploitation planning &amp; Phase 3 briefs (approval required; no auto-publishing)
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => void postStrategy({ action: "generate", replacePlanned: true })}
          className="inline-flex items-center gap-1.5 rounded-full border border-[#00e5ff]/50 bg-[#00e5ff]/15 px-3.5 py-1.5 text-xs font-semibold text-[#00e5ff] hover:bg-[#00e5ff]/25 cursor-pointer disabled:opacity-50"
        >
          {busy ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Sparkles className="h-3.5 w-3.5" />
          )}
          <span>
            {strategy.ideas.length > 0 ? "Regenerate Plan" : "Generate Content Plan"}
          </span>
        </button>
      </div>

      {statusError && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {statusError}
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["strategist", "Strategist Dashboard", Compass],
            ["ideas", `Content Ideas (${strategy.ideas.length})`, Sparkles],
            ["calendar", `Content Calendar (${plannedOrApproved.length})`, ListChecks],
            ["history", `Decision History (${strategy.decisions.length})`, History],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs cursor-pointer transition ${
              activeTab === id
                ? "border-[#00e5ff]/60 bg-[#00e5ff]/15 text-[#00e5ff]"
                : "border-white/10 bg-black/40 text-zinc-400 hover:text-white"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: STRATEGIST DASHBOARD */}
      {activeTab === "strategist" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-white/10 bg-black/40 p-3.5 text-xs">
            <div className="text-[11px] uppercase text-zinc-400">
              Recommended Content Direction
            </div>
            <p className="mt-1 text-zinc-100 leading-relaxed">
              {strategy.recommendedDirection}
            </p>
            <div className="mt-2 flex flex-wrap gap-3 text-[11px]">
              {strategy.strongestFormat && (
                <span className="text-emerald-300">
                  Strongest: {strategy.strongestFormat.label} ({strategy.strongestFormat.score}/100)
                </span>
              )}
              {strategy.weakestFormat && (
                <span className="text-amber-300">
                  Lowest / Untested: {strategy.weakestFormat.label} ({strategy.weakestFormat.score}/100)
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-xl border border-white/10 bg-black/40 p-3.5">
              <h3 className="text-[11px] uppercase text-zinc-400 mb-2.5">
                Format Scoring &amp; Exploration Allocation
              </h3>
              <div className="space-y-2">
                {strategy.formatScores.map((fs) => (
                  <div
                    key={fs.format}
                    className="rounded-lg border border-white/10 bg-[#090910] p-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-white">{fs.label}</span>
                      <div className="flex items-center gap-1.5 text-[10px]">
                        <span
                          className={`rounded-full border px-2 py-0.5 uppercase ${
                            fs.allocationRole === "exploit"
                              ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                              : "border-purple-400/40 bg-purple-400/10 text-purple-300"
                          }`}
                        >
                          {fs.allocationRole}
                        </span>
                        <span className="rounded-full border border-white/15 px-2 py-0.5 text-zinc-300">
                          {fs.score}/100 ({fs.confidenceLabel})
                        </span>
                      </div>
                    </div>
                    <p className="mt-1 text-[11px] text-zinc-400">
                      {fs.explanation}
                    </p>
                  </div>
                ))}
              </div>
            </div>

            <div className="space-y-4">
              <div className="rounded-xl border border-white/10 bg-black/40 p-3.5">
                <h3 className="text-[11px] uppercase text-zinc-400 mb-2">
                  Topic Opportunities
                </h3>
                <div className="space-y-2">
                  {strategy.topicOpportunities.map((t) => (
                    <div
                      key={t.topic}
                      className="rounded-lg border border-white/10 bg-[#090910] p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-zinc-100">
                          {t.topic}
                        </span>
                        <span className="text-[11px] text-[#00e5ff]">
                          Score {t.opportunityScore}/100 ({t.confidence})
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-zinc-400">
                        {t.rationale}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {strategy.dataGaps.length > 0 && (
                <div className="rounded-xl border border-amber-400/35 bg-amber-400/10 p-3.5 text-xs text-amber-200">
                  <div className="font-semibold uppercase text-[11px]">
                    Analytics Limitations &amp; Data Gaps
                  </div>
                  <ul className="mt-1.5 list-disc list-inside space-y-1 text-[11px]">
                    {strategy.dataGaps.map((g) => (
                      <li key={g}>{g}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CONTENT IDEAS */}
      {activeTab === "ideas" && (
        <div className="space-y-3">
          {strategy.ideas.length === 0 ? (
            <p className="text-xs text-zinc-400">
              No content ideas generated yet. Click &ldquo;Generate Content Plan&rdquo; above.
            </p>
          ) : (
            strategy.ideas.map((idea: ContentIdea) => (
              <div
                key={idea.id}
                className="rounded-xl border border-white/10 bg-black/50 p-3.5 text-xs space-y-2"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-zinc-300">
                        #{idea.priorityRank}
                      </span>
                      <span className="font-bold text-white">{idea.title}</span>
                      {idea.isExperiment && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-purple-400/40 bg-purple-400/10 px-2 py-0.5 text-[10px] text-purple-300">
                          <FlaskConical className="h-3 w-3" />
                          Experiment
                        </span>
                      )}
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] uppercase ${
                          idea.status === "approved"
                            ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
                            : idea.status === "rejected"
                              ? "border-rose-400/50 bg-rose-400/15 text-rose-300"
                              : "border-zinc-500/40 bg-zinc-500/10 text-zinc-300"
                        }`}
                      >
                        {idea.status}
                      </span>
                    </div>
                    <p className="mt-1 text-zinc-300">{idea.concept}</p>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      disabled={busy || idea.status === "approved"}
                      onClick={() =>
                        void postStrategy({
                          action: "update_idea",
                          ideaId: idea.id,
                          status: "approved",
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-emerald-400/20 cursor-pointer disabled:opacity-40"
                    >
                      <Check className="h-3 w-3" />
                      <span>Approve</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy || idea.status === "rejected"}
                      onClick={() =>
                        void postStrategy({
                          action: "update_idea",
                          ideaId: idea.id,
                          status: "rejected",
                        })
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-400/10 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-400/20 cursor-pointer disabled:opacity-40"
                    >
                      <X className="h-3 w-3" />
                      <span>Reject</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 text-[11px] text-zinc-400">
                  <span>Topic: {idea.topic}</span>
                  <span>Format: {FORMAT_LABELS[idea.format]}</span>
                  <span>Duration: {idea.suggestedDurationSeconds}s</span>
                  <span>Difficulty: {idea.expectedDifficulty}</span>
                  <span>Confidence: {Math.round(idea.confidenceScore * 100)}%</span>
                </div>

                <div className="text-[11px] text-zinc-300">
                  <span className="text-zinc-400">Why ULTRON selected this: </span>
                  {idea.whySelected}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <label className="text-[10px] text-zinc-400 flex items-center gap-1">
                    Override Format:
                    <select
                      value={idea.format}
                      disabled={busy}
                      onChange={(e) =>
                        void postStrategy({
                          action: "update_idea",
                          ideaId: idea.id,
                          format: e.target.value,
                        })
                      }
                      className="rounded border border-white/15 bg-[#090910] px-1.5 py-0.5 text-[11px] text-zinc-200"
                    >
                      {Object.entries(FORMAT_LABELS).map(([k, lbl]) => (
                        <option key={k} value={k}>
                          {lbl}
                        </option>
                      ))}
                    </select>
                  </label>

                  <button
                    type="button"
                    onClick={() =>
                      setExpandedBriefId(
                        expandedBriefId === idea.id ? null : idea.id
                      )
                    }
                    className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-300 hover:text-white cursor-pointer"
                  >
                    {expandedBriefId === idea.id
                      ? "Hide Phase 3 Brief"
                      : "Preview Phase 3 Brief"}
                  </button>
                </div>

                {expandedBriefId === idea.id && (
                  <div className="mt-2 rounded-lg border border-white/10 bg-[#090910] p-3 text-[11px] space-y-1.5 text-zinc-300">
                    <div>
                      <span className="text-zinc-400">Aspect / Duration: </span>
                      {idea.productionBrief.targetAspectRatio} &bull;{" "}
                      {idea.productionBrief.targetDurationSeconds}s
                    </div>
                    <div>
                      <span className="text-zinc-400">Script: </span>
                      {idea.productionBrief.scriptRequirements}
                    </div>
                    <div>
                      <span className="text-zinc-400">Scene Plan: </span>
                      {idea.productionBrief.sceneShotPlanRequirements}
                    </div>
                    <div>
                      <span className="text-zinc-400">Visual Style: </span>
                      {idea.productionBrief.visualStyleDirection}
                    </div>
                    <div>
                      <span className="text-zinc-400">Narration: </span>
                      {idea.productionBrief.narrationRequirements}
                    </div>
                    <div>
                      <span className="text-zinc-400">Subtitles: </span>
                      {idea.productionBrief.subtitleRequirements}
                    </div>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* TAB 3: CONTENT CALENDAR & CONFIG */}
      {activeTab === "calendar" && (
        <div className="space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl border border-white/10 bg-black/40 p-3.5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-zinc-400">
                Plan Size ({strategy.config.planSize} ideas)
              </span>
              <input
                type="range"
                min="3"
                max="12"
                step="1"
                value={strategy.config.planSize}
                disabled={busy}
                onChange={(e) =>
                  void postStrategy({
                    action: "update_config",
                    config: { planSize: Number(e.target.value) },
                  })
                }
                className="accent-[#00e5ff]"
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-zinc-400">
                Experiment Allocation ({Math.round(strategy.config.experimentRatio * 100)}%)
              </span>
              <input
                type="range"
                min="0.1"
                max="0.5"
                step="0.05"
                value={strategy.config.experimentRatio}
                disabled={busy}
                onChange={(e) =>
                  void postStrategy({
                    action: "update_config",
                    config: { experimentRatio: Number(e.target.value) },
                  })
                }
                className="accent-[#00e5ff]"
              />
            </label>
          </div>

          <div className="text-[11px] text-zinc-400">
            Active Queue: {plannedOrApproved.length} item(s) ({experimentCount} exploration test(s)). Nothing is published automatically.
          </div>

          <div className="space-y-2">
            {plannedOrApproved.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/40 px-3 py-2"
              >
                <div>
                  <span className="text-zinc-400 mr-2">#{item.priorityRank}</span>
                  <span className="font-semibold text-zinc-100">{item.title}</span>
                  <span className="ml-2 text-[10px] text-zinc-400">
                    ({FORMAT_LABELS[item.format]} &bull; {item.suggestedDurationSeconds}s)
                  </span>
                </div>
                <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] uppercase text-zinc-300">
                  {item.status}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 4: DECISION HISTORY */}
      {activeTab === "history" && (
        <div className="space-y-2 text-xs">
          {strategy.decisions.length === 0 ? (
            <p className="text-zinc-400">No strategy decisions logged yet.</p>
          ) : (
            strategy.decisions.map((dec) => (
              <div
                key={dec.id}
                className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-zinc-100">
                    {dec.recommendedDirection}
                  </span>
                  <span className="rounded-full border border-white/15 px-2 py-0.5 text-[10px] uppercase text-zinc-300">
                    {dec.userOutcome} &bull; {dec.confidence}
                  </span>
                </div>
                <p className="text-[11px] text-zinc-400">{dec.reasoning}</p>
                <div className="text-[10px] text-zinc-500">
                  {new Date(dec.decidedAt).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}

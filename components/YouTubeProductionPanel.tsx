"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clapperboard,
  Download,
  Loader2,
  Play,
  RotateCcw,
  Square,
} from "lucide-react";
import type {
  ContentIdea,
  ContentPlanState,
} from "@/lib/server/youtube-studio/strategy/types";
import type {
  ProductionJob,
  RenderPresetId,
} from "@/lib/server/youtube-studio/production/types";

const ACTIVE_STATES = new Set([
  "QUEUED",
  "RESEARCHING",
  "SCRIPTING",
  "STORYBOARDING",
  "ASSET_GENERATION",
  "NARRATION",
  "RENDERING",
  "QUALITY_CHECK",
]);

export function YouTubeProductionPanel() {
  const [approvedIdeas, setApprovedIdeas] = useState<ContentIdea[]>([]);
  const [jobs, setJobs] = useState<ProductionJob[]>([]);
  const [presetByIdea, setPresetByIdea] = useState<Record<string, RenderPresetId>>(
    {}
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);

  const refreshData = useCallback(async () => {
    try {
      const [stratRes, prodRes] = await Promise.all([
        fetch("/api/youtube-studio/strategy", { cache: "no-store" }),
        fetch("/api/youtube-studio/production", { cache: "no-store" }),
      ]);
      if (stratRes.ok) {
        const strat = (await stratRes.json()) as ContentPlanState;
        setApprovedIdeas(
          (strat.ideas || []).filter((i) => i.status === "approved")
        );
      }
      if (prodRes.ok) {
        const prod = (await prodRes.json()) as { jobs?: ProductionJob[] };
        setJobs(prod.jobs || []);
      }
    } catch {
      // ignore transient polling errors
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch("/api/youtube-studio/strategy", { cache: "no-store" }).then((r) =>
        r.ok ? r.json() : null
      ),
      fetch("/api/youtube-studio/production", { cache: "no-store" }).then((r) =>
        r.ok ? r.json() : null
      ),
    ])
      .then(([strat, prod]) => {
        if (cancelled) return;
        if (strat?.ideas) {
          setApprovedIdeas(
            (strat.ideas as ContentIdea[]).filter(
              (i) => i.status === "approved"
            )
          );
        }
        if (prod?.jobs) {
          setJobs(prod.jobs as ProductionJob[]);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, []);

  const hasActiveJob = jobs.some((j) => ACTIVE_STATES.has(j.status));
  useEffect(() => {
    if (!hasActiveJob) return;
    const timer = setInterval(() => {
      void refreshData();
    }, 2500);
    return () => clearInterval(timer);
  }, [hasActiveJob, refreshData]);

  const postAction = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/production", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Production action failed.");
      }
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs as ProductionJob[]);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Production action failed."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border border-[#ff3046]/25 bg-[#07080f] p-4 font-mono">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-[#ff3046]" />
            <span>AUTONOMOUS VIDEO PRODUCTION ENGINE — PHASE 3</span>
          </h2>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Local procedural 3D/HUD visuals, Kokoro/Piper narration, SRT subtitles &amp; FFmpeg CPU-friendly rendering (no public auto-upload)
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshData()}
          className="rounded-full border border-white/15 bg-black/50 px-3 py-1 text-xs text-zinc-300 hover:text-white cursor-pointer"
        >
          Sync Approved Ideas
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Approved Ideas Ready for Production */}
      <div className="space-y-2">
        <div className="text-[11px] uppercase text-zinc-400">
          Approved Ideas Ready for Production ({approvedIdeas.length})
        </div>
        {approvedIdeas.length === 0 ? (
          <p className="text-xs text-zinc-500">
            No approved ideas yet. Approve an idea in Phase 2 Content Ideas above to unlock production.
          </p>
        ) : (
          <div className="space-y-2">
            {approvedIdeas.map((idea) => {
              const defaultPreset: RenderPresetId =
                presetByIdea[idea.id] || "preview_480p";
              const isRunning = jobs.some(
                (j) => j.ideaId === idea.id && ACTIVE_STATES.has(j.status)
              );
              return (
                <div
                  key={idea.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/40 p-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-white truncate">
                      {idea.title}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {idea.format} &bull; {idea.productionBrief.targetAspectRatio}{" "}
                      &bull; {idea.suggestedDurationSeconds}s
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={defaultPreset}
                      onChange={(e) =>
                        setPresetByIdea((prev) => ({
                          ...prev,
                          [idea.id]: e.target.value as RenderPresetId,
                        }))
                      }
                      className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1 text-[11px] text-zinc-200"
                    >
                      <option value="preview_480p">Preview (480p CPU-Friendly)</option>
                      <option value="low_mem_720p">Low-Memory HD (720p)</option>
                      {idea.productionBrief.targetAspectRatio === "9:16" ? (
                        <option value="final_shorts_1080x1920">
                          Final Shorts (1080x1920, 30 FPS)
                        </option>
                      ) : (
                        <option value="final_landscape_1920x1080">
                          Final Landscape (1920x1080, 30 FPS)
                        </option>
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={busy || isRunning}
                      onClick={() =>
                        void postAction({
                          action: "start",
                          ideaId: idea.id,
                          preset: defaultPreset,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#ff3046]/50 bg-[#ff3046]/15 px-3 py-1 text-[11px] font-semibold text-rose-200 hover:bg-[#ff3046]/25 cursor-pointer disabled:opacity-40"
                    >
                      <Play className="h-3 w-3" />
                      <span>{isRunning ? "In Progress" : "Start Production"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Production Jobs Queue & Draft Preview */}
      <div className="space-y-3 pt-2 border-t border-white/10">
        <div className="text-[11px] uppercase text-zinc-400">
          Production Jobs ({jobs.length})
        </div>
        {jobs.length === 0 ? (
          <p className="text-xs text-zinc-500">No production jobs started yet.</p>
        ) : (
          jobs.map((job) => {
            const isActive = ACTIVE_STATES.has(job.status);
            const isExpanded = expandedJobId === job.id;
            return (
              <div
                key={job.id}
                className="rounded-xl border border-white/10 bg-black/50 p-3.5 text-xs space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-white flex items-center gap-2">
                      {isActive && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00e5ff]" />}
                      {job.status === "READY_FOR_REVIEW" && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                      {job.status === "FAILED" && (
                        <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                      )}
                      <span>{job.ideaTitle}</span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5">
                      {job.status} ({job.progressPct}%) &bull; {job.currentStageLabel}
                      {job.narrationProviderUsed &&
                        ` • Voice: ${job.narrationProviderUsed}`}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isActive && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void postAction({ action: "cancel", jobId: job.id })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-400/10 px-2.5 py-1 text-[11px] text-rose-300 cursor-pointer"
                      >
                        <Square className="h-3 w-3" />
                        <span>Cancel</span>
                      </button>
                    )}
                    {(job.status === "FAILED" || job.status === "CANCELLED") &&
                      job.retryCount < job.maxRetries && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void postAction({ action: "retry", jobId: job.id })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-400/10 px-2.5 py-1 text-[11px] text-amber-200 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>
                            Retry ({job.retryCount}/{job.maxRetries})
                          </span>
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedJobId(isExpanded ? null : job.id)
                      }
                      className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] text-zinc-300 hover:text-white cursor-pointer"
                    >
                      {isExpanded ? "Hide Details" : "Inspect Draft"}
                    </button>
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      job.status === "FAILED"
                        ? "bg-rose-500"
                        : job.status === "READY_FOR_REVIEW"
                          ? "bg-emerald-400"
                          : "bg-[#00e5ff]"
                    }`}
                    style={{ width: `${job.progressPct}%` }}
                  />
                </div>

                {job.error && (
                  <div className="text-[11px] text-rose-300">{job.error}</div>
                )}

                {isExpanded && (
                  <div className="space-y-3 pt-2 border-t border-white/10">
                    {/* Video Player & Download */}
                    {job.videoRef && (
                      <div className="space-y-2">
                        <video
                          controls
                          className="max-h-80 w-full rounded-xl border border-white/15 bg-black"
                          src={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                            job.id
                          )}&file=${encodeURIComponent(job.videoRef)}`}
                        />
                        <div className="flex flex-wrap gap-2">
                          <a
                            href={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                              job.id
                            )}&file=${encodeURIComponent(
                              job.videoRef
                            )}&download=1`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3 py-1 text-[11px] text-[#00e5ff]"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Download MP4 Draft</span>
                          </a>
                          {job.subtitleRef && (
                            <a
                              href={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                                job.id
                              )}&file=${encodeURIComponent(
                                job.subtitleRef
                              )}&download=1`}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1 text-[11px] text-zinc-200"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>Download Subtitles (.srt)</span>
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Quality Report */}
                    {job.qualityReport && (
                      <div className="rounded-lg border border-white/10 bg-[#090910] p-3 text-[11px] space-y-1.5">
                        <div className="font-semibold text-zinc-200">
                          Quality Control Report:{" "}
                          <span
                            className={
                              job.qualityReport.overallPassed
                                ? "text-emerald-300"
                                : "text-rose-300"
                            }
                          >
                            {job.qualityReport.overallPassed ? "PASSED" : "FAILED"}
                          </span>
                        </div>
                        {job.qualityReport.checks.map((chk) => (
                          <div key={chk.name} className="text-zinc-300">
                            <span className="uppercase text-[10px] mr-2 text-zinc-400">
                              [{chk.status}]
                            </span>
                            {chk.detail}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Script & Scenes */}
                    {job.script && (
                      <div className="space-y-2">
                        <div className="text-[11px] text-zinc-400">
                          Storyboard &amp; Narration ({job.script.scenes.length} scenes, ~
                          {job.script.totalEstimatedSeconds}s)
                        </div>
                        {job.script.scenes.map((sc) => (
                          <div
                            key={sc.index}
                            className="rounded-lg border border-white/10 bg-[#090910] p-2.5 text-[11px] space-y-1"
                          >
                            <div className="font-semibold text-zinc-200">
                              Scene {sc.index}: {sc.title} ({sc.durationSeconds}s &bull;{" "}
                              {sc.cameraDirection})
                            </div>
                            <div className="text-zinc-300">{sc.narrationText}</div>
                            {sc.audioAssetRef && (
                              <audio
                                controls
                                className="h-8 w-full mt-1"
                                src={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                                  job.id
                                )}&file=${encodeURIComponent(sc.audioAssetRef)}`}
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}

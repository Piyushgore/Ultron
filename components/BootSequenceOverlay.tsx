"use client";

import { ArrowRight, CheckCircle2, Cpu, ShieldAlert, X } from "lucide-react";
import { useEffect } from "react";
import {
  type BootReadinessReport,
  formatReadinessLabel,
  type ReadinessState,
} from "@/lib/client/boot-readiness";

function badgeClasses(state: ReadinessState): string {
  switch (state) {
    case "ONLINE":
      return "border-emerald-400/40 bg-emerald-400/10 text-emerald-300";
    case "DEGRADED":
      return "border-amber-400/40 bg-amber-400/10 text-amber-200";
    case "UNAVAILABLE":
      return "border-rose-500/40 bg-rose-500/10 text-rose-300";
    case "NOT_CONFIGURED":
      return "border-zinc-600/50 bg-zinc-800/60 text-zinc-400";
    case "CHECKING":
    default:
      return "border-[#00e5ff]/40 bg-[#00e5ff]/10 text-[#00e5ff]";
  }
}

function overallClasses(state: BootReadinessReport["overallState"]): string {
  switch (state) {
    case "ONLINE":
      return "text-emerald-300 border-emerald-400/40 bg-emerald-400/10";
    case "DEGRADED":
      return "text-amber-200 border-amber-400/40 bg-amber-400/10";
    case "UNAVAILABLE":
      return "text-rose-300 border-rose-500/40 bg-rose-500/10";
    case "CHECKING":
    default:
      return "text-[#00e5ff] border-[#00e5ff]/40 bg-[#00e5ff]/10";
  }
}

export function BootSequenceOverlay(props: {
  report: BootReadinessReport;
  reducedMotion: boolean;
  onDismiss: () => void;
}) {
  const { report, reducedMotion, onDismiss } = props;
  const isChecking = report.overallState === "CHECKING";

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onDismiss();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onDismiss]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="ULTRON System Initialization"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-[#030306]/95 ultron-grid-bg px-4 py-6 backdrop-blur-md"
    >
      <div className="w-full max-w-lg rounded-2xl border border-white/15 bg-black/80 p-5 sm:p-6 shadow-[0_0_50px_rgba(0,229,255,0.08)]">
        <div className="flex items-start justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 items-center justify-center rounded-xl border border-[#00e5ff]/40 bg-[#00e5ff]/10 text-[#00e5ff] ${
                isChecking && !reducedMotion ? "animate-pulse" : ""
              }`}
            >
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <h2 className="font-display text-sm sm:text-base font-bold tracking-[0.22em] text-white uppercase">
                ULTRON CORE
              </h2>
              <p className="font-mono text-[11px] text-zinc-400">
                System Initialization &amp; Readiness Verification
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onDismiss}
            aria-label="Skip initialization sequence"
            className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/5 px-2.5 py-1 font-mono text-[11px] text-zinc-300 hover:bg-white/10 cursor-pointer"
          >
            <X className="h-3 w-3" />
            <span>Skip</span>
          </button>
        </div>

        <div className="mt-4 flex items-center justify-between gap-2">
          <span className="font-mono text-[11px] uppercase tracking-wider text-zinc-400">
            Overall Readiness
          </span>
          <span
            className={`rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider ${overallClasses(
              report.overallState
            )}`}
          >
            {report.overallState}
          </span>
        </div>

        <ul className="mt-3 space-y-2">
          {report.items.map((item) => (
            <li
              key={item.id}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-3 py-2"
            >
              <div className="min-w-0">
                <p className="font-mono text-xs font-medium text-zinc-100">
                  {item.label}
                </p>
                <p className="truncate font-mono text-[10px] text-zinc-400">
                  {item.detail}
                </p>
              </div>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${badgeClasses(
                  item.state
                )}`}
              >
                {formatReadinessLabel(item.state)}
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-t border-white/10 pt-4">
          <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-400">
            {isChecking ? (
              <span>Verifying live services...</span>
            ) : report.chatReady ? (
              <>
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>
                  {report.overallState === "ONLINE"
                    ? "All verified systems ready."
                    : "Core chat online. Unavailable features will stay safely disabled."}
                </span>
              </>
            ) : (
              <>
                <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                <span>Core AI providers unavailable. Opening interface in limited mode.</span>
              </>
            )}
          </div>

          <button
            type="button"
            onClick={onDismiss}
            className="inline-flex items-center justify-center gap-1.5 rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/15 px-3.5 py-1.5 font-mono text-[11px] font-medium text-[#00e5ff] hover:bg-[#00e5ff]/25 cursor-pointer"
          >
            <span>{isChecking ? "Continue" : "Enter Interface"}</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}

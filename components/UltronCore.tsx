"use client";

import { Mic, MicOff, Square } from "lucide-react";
import { useHudTheme } from "@/components/HudThemeProvider";
import { resolveEffectiveHudColors } from "@/lib/client/theme/hud-theme";

export type CoreState =
  | "idle"
  | "wake_standby"
  | "listening"
  | "thinking"
  | "executing"
  | "speaking"
  | "completed"
  | "warning"
  | "heavy"
  | "meeting";

export interface CoreVisualProfile {
  label: string;
  isListening: boolean;
  isSpeaking: boolean;
  isThinking: boolean;
  isExecuting: boolean;
  isCompleted: boolean;
  isWarning: boolean;
  isHeavy: boolean;
  energy: number;
  dynamicScale: number;
}

export function resolveCoreVisualProfile(params: {
  state: CoreState;
  audioLevel: number;
  activityLabel?: string | null;
}): CoreVisualProfile {
  const { state, audioLevel, activityLabel } = params;
  const clampedAudio = Math.max(0, Math.min(1, audioLevel || 0));
  const isListening = state === "listening" || state === "meeting";
  const isSpeaking = state === "speaking";
  const isThinking = state === "thinking";
  const isExecuting = state === "executing";
  const isCompleted = state === "completed";
  const isWarning = state === "warning";
  const isHeavy = state === "heavy";

  const energy = isHeavy
    ? 0.55
    : isSpeaking
      ? clampedAudio
      : isListening
        ? clampedAudio
        : isExecuting
          ? 0.42
          : isThinking
            ? 0.34
            : isWarning
              ? 0.28
              : isCompleted
                ? 0.24
                : state === "wake_standby"
                  ? 0.14
                  : 0.08;

  const dynamicScale = isSpeaking
    ? 1 + clampedAudio * 0.18
    : isListening
      ? 1.02 + clampedAudio * 0.12
      : isHeavy
        ? 1.06
        : isThinking || isExecuting
          ? 1.03
          : 1;

  const label = isHeavy
    ? activityLabel || "HEAVY OPERATION // CRITICAL"
    : state === "listening"
      ? clampedAudio > 0.02
        ? "LISTENING // AUDIO LOCK"
        : "LISTENING // MIC ARMED"
      : state === "speaking"
        ? clampedAudio > 0.02
          ? "SPEAKING // LIVE WAVEFORM"
          : "SPEAKING // BUFFERING"
        : state === "thinking"
          ? "THINKING // NEURAL COMPUTE"
          : state === "executing"
            ? activityLabel || "EXECUTING // TOOL PIPELINE"
            : state === "completed"
              ? activityLabel || "COMPLETED // VERIFIED"
              : state === "warning"
                ? activityLabel || "WARNING // ATTENTION REQUIRED"
                : state === "meeting"
                  ? "TACTICAL CAPTURE // LIVE"
                  : state === "wake_standby"
                    ? 'STANDBY // "HEY ULTRON"'
                    : "STANDBY // CORE ARMED";

  return {
    label,
    isListening,
    isSpeaking,
    isThinking,
    isExecuting,
    isCompleted,
    isWarning,
    isHeavy,
    energy,
    dynamicScale,
  };
}

const TICK_COUNT = 72;
const CORONA_COUNT = 36;

function polarPoint(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: Number((cx + r * Math.cos(rad)).toFixed(2)),
    y: Number((cy + r * Math.sin(rad)).toFixed(2)),
  };
}

function describeOctagon(cx: number, cy: number, r: number, rotationDeg = 0) {
  return Array.from({ length: 8 }, (_, i) => {
    const p = polarPoint(cx, cy, r, i * 45 + rotationDeg);
    return `${p.x},${p.y}`;
  }).join(" ");
}

function buildWavePath(bars: number[], width: number, height: number): string {
  const count = bars.length;
  if (count === 0) return `M 0 ${height / 2} L ${width} ${height / 2}`;
  const mid = height / 2;
  const step = width / Math.max(1, count - 1);
  const points: string[] = [];
  for (let i = 0; i < count; i++) {
    const x = Number((i * step).toFixed(1));
    const amp = Math.max(0, Math.min(1, bars[i] || 0));
    const dir = i % 2 === 0 ? -1 : 1;
    const y = Number((mid + dir * amp * (mid - 4)).toFixed(1));
    points.push(`${i === 0 ? "M" : "L"} ${x} ${y}`);
  }
  return points.join(" ");
}

export function UltronCore(props: {
  state: CoreState;
  audioLevel: number;
  waveformBars?: number[];
  activityLabel?: string | null;
  interimTranscript: string;
  speechSupported: boolean;
  compact?: boolean;
  onMicToggle: () => void;
  onStopSpeaking: () => void;
}) {
  const {
    state,
    audioLevel,
    waveformBars,
    activityLabel,
    interimTranscript,
    speechSupported,
    compact = false,
    onMicToggle,
    onStopSpeaking,
  } = props;

  const { preference } = useHudTheme();
  const profile = resolveCoreVisualProfile({ state, audioLevel, activityLabel });
  const colors = resolveEffectiveHudColors(preference, {
    heavyOperation: profile.isHeavy,
  });

  const primaryHex = profile.isWarning ? "#f59e0b" : colors.activeHex;
  const primaryRgb = profile.isWarning ? "245, 158, 11" : colors.activeRgb;
  const secondaryHex = profile.isCompleted
    ? "#34d399"
    : profile.isWarning
      ? "#fb7185"
      : colors.secondaryHex;
  const secondaryRgb = profile.isCompleted
    ? "52, 211, 153"
    : profile.isWarning
      ? "251, 113, 133"
      : colors.secondaryRgb;

  const glowScale = colors.preset.glowMultiplier;
  const coreGlowPx = Math.round(
    (profile.isHeavy
      ? 68
      : profile.isSpeaking
        ? 36 + profile.energy * 56
        : profile.isListening
          ? 42 + profile.energy * 36
          : profile.isThinking || profile.isExecuting
            ? 46
            : 26) * glowScale
  );

  const outerSpinClass =
    profile.isThinking || profile.isExecuting || profile.isHeavy
      ? "animate-ultron-spin-fast"
      : "animate-ultron-spin";
  const reverseSpinClass =
    profile.isThinking ||
    profile.isExecuting ||
    profile.isHeavy ||
    profile.isListening ||
    profile.isSpeaking
      ? "animate-ultron-spin-reverse-fast"
      : "animate-ultron-spin-reverse";

  const activeBars =
    waveformBars && waveformBars.length > 0
      ? waveformBars
      : Array.from({ length: 24 }, (_, idx) =>
          profile.energy > 0.02
            ? Number(
                (
                  profile.energy *
                  (0.45 + 0.55 * Math.abs(Math.sin(idx * 0.7 + profile.energy * 8)))
                ).toFixed(3)
              )
            : 0
        );
  const showWaveform =
    (profile.isSpeaking || profile.isListening) &&
    activeBars.some((b) => b > 0.015);

  return (
    <div
      data-core-state={state}
      data-heavy-op={profile.isHeavy ? "true" : "false"}
      className={`relative flex flex-col items-center justify-center select-none overflow-hidden ${
        compact ? "py-2" : "py-4 sm:py-6"
      }`}
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 h-px opacity-30"
        style={{
          background: `linear-gradient(90deg, transparent 0%, rgba(${secondaryRgb},0.45) 28%, rgba(${primaryRgb},0.85) 50%, rgba(${secondaryRgb},0.45) 72%, transparent 100%)`,
        }}
      />

      <div
        className="pointer-events-none absolute left-3 top-3 h-4 w-4 border-l-2 border-t-2"
        style={{ borderColor: `rgba(${secondaryRgb}, 0.55)` }}
      />
      <div
        className="pointer-events-none absolute right-3 top-3 h-4 w-4 border-r-2 border-t-2"
        style={{ borderColor: `rgba(${secondaryRgb}, 0.55)` }}
      />
      <div
        className="pointer-events-none absolute left-3 bottom-3 h-4 w-4 border-l-2 border-b-2"
        style={{ borderColor: `rgba(${primaryRgb}, 0.55)` }}
      />
      <div
        className="pointer-events-none absolute right-3 bottom-3 h-4 w-4 border-r-2 border-b-2"
        style={{ borderColor: `rgba(${primaryRgb}, 0.55)` }}
      />

      <div
        className={`relative flex items-center justify-center transition-all duration-300 ${
          compact
            ? "h-44 w-44 sm:h-48 sm:w-48"
            : "h-64 w-64 sm:h-76 sm:w-76"
        }`}
      >
        <div
          className="pointer-events-none absolute inset-2 rounded-full transition-opacity duration-200 blur-2xl"
          style={{
            background: `radial-gradient(circle, rgba(${primaryRgb},${
              (0.18 + profile.energy * 0.42) * glowScale
            }) 0%, rgba(${secondaryRgb},${
              (0.08 + profile.energy * 0.16) * glowScale
            }) 48%, transparent 72%)`,
          }}
        />

        {/* Layer 1: Outer Precision Azimuth Telemetry Ring */}
        <svg
          viewBox="0 0 320 320"
          className={`pointer-events-none absolute inset-0 h-full w-full ${outerSpinClass}`}
        >
          <circle
            cx="160"
            cy="160"
            r="152"
            fill="none"
            stroke={`rgba(${secondaryRgb}, 0.25)`}
            strokeWidth="1"
          />
          {Array.from({ length: TICK_COUNT }, (_, i) => {
            const angle = i * (360 / TICK_COUNT);
            const isMajor = i % 6 === 0;
            const isMid = i % 3 === 0;
            const r1 = isMajor ? 140 : isMid ? 144 : 147;
            const r2 = 152;
            const p1 = polarPoint(160, 160, r1, angle);
            const p2 = polarPoint(160, 160, r2, angle);
            return (
              <line
                key={i}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={
                  isMajor
                    ? secondaryHex
                    : isMid
                      ? `rgba(${primaryRgb}, 0.7)`
                      : "rgba(255,255,255,0.22)"
                }
                strokeWidth={isMajor ? "2" : "1"}
              />
            );
          })}
          {[0, 90, 180, 270].map((deg) => {
            const tip = polarPoint(160, 160, 158, deg);
            const left = polarPoint(160, 160, 151, deg - 2.5);
            const right = polarPoint(160, 160, 151, deg + 2.5);
            return (
              <polygon
                key={deg}
                points={`${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`}
                fill={primaryHex}
              />
            );
          })}
        </svg>

        {/* Layer 2: Segmented High-Torque Armor Arc Blades */}
        <svg
          viewBox="0 0 320 320"
          className={`pointer-events-none absolute inset-0 h-full w-full ${reverseSpinClass}`}
          style={{
            filter: `drop-shadow(0 0 ${
              profile.isHeavy || profile.isThinking || profile.isListening ? 10 : 5
            }px rgba(${primaryRgb}, 0.55))`,
          }}
        >
          <circle
            cx="160"
            cy="160"
            r="130"
            fill="none"
            stroke={primaryHex}
            strokeWidth={colors.isCrimsonHeavyBoost ? "4.5" : "3.5"}
            strokeDasharray="110 42 48 42 110 42"
            strokeLinecap="butt"
            strokeOpacity="0.92"
          />
          <circle
            cx="160"
            cy="160"
            r="122"
            fill="none"
            stroke={secondaryHex}
            strokeWidth="1.5"
            strokeDasharray="64 56 20 56"
            strokeLinecap="butt"
            strokeOpacity="0.75"
          />
          {[30, 150, 270].map((deg) => {
            const node = polarPoint(160, 160, 130, deg);
            return (
              <rect
                key={deg}
                x={node.x - 3}
                y={node.y - 3}
                width="6"
                height="6"
                fill={secondaryHex}
                transform={`rotate(45 ${node.x} ${node.y})`}
              />
            );
          })}
        </svg>

        {/* Layer 3: Sharp Octagonal Containment Lattice */}
        <svg
          viewBox="0 0 320 320"
          className={`pointer-events-none absolute inset-0 h-full w-full ${outerSpinClass}`}
          style={{
            animationDuration:
              profile.isThinking || profile.isExecuting || profile.isHeavy
                ? "6s"
                : "24s",
          }}
        >
          <polygon
            points={describeOctagon(160, 160, 112, 0)}
            fill="none"
            stroke={`rgba(${primaryRgb}, 0.42)`}
            strokeWidth="1.25"
          />
          <polygon
            points={describeOctagon(160, 160, 106, 22.5)}
            fill="none"
            stroke={`rgba(${secondaryRgb}, 0.35)`}
            strokeWidth="1"
            strokeDasharray="14 8"
          />
        </svg>

        {/* Layer 4: Audio-Reactive Radial Corona Spikes */}
        <svg
          viewBox="0 0 320 320"
          className={`pointer-events-none absolute inset-0 h-full w-full ${reverseSpinClass}`}
        >
          {Array.from({ length: CORONA_COUNT }, (_, i) => {
            const angle = i * (360 / CORONA_COUNT);
            const harmonic = 0.55 + 0.45 * Math.sin(i * 1.3 + profile.energy * 10);
            const spikeLen =
              4 + profile.energy * 24 * harmonic + (i % 3 === 0 ? 5 : 0);
            const rInner = 78;
            const rOuter = rInner + spikeLen;
            const p1 = polarPoint(160, 160, rInner, angle);
            const p2 = polarPoint(160, 160, rOuter, angle);
            return (
              <line
                key={i}
                x1={p1.x}
                y1={p1.y}
                x2={p2.x}
                y2={p2.y}
                stroke={i % 4 === 0 ? secondaryHex : primaryHex}
                strokeWidth={i % 4 === 0 ? "2.2" : "1.5"}
                strokeOpacity={0.5 + profile.energy * 0.5}
              />
            );
          })}
        </svg>

        {/* Layer 5: Kinetic Shockwave Ripples (only on active states) */}
        {(profile.isListening ||
          (profile.isSpeaking && profile.energy > 0.02) ||
          profile.isHeavy ||
          profile.isExecuting) && (
          <>
            <span
              className="pointer-events-none absolute inset-10 rounded-full border-2 animate-ultron-ripple"
              style={{ borderColor: `rgba(${primaryRgb}, 0.72)` }}
            />
            <span
              className="pointer-events-none absolute inset-10 rounded-full border animate-ultron-ripple"
              style={{
                borderColor: `rgba(${secondaryRgb}, 0.6)`,
                animationDelay: "0.65s",
              }}
            />
          </>
        )}

        {/* Layer 6: Central Singularity Reactor & U.L.T.R.O.N Core */}
        <div
          className={`relative flex items-center justify-center rounded-full border transition-transform duration-75 ${
            compact
              ? "h-24 w-24 sm:h-28 sm:w-28"
              : "h-32 w-32 sm:h-36 sm:w-36"
          } ${profile.isListening ? "animate-ultron-pulse" : ""}`}
          style={{
            transform: `scale(${profile.dynamicScale})`,
            borderColor: colors.isCrimsonHeavyBoost
              ? "#ffffff"
              : `rgba(${primaryRgb}, 0.8)`,
            background: `radial-gradient(circle at 50% 50%, rgba(${primaryRgb}, 0.28) 0%, rgba(${primaryRgb}, 0.52) 45%, rgba(${primaryRgb}, 0.16) 80%, #05070c 100%)`,
            boxShadow: `0 0 ${coreGlowPx}px rgba(${primaryRgb}, 0.85), inset 0 0 22px rgba(${secondaryRgb}, 0.3)`,
          }}
        >
          <svg
            viewBox="0 0 120 120"
            className={`pointer-events-none absolute inset-0 h-full w-full ${outerSpinClass}`}
          >
            <polygon
              points="60,10 110,60 60,110 10,60"
              fill="none"
              stroke={`rgba(${secondaryRgb}, 0.82)`}
              strokeWidth="1.4"
            />
            <polygon
              points="60,18 102,60 60,102 18,60"
              fill="none"
              stroke="rgba(255, 255, 255, 0.55)"
              strokeWidth="1"
              transform="rotate(45 60 60)"
            />
          </svg>

          <div
            className={`relative flex items-center justify-center rounded-full border bg-[#06080f]/92 backdrop-blur-sm ${
              compact ? "h-16 w-16" : "h-20 w-20 sm:h-24 sm:w-24"
            }`}
            style={{
              borderColor: `rgba(${secondaryRgb}, 0.65)`,
              boxShadow: `inset 0 0 16px rgba(${primaryRgb}, 0.6), 0 0 18px rgba(${secondaryRgb}, 0.25)`,
            }}
          >
            <span
              className={`font-mono font-bold text-white tracking-[0.16em] ${
                compact ? "text-[8px]" : "text-[9px] sm:text-[11px]"
              }`}
              style={{
                textShadow: `0 0 10px rgba(${secondaryRgb}, 0.85)`,
              }}
            >
              U.L.T.R.O.N
            </span>
          </div>
        </div>
      </div>

      {/* Real-Audio Reactive Waveform (flat/hidden when silent) */}
      <div className="mt-1 flex h-8 w-52 items-center justify-center sm:w-64">
        {showWaveform ? (
          <svg
            viewBox="0 0 240 32"
            aria-label="Live audio waveform"
            className="h-8 w-full"
          >
            <path
              d={buildWavePath(activeBars, 240, 32)}
              fill="none"
              stroke={primaryHex}
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          <div
            className="h-px w-36 opacity-35"
            style={{
              background: `linear-gradient(90deg, transparent, ${secondaryHex}, transparent)`,
            }}
          />
        )}
      </div>

      {/* Tactical HUD Readout & Voice Controls */}
      <div className="mt-1 flex flex-col items-center gap-2 text-center">
        <div
          className="inline-flex items-center gap-2.5 border bg-[#070a12]/95 px-4 py-1 text-[11px] font-mono tracking-[0.2em]"
          style={{
            borderColor: `rgba(${primaryRgb}, 0.45)`,
            color: secondaryHex,
            boxShadow: `0 0 18px rgba(${primaryRgb}, 0.18)`,
            clipPath:
              "polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%)",
          }}
        >
          <span
            className={`h-2 w-2 rotate-45 ${
              profile.isListening || profile.isHeavy
                ? "animate-ping"
                : profile.isSpeaking || profile.isThinking || profile.isExecuting
                  ? "animate-pulse"
                  : ""
            }`}
            style={{ backgroundColor: primaryHex }}
          />
          <span>{profile.label}</span>
        </div>

        {interimTranscript && (
          <p className="max-w-md px-4 text-xs font-mono text-zinc-200/95 italic">
            &ldquo;{interimTranscript}&rdquo;
          </p>
        )}

        <div className="mt-2 flex items-center gap-3">
          <button
            type="button"
            onClick={onMicToggle}
            disabled={!speechSupported || profile.isThinking}
            aria-label={profile.isListening ? "Stop microphone" : "Talk to Ultron"}
            className="group relative flex h-16 w-16 items-center justify-center rounded-full border-2 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed sm:h-20 sm:w-20"
            style={{
              borderColor: profile.isListening ? "#ffffff" : `rgba(${primaryRgb}, 0.85)`,
              backgroundColor: profile.isListening ? primaryHex : "rgba(6, 10, 18, 0.9)",
              color: profile.isListening ? "#ffffff" : primaryHex,
              boxShadow: `0 0 ${profile.isListening ? 32 : 20}px rgba(${primaryRgb}, ${
                profile.isListening ? 0.85 : 0.35
              })`,
            }}
          >
            <span
              className={`pointer-events-none absolute -inset-1.5 rounded-full border border-dashed ${
                profile.isListening ? "animate-ultron-spin-fast" : "animate-ultron-spin"
              }`}
              style={{
                borderColor: profile.isListening
                  ? secondaryHex
                  : `rgba(${secondaryRgb}, 0.4)`,
              }}
            />
            {profile.isListening ? (
              <MicOff className="h-7 w-7 sm:h-8 sm:w-8" />
            ) : (
              <Mic className="h-7 w-7 sm:h-8 sm:w-8" />
            )}
          </button>

          {profile.isSpeaking && (
            <button
              type="button"
              onClick={onStopSpeaking}
              className="flex items-center gap-1.5 border px-4 py-2 text-xs font-mono tracking-wider hover:opacity-90 cursor-pointer"
              style={{
                borderColor: `rgba(${secondaryRgb}, 0.6)`,
                backgroundColor: `rgba(${secondaryRgb}, 0.14)`,
                color: secondaryHex,
                clipPath:
                  "polygon(8px 0, 100% 0, calc(100% - 8px) 100%, 0 100%)",
              }}
            >
              <Square className="h-3.5 w-3.5 fill-current" />
              <span>STOP VOICE</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

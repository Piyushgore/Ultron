"use client";

import { Mic, MicOff, Square } from "lucide-react";

export type CoreState =
  | "idle"
  | "wake_standby"
  | "listening"
  | "thinking"
  | "speaking"
  | "meeting";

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

export function UltronCore(props: {
  state: CoreState;
  audioLevel: number;
  interimTranscript: string;
  speechSupported: boolean;
  compact?: boolean;
  onMicToggle: () => void;
  onStopSpeaking: () => void;
}) {
  const {
    state,
    audioLevel,
    interimTranscript,
    speechSupported,
    compact = false,
    onMicToggle,
    onStopSpeaking,
  } = props;

  const isListening = state === "listening" || state === "meeting";
  const isOverdrive = state === "thinking";
  const isSpeaking = state === "speaking";
  const energy = isSpeaking
    ? Math.max(0.18, audioLevel)
    : isListening
      ? Math.max(0.22, audioLevel)
      : isOverdrive
        ? 0.35
        : state === "wake_standby"
          ? 0.14
          : 0.08;

  const dynamicScale = isSpeaking
    ? 1 + audioLevel * 0.22
    : isListening
      ? 1.05 + audioLevel * 0.12
      : isOverdrive
        ? 1.04
        : 1;

  const coreGlowPx = isSpeaking
    ? Math.round(48 + audioLevel * 72)
    : isListening
      ? 62
      : isOverdrive
        ? 54
        : 34;

  const statusText =
    state === "listening"
      ? "VOICE LOCK // BOSS"
      : state === "speaking"
        ? "VOCAL STREAM // ACTIVE"
        : state === "thinking"
          ? "NEURAL OVERDRIVE // COMPUTING"
          : state === "meeting"
            ? "TACTICAL CAPTURE // LIVE"
            : state === "wake_standby"
              ? 'PERIMETER ARMED // "HEY ULTRON"'
              : "ULTRON CORE // ARMED";

  const outerSpinClass = isOverdrive
    ? "animate-ultron-spin-fast"
    : "animate-ultron-spin";
  const reverseSpinClass =
    isOverdrive || isListening || isSpeaking
      ? "animate-ultron-spin-reverse-fast"
      : "animate-ultron-spin-reverse";

  return (
    <div
      className={`relative flex flex-col items-center justify-center select-none overflow-hidden ${
        compact ? "py-2" : "py-4 sm:py-6"
      }`}
    >
      <div
        className="pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 h-px opacity-30"
        style={{
          background:
            "linear-gradient(90deg, transparent 0%, rgba(0,229,255,0.45) 28%, rgba(255,48,70,0.85) 50%, rgba(0,229,255,0.45) 72%, transparent 100%)",
        }}
      />

      <div className="pointer-events-none absolute left-3 top-3 h-4 w-4 border-l-2 border-t-2 border-[#00e5ff]/45" />
      <div className="pointer-events-none absolute right-3 top-3 h-4 w-4 border-r-2 border-t-2 border-[#00e5ff]/45" />
      <div className="pointer-events-none absolute left-3 bottom-3 h-4 w-4 border-l-2 border-b-2 border-[#ff3046]/45" />
      <div className="pointer-events-none absolute right-3 bottom-3 h-4 w-4 border-r-2 border-b-2 border-[#ff3046]/45" />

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
            background: `radial-gradient(circle, rgba(255,34,62,${
              0.22 + energy * 0.42
            }) 0%, rgba(0,229,255,${0.08 + energy * 0.16}) 48%, transparent 72%)`,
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
            stroke="rgba(0, 229, 255, 0.22)"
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
                    ? "#00e5ff"
                    : isMid
                      ? "rgba(255,48,70,0.7)"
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
                fill="#ff3046"
              />
            );
          })}
        </svg>

        {/* Layer 2: Segmented High-Torque Armor Arc Blades */}
        <svg
          viewBox="0 0 320 320"
          className={`pointer-events-none absolute inset-0 h-full w-full ${reverseSpinClass}`}
          style={{
            filter: `drop-shadow(0 0 ${isOverdrive || isListening ? 10 : 6}px rgba(255, 48, 70, 0.6))`,
          }}
        >
          <circle
            cx="160"
            cy="160"
            r="130"
            fill="none"
            stroke="#ff3046"
            strokeWidth="3.5"
            strokeDasharray="110 42 48 42 110 42"
            strokeLinecap="butt"
            strokeOpacity="0.92"
          />
          <circle
            cx="160"
            cy="160"
            r="122"
            fill="none"
            stroke="#00e5ff"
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
                fill="#00e5ff"
                transform={`rotate(45 ${node.x} ${node.y})`}
              />
            );
          })}
        </svg>

        {/* Layer 3: Sharp Octagonal Containment Lattice */}
        <svg
          viewBox="0 0 320 320"
          className={`pointer-events-none absolute inset-0 h-full w-full ${outerSpinClass}`}
          style={{ animationDuration: isOverdrive ? "7s" : "24s" }}
        >
          <polygon
            points={describeOctagon(160, 160, 112, 0)}
            fill="none"
            stroke="rgba(255, 48, 70, 0.42)"
            strokeWidth="1.25"
          />
          <polygon
            points={describeOctagon(160, 160, 106, 22.5)}
            fill="none"
            stroke="rgba(0, 229, 255, 0.35)"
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
            const harmonic = 0.55 + 0.45 * Math.sin(i * 1.3 + energy * 10);
            const spikeLen =
              4 + energy * 24 * harmonic + (i % 3 === 0 ? 5 : 0);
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
                stroke={i % 4 === 0 ? "#00e5ff" : "#ff3046"}
                strokeWidth={i % 4 === 0 ? "2.2" : "1.5"}
                strokeOpacity={0.55 + energy * 0.45}
              />
            );
          })}
        </svg>

        {/* Layer 5: Kinetic Shockwave Ripples */}
        {(isListening || isSpeaking || isOverdrive) && (
          <>
            <span className="pointer-events-none absolute inset-10 rounded-full border-2 border-[#ff3046]/70 animate-ultron-ripple" />
            <span
              className="pointer-events-none absolute inset-10 rounded-full border border-[#00e5ff]/60 animate-ultron-ripple"
              style={{ animationDelay: "0.65s" }}
            />
          </>
        )}

        {/* Layer 6: Central Singularity Reactor & U.L.T.R.O.N Core */}
        <div
          className={`relative flex items-center justify-center rounded-full border border-[#ff4d63]/75 transition-transform duration-75 ${
            compact
              ? "h-24 w-24 sm:h-28 sm:w-28"
              : "h-32 w-32 sm:h-36 sm:w-36"
          } ${isListening ? "animate-ultron-pulse" : ""}`}
          style={{
            transform: `scale(${dynamicScale})`,
            background:
              "radial-gradient(circle at 50% 50%, #3b0812 0%, #9b0b22 45%, #2b0209 80%, #090307 100%)",
            boxShadow: `0 0 ${coreGlowPx}px rgba(255, 36, 62, 0.9), inset 0 0 24px rgba(0, 229, 255, 0.3), 0 0 95px rgba(0, 229, 255, ${
              isSpeaking ? 0.28 + audioLevel * 0.5 : 0.2
            })`,
          }}
        >
          {/* Rotating Outer Geometric Core Iris */}
          <svg
            viewBox="0 0 120 120"
            className={`pointer-events-none absolute inset-0 h-full w-full ${outerSpinClass}`}
          >
            <polygon
              points="60,10 110,60 60,110 10,60"
              fill="none"
              stroke="rgba(0, 229, 255, 0.8)"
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

          {/* Clean Central U.L.T.R.O.N Badge */}
          <div
            className={`relative flex items-center justify-center rounded-full border border-[#00e5ff]/65 bg-[#09030a]/90 shadow-[inset_0_0_16px_rgba(255,48,70,0.7),0_0_18px_rgba(0,229,255,0.28)] backdrop-blur-sm ${
              compact ? "h-16 w-16" : "h-20 w-20 sm:h-24 sm:w-24"
            }`}
          >
            <span
              className={`font-mono font-bold text-white tracking-[0.16em] drop-shadow-[0_0_10px_rgba(0,229,255,0.85)] ${
                compact ? "text-[8px]" : "text-[9px] sm:text-[11px]"
              }`}
            >
              U.L.T.R.O.N
            </span>
          </div>
        </div>
      </div>

      {/* Tactical HUD Readout & Voice Controls */}
      <div className="mt-2 flex flex-col items-center gap-2 text-center">
        <div
          className="inline-flex items-center gap-2.5 border border-[#ff3046]/45 bg-[#080912]/95 px-4 py-1 text-[11px] font-mono tracking-[0.22em] text-[#00e5ff] shadow-[0_0_22px_rgba(255,48,70,0.2)]"
          style={{
            clipPath:
              "polygon(10px 0, 100% 0, calc(100% - 10px) 100%, 0 100%)",
          }}
        >
          <span
            className={`h-2 w-2 rotate-45 ${
              isListening
                ? "bg-[#ff3046] animate-ping"
                : isSpeaking
                  ? "bg-[#00e5ff] animate-pulse"
                  : isOverdrive
                    ? "bg-amber-400 animate-pulse"
                    : "bg-[#ff3046]"
            }`}
          />
          <span>{statusText}</span>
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
            disabled={!speechSupported || state === "thinking"}
            aria-label={isListening ? "Stop microphone" : "Talk to Ultron"}
            className={`group relative flex h-16 w-16 items-center justify-center rounded-full border-2 transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed sm:h-20 sm:w-20 ${
              isListening
                ? "border-white bg-[#ff3046] text-white shadow-[0_0_38px_rgba(255,48,70,0.95)] scale-105"
                : "border-[#ff3046]/80 bg-[#0d0308] text-[#ff3046] hover:border-[#00e5ff] hover:bg-[#ff3046]/20 hover:text-white shadow-[0_0_28px_rgba(255,48,70,0.38)]"
            }`}
          >
            <span
              className={`pointer-events-none absolute -inset-1.5 rounded-full border border-dashed ${
                isListening
                  ? "border-[#00e5ff] animate-ultron-spin-fast"
                  : "border-[#00e5ff]/35 group-hover:border-[#00e5ff]/80 animate-ultron-spin"
              }`}
            />
            {isListening ? (
              <MicOff className="h-7 w-7 sm:h-8 sm:w-8" />
            ) : (
              <Mic className="h-7 w-7 sm:h-8 sm:w-8" />
            )}
          </button>

          {state === "speaking" && (
            <button
              type="button"
              onClick={onStopSpeaking}
              className="flex items-center gap-1.5 border border-[#00e5ff]/60 bg-[#00e5ff]/15 px-4 py-2 text-xs font-mono tracking-wider text-[#00e5ff] hover:bg-[#00e5ff]/25 cursor-pointer"
              style={{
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

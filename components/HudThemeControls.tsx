"use client";

import { BrainCircuit, Palette, Sliders } from "lucide-react";
import { HUD_PRESETS, HUD_THEMES, useHudTheme } from "@/components/HudThemeProvider";
import type { HudPresetId, HudThemeId } from "@/lib/client/theme/hud-theme";
import type { AiProviderMode } from "@/lib/server/ai/router";

const THEME_LIST: HudThemeId[] = [
  "arc_cyan",
  "deep_blue",
  "amber",
  "mono",
  "crimson_red",
];

const PRESET_LIST: HudPresetId[] = ["arc_reactor", "night_ops", "workshop"];

const PROVIDER_MODES: Array<{ id: AiProviderMode; label: string }> = [
  { id: "groq_primary", label: "Groq Primary" },
  { id: "gemini_primary", label: "Gemini Primary" },
  { id: "groq_only", label: "Groq Only" },
  { id: "gemini_only", label: "Gemini Only" },
];

export function HudThemeControls(props: {
  providerMode: AiProviderMode;
  onChangeProviderMode: (mode: AiProviderMode) => void;
}) {
  const { preference, heavyOperation, setThemeId, setPresetId } = useHudTheme();

  return (
    <div className="mt-3 rounded-2xl border border-white/10 bg-black/50 p-2.5 text-[11px] font-mono">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-zinc-400">
          <Palette className="h-3.5 w-3.5 text-[var(--hud-accent)]" />
          <span className="uppercase tracking-wider">HUD Signal</span>
          {heavyOperation && (
            <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] text-rose-300 border border-rose-500/40">
              HEAVY OP
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {THEME_LIST.map((id) => {
            const theme = HUD_THEMES[id];
            const active = preference.themeId === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setThemeId(id)}
                title={theme.label}
                aria-label={`Theme ${theme.label}`}
                aria-pressed={active}
                className={`flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] transition cursor-pointer ${
                  active
                    ? "border-white/60 bg-white/10 text-white"
                    : "border-white/10 bg-black/40 text-zinc-400 hover:border-white/30 hover:text-zinc-200"
                }`}
              >
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: theme.primaryHex }}
                />
                <span>{theme.shortLabel}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-2">
        <div className="flex items-center gap-1.5 text-zinc-400">
          <Sliders className="h-3 w-3 text-[var(--hud-secondary)]" />
          <select
            value={preference.presetId}
            onChange={(e) => setPresetId(e.target.value as HudPresetId)}
            aria-label="HUD Visual Preset"
            className="rounded border border-white/10 bg-[#070a12] px-1.5 py-0.5 text-[10px] text-zinc-200 focus:outline-none cursor-pointer"
          >
            {PRESET_LIST.map((pid) => (
              <option key={pid} value={pid}>
                {HUD_PRESETS[pid].label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-1.5 text-zinc-400">
          <BrainCircuit className="h-3 w-3 text-[var(--hud-accent)]" />
          <select
            value={props.providerMode}
            onChange={(e) =>
              props.onChangeProviderMode(e.target.value as AiProviderMode)
            }
            aria-label="AI Brain Provider Mode"
            className="rounded border border-white/10 bg-[#070a12] px-1.5 py-0.5 text-[10px] text-zinc-200 focus:outline-none cursor-pointer"
          >
            {PROVIDER_MODES.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </div>
      </div>
    </div>
  );
}

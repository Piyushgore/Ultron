export type HudThemeId =
  | "arc_cyan"
  | "deep_blue"
  | "amber"
  | "mono"
  | "crimson_red";

export type HudPresetId = "arc_reactor" | "night_ops" | "workshop";

export interface HudThemePalette {
  id: HudThemeId;
  label: string;
  shortLabel: string;
  primaryHex: string;
  primaryRgb: string;
  secondaryHex: string;
  secondaryRgb: string;
  bgHex: string;
  panelBg: string;
  borderRgba: string;
  heavyOverrideHex: string;
  heavyOverrideRgb: string;
}

export interface HudPresetConfig {
  id: HudPresetId;
  label: string;
  description: string;
  panelOpacity: number;
  glowMultiplier: number;
  gridOpacity: number;
}

export interface HudThemePreference {
  themeId: HudThemeId;
  presetId: HudPresetId;
}

export const DEFAULT_HUD_PREFERENCE: HudThemePreference = {
  themeId: "arc_cyan",
  presetId: "arc_reactor",
};

export const HUD_THEME_STORAGE_KEY = "ultron_hud_theme_v1";

export const HUD_THEMES: Record<HudThemeId, HudThemePalette> = {
  arc_cyan: {
    id: "arc_cyan",
    label: "Arc Cyan",
    shortLabel: "CYAN",
    primaryHex: "#00e5ff",
    primaryRgb: "0, 229, 255",
    secondaryHex: "#38bdf8",
    secondaryRgb: "56, 189, 248",
    bgHex: "#03060c",
    panelBg: "rgba(5, 10, 18, 0.86)",
    borderRgba: "rgba(0, 229, 255, 0.28)",
    heavyOverrideHex: "#ff2640",
    heavyOverrideRgb: "255, 38, 64",
  },
  deep_blue: {
    id: "deep_blue",
    label: "Deep Blue",
    shortLabel: "BLUE",
    primaryHex: "#3b82f6",
    primaryRgb: "59, 130, 246",
    secondaryHex: "#60a5fa",
    secondaryRgb: "96, 165, 250",
    bgHex: "#03050b",
    panelBg: "rgba(6, 10, 22, 0.86)",
    borderRgba: "rgba(59, 130, 246, 0.30)",
    heavyOverrideHex: "#ff2640",
    heavyOverrideRgb: "255, 38, 64",
  },
  amber: {
    id: "amber",
    label: "Amber",
    shortLabel: "AMBER",
    primaryHex: "#f59e0b",
    primaryRgb: "245, 158, 11",
    secondaryHex: "#fbbf24",
    secondaryRgb: "251, 191, 36",
    bgHex: "#070503",
    panelBg: "rgba(14, 10, 5, 0.86)",
    borderRgba: "rgba(245, 158, 11, 0.28)",
    heavyOverrideHex: "#ff2640",
    heavyOverrideRgb: "255, 38, 64",
  },
  mono: {
    id: "mono",
    label: "Mono",
    shortLabel: "MONO",
    primaryHex: "#e4e4e7",
    primaryRgb: "228, 228, 231",
    secondaryHex: "#a1a1aa",
    secondaryRgb: "161, 161, 170",
    bgHex: "#040406",
    panelBg: "rgba(10, 10, 14, 0.88)",
    borderRgba: "rgba(228, 228, 231, 0.22)",
    heavyOverrideHex: "#ff2640",
    heavyOverrideRgb: "255, 38, 64",
  },
  crimson_red: {
    id: "crimson_red",
    label: "Crimson Red",
    shortLabel: "CRIMSON",
    primaryHex: "#ff3046",
    primaryRgb: "255, 48, 70",
    secondaryHex: "#00e5ff",
    secondaryRgb: "0, 229, 255",
    bgHex: "#030306",
    panelBg: "rgba(8, 5, 9, 0.86)",
    borderRgba: "rgba(255, 48, 70, 0.28)",
    heavyOverrideHex: "#ff0f2b",
    heavyOverrideRgb: "255, 15, 43",
  },
};

export const HUD_PRESETS: Record<HudPresetId, HudPresetConfig> = {
  arc_reactor: {
    id: "arc_reactor",
    label: "Arc Reactor",
    description: "Balanced radial glow & chamfered telemetry",
    panelOpacity: 0.86,
    glowMultiplier: 1.0,
    gridOpacity: 0.032,
  },
  night_ops: {
    id: "night_ops",
    label: "Night Ops",
    description: "Low-glare stealth console & restrained glow",
    panelOpacity: 0.94,
    glowMultiplier: 0.55,
    gridOpacity: 0.016,
  },
  workshop: {
    id: "workshop",
    label: "Workshop",
    description: "High-contrast technical grid & sharp brackets",
    panelOpacity: 0.80,
    glowMultiplier: 1.25,
    gridOpacity: 0.052,
  },
};

export function isValidHudThemeId(value: unknown): value is HudThemeId {
  return (
    value === "arc_cyan" ||
    value === "deep_blue" ||
    value === "amber" ||
    value === "mono" ||
    value === "crimson_red"
  );
}

export function isValidHudPresetId(value: unknown): value is HudPresetId {
  return (
    value === "arc_reactor" ||
    value === "night_ops" ||
    value === "workshop"
  );
}

export function sanitizeHudPreference(raw: unknown): HudThemePreference {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_HUD_PREFERENCE };
  }
  const obj = raw as Record<string, unknown>;
  return {
    themeId: isValidHudThemeId(obj.themeId)
      ? obj.themeId
      : DEFAULT_HUD_PREFERENCE.themeId,
    presetId: isValidHudPresetId(obj.presetId)
      ? obj.presetId
      : DEFAULT_HUD_PREFERENCE.presetId,
  };
}

export function loadHudThemePreference(
  storage?: Pick<Storage, "getItem"> | null
): HudThemePreference {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return { ...DEFAULT_HUD_PREFERENCE };
    const raw = target.getItem(HUD_THEME_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_HUD_PREFERENCE };
    return sanitizeHudPreference(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_HUD_PREFERENCE };
  }
}

export function saveHudThemePreference(
  pref: HudThemePreference,
  storage?: Pick<Storage, "setItem"> | null
): HudThemePreference {
  const clean = sanitizeHudPreference(pref);
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    target?.setItem(HUD_THEME_STORAGE_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage quota errors
  }
  return clean;
}

/**
 * Resolves the active visual colors for normal vs heavy-operation states
 * without mutating the user's saved theme preference.
 */
export function resolveEffectiveHudColors(
  pref: HudThemePreference,
  options?: { heavyOperation?: boolean }
): {
  palette: HudThemePalette;
  preset: HudPresetConfig;
  activeHex: string;
  activeRgb: string;
  secondaryHex: string;
  secondaryRgb: string;
  isHeavyOverdrive: boolean;
  isCrimsonHeavyBoost: boolean;
} {
  const palette = HUD_THEMES[pref.themeId] || HUD_THEMES.arc_cyan;
  const preset = HUD_PRESETS[pref.presetId] || HUD_PRESETS.arc_reactor;
  const isHeavyOverdrive = Boolean(options?.heavyOperation);
  const isCrimsonHeavyBoost =
    isHeavyOverdrive && palette.id === "crimson_red";

  return {
    palette,
    preset,
    activeHex: isHeavyOverdrive ? palette.heavyOverrideHex : palette.primaryHex,
    activeRgb: isHeavyOverdrive ? palette.heavyOverrideRgb : palette.primaryRgb,
    secondaryHex: isHeavyOverdrive ? "#ff7a88" : palette.secondaryHex,
    secondaryRgb: isHeavyOverdrive ? "255, 122, 136" : palette.secondaryRgb,
    isHeavyOverdrive,
    isCrimsonHeavyBoost,
  };
}

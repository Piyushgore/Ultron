"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import {
  DEFAULT_HUD_PREFERENCE,
  HUD_PRESETS,
  HUD_THEMES,
  loadHudThemePreference,
  resolveEffectiveHudColors,
  saveHudThemePreference,
  type HudPresetId,
  type HudThemeId,
  type HudThemePreference,
} from "@/lib/client/theme/hud-theme";

interface HudThemeContextValue {
  preference: HudThemePreference;
  heavyOperation: boolean;
  setThemeId: (themeId: HudThemeId) => void;
  setPresetId: (presetId: HudPresetId) => void;
  setHeavyOperation: (active: boolean) => void;
}

const HudThemeContext = createContext<HudThemeContextValue>({
  preference: DEFAULT_HUD_PREFERENCE,
  heavyOperation: false,
  setThemeId: () => undefined,
  setPresetId: () => undefined,
  setHeavyOperation: () => undefined,
});

function applyHudCssVariables(
  pref: HudThemePreference,
  heavyOperation: boolean
) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const resolved = resolveEffectiveHudColors(pref, { heavyOperation });
  const { palette, preset } = resolved;

  root.dataset.hudTheme = palette.id;
  root.dataset.hudPreset = preset.id;
  root.dataset.hudHeavy = heavyOperation ? "true" : "false";

  root.style.setProperty("--hud-accent", resolved.activeHex);
  root.style.setProperty("--hud-accent-rgb", resolved.activeRgb);
  root.style.setProperty("--hud-secondary", resolved.secondaryHex);
  root.style.setProperty("--hud-secondary-rgb", resolved.secondaryRgb);
  root.style.setProperty("--hud-bg", palette.bgHex);
  root.style.setProperty("--hud-panel-bg", palette.panelBg);
  root.style.setProperty("--hud-border", palette.borderRgba);
  root.style.setProperty(
    "--hud-glow-alpha",
    String(
      Math.min(
        0.9,
        (resolved.isCrimsonHeavyBoost ? 0.55 : 0.3) * preset.glowMultiplier
      )
    )
  );
  root.style.setProperty("--hud-grid-alpha", String(preset.gridOpacity));
}

export function HudThemeProvider({ children }: { children: ReactNode }) {
  const [preference, setPreference] = useState<HudThemePreference>(
    DEFAULT_HUD_PREFERENCE
  );
  const [heavyOperation, setHeavyOperation] = useState(false);

  useEffect(() => {
    const loaded = loadHudThemePreference();
    setPreference(loaded);
    applyHudCssVariables(loaded, false);
  }, []);

  useEffect(() => {
    applyHudCssVariables(preference, heavyOperation);
  }, [preference, heavyOperation]);

  const setThemeId = useCallback((themeId: HudThemeId) => {
    setPreference((prev) => saveHudThemePreference({ ...prev, themeId }));
  }, []);

  const setPresetId = useCallback((presetId: HudPresetId) => {
    setPreference((prev) => saveHudThemePreference({ ...prev, presetId }));
  }, []);

  return (
    <HudThemeContext.Provider
      value={{
        preference,
        heavyOperation,
        setThemeId,
        setPresetId,
        setHeavyOperation,
      }}
    >
      {children}
    </HudThemeContext.Provider>
  );
}

export function useHudTheme() {
  return useContext(HudThemeContext);
}

export { HUD_THEMES, HUD_PRESETS };

import type {
  CharacterPosition,
  ProceduralAssetType,
  ProductionScene,
  ProductionScript,
  SceneTransitionType,
} from "./types";

const ALLOWED_CAMERAS = new Set<ProductionScene["cameraDirection"]>([
  "slow_push_in",
  "slow_pull_out",
  "pan_right",
  "static_focus",
]);

const ALLOWED_ASSETS = new Set<ProceduralAssetType>([
  "procedural_3d_grid",
  "procedural_orbital",
  "procedural_waveform",
  "procedural_hud_card",
]);

const ALLOWED_TRANSITIONS = new Set<SceneTransitionType>([
  "cut",
  "crossfade",
  "whip_pan",
  "iris_reveal",
  "dip_to_black",
]);

const ALLOWED_CHARACTER_IDS = new Set([
  "arav_investigator",
  "mira_analyst",
  "kabir_architect",
]);

function resolveSafeCharacterId(raw: unknown, fallback = "arav_investigator"): string {
  const val = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return ALLOWED_CHARACTER_IDS.has(val) ? val : fallback;
}

function normalizeCharacterPosition(
  pos: Partial<CharacterPosition> | undefined
): CharacterPosition | undefined {
  if (!pos || typeof pos !== "object") return undefined;
  const x = Number(pos.x);
  const y = Number(pos.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
  const scale = Number(pos.scale);
  return {
    x: Math.max(0.24, Math.min(0.76, x)),
    y: Math.max(0.5, Math.min(0.8, y)),
    scale: Number.isFinite(scale) ? Math.max(0.75, Math.min(1.35, scale)) : 1,
    facing: pos.facing === "left" ? "left" : "right",
  };
}

export function validateProductionScript(
  input: Partial<ProductionScript>
): ProductionScript {
  const rawScenes = Array.isArray(input.scenes) ? input.scenes : [];
  if (rawScenes.length === 0) {
    throw new Error("Production script must contain at least one scene.");
  }

  const rawFirstChar = rawScenes.find(
    (s) => typeof s.characterId === "string" && s.characterId.trim()
  )?.characterId;
  const defaultCharacterId = resolveSafeCharacterId(rawFirstChar, "arav_investigator");
  const defaultContinuityTag =
    rawScenes.find((s) => typeof s.continuityTag === "string" && s.continuityTag.trim())
      ?.continuityTag?.trim() || `story-${defaultCharacterId}`;

  const scenes: ProductionScene[] = rawScenes.slice(0, 12).map((sc, idx) => {
    const narrationText = String(sc.narrationText || "").trim();
    if (!narrationText) {
      throw new Error(`Scene ${idx + 1} is missing narrationText.`);
    }
    const durationRaw = Number(sc.durationSeconds || 8);
    const durationSeconds = Number.isFinite(durationRaw)
      ? Math.min(90, Math.max(3, Math.round(durationRaw)))
      : 8;

    const cameraDirection = ALLOWED_CAMERAS.has(sc.cameraDirection)
      ? sc.cameraDirection
      : "slow_push_in";
    const assetType = ALLOWED_ASSETS.has(sc.assetType)
      ? sc.assetType
      : "procedural_3d_grid";
    const transitionType =
      sc.transitionType && ALLOWED_TRANSITIONS.has(sc.transitionType)
        ? sc.transitionType
        : idx === 0
          ? "iris_reveal"
          : "cut";

    return {
      index: idx + 1,
      title: String(sc.title || `Scene ${idx + 1}`).trim(),
      durationSeconds,
      narrationText,
      subtitleText: String(sc.subtitleText || narrationText).trim(),
      cameraDirection,
      visualDescription: String(
        sc.visualDescription || "Procedural 3D visual scene."
      ).trim(),
      visualPurpose: sc.visualPurpose ? String(sc.visualPurpose).trim() : undefined,
      onScreenText: sc.onScreenText ? String(sc.onScreenText).trim() : undefined,
      animationTemplate: sc.animationTemplate,
      characterId: resolveSafeCharacterId(sc.characterId, defaultCharacterId),
      characterPosition: normalizeCharacterPosition(sc.characterPosition),
      characterAction: sc.characterAction ? String(sc.characterAction).trim() : "character_explains",
      characterExpression: sc.characterExpression ? String(sc.characterExpression).trim() : "focused",
      environmentSetting: sc.environmentSetting ? String(sc.environmentSetting).trim() : "midnight_city_rooftop",
      environmentProps: Array.isArray(sc.environmentProps)
        ? sc.environmentProps.map((p) => String(p).trim()).filter(Boolean)
        : undefined,
      cameraMovement: sc.cameraMovement ? String(sc.cameraMovement).trim() : "dolly_push_in",
      transitionType,
      continuityTag: sc.continuityTag ? String(sc.continuityTag).trim() : defaultContinuityTag,
      lightingDirection: String(
        sc.lightingDirection || "Clean dark studio lighting."
      ).trim(),
      animationDirection: String(
        sc.animationDirection || "Smooth camera motion."
      ).trim(),
      sfxRequirement: String(sc.sfxRequirement || "None").trim(),
      sfxCue: sc.sfxCue,
      sfxTiming:
        sc.sfxTiming === "mid" || sc.sfxTiming === "end" ? sc.sfxTiming : "start",
      assetType,
      visualAssetRef: sc.visualAssetRef,
      audioAssetRef: sc.audioAssetRef,
      actualAudioDurationSeconds: sc.actualAudioDurationSeconds,
    };
  });

  const totalEstimatedSeconds = scenes.reduce(
    (sum, s) => sum + s.durationSeconds,
    0
  );

  return {
    title: String(input.title || "Untitled Draft").trim(),
    hook: String(input.hook || scenes[0].narrationText).trim(),
    scenes,
    totalEstimatedSeconds,
    factualNotes: Array.isArray(input.factualNotes)
      ? input.factualNotes.map(String)
      : [],
    editedByUser: Boolean(input.editedByUser),
  };
}

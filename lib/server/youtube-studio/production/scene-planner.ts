import type {
  ProceduralAssetType,
  ProductionScene,
  ProductionScript,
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

export function validateProductionScript(
  input: Partial<ProductionScript>
): ProductionScript {
  const rawScenes = Array.isArray(input.scenes) ? input.scenes : [];
  if (rawScenes.length === 0) {
    throw new Error("Production script must contain at least one scene.");
  }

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
      characterAction: sc.characterAction ? String(sc.characterAction).trim() : undefined,
      characterExpression: sc.characterExpression ? String(sc.characterExpression).trim() : undefined,
      environmentSetting: sc.environmentSetting ? String(sc.environmentSetting).trim() : undefined,
      cameraMovement: sc.cameraMovement ? String(sc.cameraMovement).trim() : undefined,
      continuityTag: sc.continuityTag ? String(sc.continuityTag).trim() : undefined,
      lightingDirection: String(
        sc.lightingDirection || "Clean dark studio lighting."
      ).trim(),
      animationDirection: String(
        sc.animationDirection || "Smooth camera motion."
      ).trim(),
      sfxRequirement: String(sc.sfxRequirement || "None").trim(),
      sfxCue: sc.sfxCue,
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

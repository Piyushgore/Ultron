import type {
  CharacterPosition,
  ProceduralAssetType,
  ProductionScene,
  ProductionScript,
  SceneTransitionType,
  VisualStyle,
  VisualSubjectCategory,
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

const ALLOWED_VISUAL_SUBJECTS = new Set<VisualSubjectCategory>([
  "space",
  "ai_tech",
  "science",
  "history",
  "business",
  "storytelling",
  "abstract",
]);

const ALLOWED_VISUAL_STYLES = new Set<VisualStyle>([
  "cinematic_environment",
  "technical_diagram",
  "historical_scene",
  "data_visualization",
  "presenter_callout",
]);

function inferVisualSubject(text: string): VisualSubjectCategory {
  const lower = text.toLowerCase();
  if (/(space|orbit|voyager|planet|galaxy|moon|mars|satellite|antenna|nasa|isro|अंतरिक्ष|ग्रह|यान्)/.test(lower)) {
    return "space";
  }
  if (/(ai|neural|model|algorithm|gpu|code|server|robot|quantum|cyber|एआई|न्यूरल|कंप्यूटर)/.test(lower)) {
    return "ai_tech";
  }
  if (/(atom|molecule|biology|physics|dna|lab|experiment|science|विज्ञान|अणु|प्रयोग)/.test(lower)) {
    return "science";
  }
  if (/(history|ancient|empire|war|monument|mahabharata|king|century|इतिहास|प्राचीन|महाभारत|सभ्यता)/.test(lower)) {
    return "history";
  }
  if (/(market|revenue|company|startup|economy|finance|business|व्यापार|अर्थव्यवस्था|बाजार)/.test(lower)) {
    return "business";
  }
  return "storytelling";
}

function defaultEnvironmentForSubject(subject: VisualSubjectCategory): string {
  switch (subject) {
    case "space":
      return "deep_space_orbit";
    case "ai_tech":
      return "neural_network_core";
    case "science":
      return "quantum_optics_lab";
    case "history":
      return "ancient_monument";
    case "business":
      return "financial_command_center";
    case "storytelling":
      return "cinematic_horizon";
    default:
      return "dark_server_corridor";
  }
}

function defaultAssetIdsForSubject(subject: VisualSubjectCategory): string[] {
  switch (subject) {
    case "space":
      return ["deep_space_probe", "orbital_trajectory", "starfield_nebula"];
    case "ai_tech":
      return ["neural_mesh_nodes", "telemetry_wave", "server_monolith"];
    case "science":
      return ["molecular_lattice", "optics_beam", "waveform_scope"];
    case "history":
      return ["architectural_pillars", "parchment_timeline", "ember_dust"];
    case "business":
      return ["growth_trajectory", "market_grid", "kpi_beacon"];
    default:
      return ["cinematic_horizon", "light_rays", "particle_drift"];
  }
}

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

    const visualSubject: VisualSubjectCategory =
      sc.visualSubject && ALLOWED_VISUAL_SUBJECTS.has(sc.visualSubject)
        ? sc.visualSubject
        : inferVisualSubject(
            `${sc.title || ""} ${sc.visualDescription || ""} ${narrationText}`
          );
    const visualStyle: VisualStyle =
      sc.visualStyle && ALLOWED_VISUAL_STYLES.has(sc.visualStyle)
        ? sc.visualStyle
        : sc.showPresenter
          ? "presenter_callout"
          : "cinematic_environment";
    const showPresenter = Boolean(sc.showPresenter);
    const environmentSetting = sc.environmentSetting
      ? String(sc.environmentSetting).trim()
      : defaultEnvironmentForSubject(visualSubject);
    const assetIds =
      Array.isArray(sc.assetIds) && sc.assetIds.length > 0
        ? sc.assetIds.map((id) => String(id).trim()).filter(Boolean)
        : defaultAssetIdsForSubject(visualSubject);

    return {
      index: idx + 1,
      title: String(sc.title || `Scene ${idx + 1}`).trim(),
      durationSeconds,
      narrationText,
      subtitleText: String(sc.subtitleText || narrationText).trim(),
      cameraDirection,
      visualDescription: String(
        sc.visualDescription || "Cinematic subject-driven visual scene."
      ).trim(),
      visualPurpose: sc.visualPurpose ? String(sc.visualPurpose).trim() : undefined,
      visualSubject,
      visualStyle,
      showPresenter,
      assetIds,
      onScreenText: sc.onScreenText ? String(sc.onScreenText).trim() : undefined,
      animationTemplate: sc.animationTemplate,
      characterId: showPresenter
        ? resolveSafeCharacterId(sc.characterId, defaultCharacterId)
        : undefined,
      characterPosition: showPresenter
        ? normalizeCharacterPosition(sc.characterPosition)
        : undefined,
      characterAction: showPresenter
        ? sc.characterAction
          ? String(sc.characterAction).trim()
          : "character_explains"
        : undefined,
      characterExpression: showPresenter
        ? sc.characterExpression
          ? String(sc.characterExpression).trim()
          : "focused"
        : undefined,
      environmentSetting,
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

  const assetContinuityMap: Record<string, string[]> = {};
  for (const sc of scenes) {
    for (const assetId of sc.assetIds || []) {
      const list = assetContinuityMap[assetId] ?? [];
      list.push(`Scene ${sc.index}: ${sc.title}`);
      assetContinuityMap[assetId] = list;
    }
  }

  return {
    title: String(input.title || "Untitled Draft").trim(),
    hook: String(input.hook || scenes[0].narrationText).trim(),
    scenes,
    totalEstimatedSeconds,
    storyboardSummary: scenes
      .map(
        (s) =>
          `S${s.index}[${s.visualSubject}/${s.environmentSetting}${s.showPresenter ? "+presenter" : ""}]`
      )
      .join(" -> "),
    assetContinuityMap,
    factualNotes: Array.isArray(input.factualNotes)
      ? input.factualNotes.map(String)
      : [],
    editedByUser: Boolean(input.editedByUser),
  };
}

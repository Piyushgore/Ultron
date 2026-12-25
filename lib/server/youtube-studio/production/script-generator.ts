import { routeTextTask } from "@/lib/server/ai/router";
import { selectOptimalLanguage, type LanguageStrategy } from "../language";
import type { ContentIdea } from "../strategy/types";
import { validateProductionScript } from "./scene-planner";
import type {
  ProceduralAssetType,
  ProductionScene,
  ProductionScript,
  SoundDesignPlan,
} from "./types";

export interface ScriptGeneratorDeps {
  generateWithAi?: (prompt: string) => Promise<string | null>;
}

export function buildSoundDesignPlan(
  script: ProductionScript,
  format: ContentIdea["format"]
): SoundDesignPlan {
  const ambientBed =
    format === "cinematic_documentary" || format === "animated_story"
      ? "warm_documentary_pad"
      : "dark_cyber_pad";

  return {
    enabled: true,
    ambientBed,
    musicStyle:
      ambientBed === "warm_documentary_pad"
        ? "Subtle procedural warm harmonic pad (-24 dB ducked under narration)"
        : "Subtle procedural futuristic synth pulse (-24 dB ducked under narration)",
    duckingDb: -12,
    normalizeLufs: -14,
    sceneCues: script.scenes.map((scene, idx) => ({
      sceneIndex: scene.index ?? idx + 1,
      effectType:
        scene.sfxCue ||
        (idx === 0
          ? "riser"
          : idx === script.scenes.length - 1
            ? "chime"
            : "whoosh"),
      timing:
        scene.sfxTiming ||
        (idx === 0 ? "start" : idx === script.scenes.length - 1 ? "end" : "start"),
      optional: idx > 0,
    })),
  };
}

function buildDeterministicScript(
  idea: ContentIdea,
  lang: LanguageStrategy
): ProductionScript {
  const isShort = idea.productionBrief.targetAspectRatio === "9:16";
  const sceneCount = isShort ? 3 : 4;
  const totalTarget = Math.max(
    18,
    Math.min(idea.productionBrief.targetDurationSeconds, isShort ? 50 : 120)
  );
  const perScene = Math.max(5, Math.round(totalTarget / sceneCount));

  const assetTypes: ProceduralAssetType[] = [
    "procedural_3d_grid",
    "procedural_orbital",
    "procedural_waveform",
    "procedural_hud_card",
  ];
  const cameras: ProductionScene["cameraDirection"][] = [
    "slow_push_in",
    "pan_right",
    "slow_pull_out",
    "static_focus",
  ];

  const isHindi = lang.narrationLanguage === "hindi";
  const isHinglish = lang.narrationLanguage === "hinglish";

  const copy = isHindi
    ? [
        {
          title: "प्रारंभिक हुक",
          narration: `${idea.title}। ज़्यादातर लोग ${idea.topic} के मूल सिद्धांत को नज़रअंदाज़ कर देते हैं, लेकिन एक छोटा सा सिस्टम बदलाव सब कुछ बदल देता है।`,
          sub: `${idea.title} — एक सिस्टम बदलाव सब कुछ बदलता है।`,
          onScreen: "प्रारंभिक विश्लेषण",
        },
        {
          title: "मुख्य तंत्र",
          narration: `जब हम अनावश्यक जटिलता हटाते हैं, तो ${idea.topic} स्पष्ट और मापने योग्य नियमों पर काम करता है जो वास्तविक दबाव में भी स्थिर रहते हैं।`,
          sub: `${idea.topic} स्पष्ट नियमों पर स्थिर रहता है।`,
          onScreen: "सिस्टम आर्किटेक्चर",
        },
        {
          title: "मुख्य निष्कर्ष",
          narration: `इसीलिए अनुमान के बजाय डेटा और प्रथम-सिद्धांत पर आधारित निष्पादन हमेशा बेहतर परिणाम देता है।`,
          sub: `डेटा-आधारित निष्पादन हमेशा बेहतर होता है।`,
          onScreen: "निष्कर्ष",
        },
      ]
    : isHinglish
      ? [
          {
            title: "Opening Hook",
            narration: `${idea.title}. Zyadatar log ${idea.topic} ke core mechanism ko miss kar dete hain, jabki ek chhota structural shift pura game badal deta hai.`,
            sub: `${idea.title} — ek structural shift sab kuch badalta hai.`,
            onScreen: "CORE HOOK",
          },
          {
            title: "Core Mechanism Breakdown",
            narration: `Jab aap surface noise hata dete ho, toh ${idea.topic} clear aur measurable principles par chalta hai jo real constraints me bhi scale karta hai.`,
            sub: `${idea.topic} measurable principles par scale karta hai.`,
            onScreen: "SYSTEM FLOW",
          },
          {
            title: "Measured Takeaway",
            narration: `Isiliye guesswork ke bajay first-principles execution hamesha outperform karta hai. Data ko dhyan se dekhiye aur next signal track kijiye.`,
            sub: `First-principles execution guesswork ko outperform karta hai.`,
            onScreen: "KEY TAKEAWAY",
          },
        ]
      : [
          {
            title: "Opening Hook",
            narration: `${idea.title}. Most people overlook the core mechanism behind ${idea.topic}, yet a single structural shift changes everything.`,
            sub: `${idea.title}. One structural shift changes everything.`,
            onScreen: "OPENING HOOK",
          },
          {
            title: "Core Mechanism Breakdown",
            narration: `When you strip away the surface noise, ${idea.topic} operates on clear, measurable principles that scale predictably under real constraints.`,
            sub: `${idea.topic} scales on clear, measurable principles.`,
            onScreen: "ARCHITECTURE",
          },
          {
            title: "Measured Insight & Takeaway",
            narration: `That is why focusing on first-principles execution outperforms guesswork. Stay analytical, and observe what the data confirms next.`,
            sub: `First-principles execution outperforms guesswork.`,
            onScreen: "TAKEAWAY",
          },
        ];

  const characterId =
    idea.storyOutline?.[0]?.characterId ||
    (idea.format === "cinematic_documentary"
      ? "kabir_architect"
      : idea.format === "experimental"
        ? "mira_analyst"
        : "arav_investigator");
  const continuityTag = idea.seriesId
    ? `${characterId}-${idea.seriesId.slice(-6)}`
    : `${characterId}-${idea.id.slice(-4)}`;

  if (Array.isArray(idea.storyOutline) && idea.storyOutline.length >= 2) {
    const outlinedScenes: ProductionScene[] = idea.storyOutline.map((ol, idx) => {
      const narration =
        idx === 0
          ? idea.openingHook || copy[0].narration
          : idx === idea.storyOutline!.length - 1
            ? `${idea.narrativeArc?.payoff || copy[2].narration}${idea.naturalCta ? ` ${idea.naturalCta}` : ""}`
            : idea.narrativeArc?.development || copy[1].narration;
      return {
        index: idx + 1,
        title: ol.title,
        durationSeconds: Math.max(5, Math.min(30, ol.durationSeconds || perScene)),
        narrationText: narration,
        subtitleText: narration,
        cameraDirection: cameras[idx % cameras.length],
        visualDescription: ol.visualDirection,
        visualPurpose: `${ol.beat} (${ol.emotionalTone})`,
        onScreenText: ol.title,
        animationTemplate: "story_sequence",
        characterId: ol.characterId || characterId,
        characterPosition: { x: 0.5, y: 0.74, scale: 1.0, facing: "right" },
        characterAction: ol.characterAction || "character_explains",
        characterExpression: ol.characterExpression || "focused",
        environmentSetting: ol.environmentSetting || "midnight_city_rooftop",
        environmentProps: ["hologram_console", "floating_data_nodes"],
        cameraMovement: ol.cameraMovement || "dolly_push_in",
        transitionType: ol.transitionType || (idx === 0 ? "iris_reveal" : "cut"),
        continuityTag,
        lightingDirection: ol.narrationDirection,
        animationDirection: ol.visualDirection,
        sfxRequirement: `Procedural ${ol.sfxCue}`,
        sfxCue: ol.sfxCue,
        sfxTiming: idx === idea.storyOutline!.length - 1 ? "end" : "start",
        assetType: assetTypes[idx % assetTypes.length],
      };
    });
    return validateProductionScript({
      title: idea.title,
      hook: idea.openingHook || outlinedScenes[0].narrationText,
      scenes: outlinedScenes,
      totalEstimatedSeconds: outlinedScenes.reduce((s, sc) => s + sc.durationSeconds, 0),
      factualNotes: [
        ...(idea.verification?.notes || []),
        ...(idea.verification?.references?.map((r) => `${r.sourceName}: ${r.url}`) || []),
      ],
    });
  }
  const scenes: ProductionScene[] = [
    {
      index: 1,
      title: copy[0].title,
      durationSeconds: perScene,
      narrationText: copy[0].narration,
      subtitleText: copy[0].sub,
      cameraDirection: cameras[0],
      visualDescription: `Midnight rooftop opening around ${idea.topic} with animated protagonist turning toward glowing anomaly.`,
      visualPurpose: "Establish visual curiosity hook in the first 1.5 seconds",
      onScreenText: copy[0].onScreen,
      animationTemplate: "story_sequence",
      characterId,
      characterPosition: { x: 0.48, y: 0.74, scale: 1.0, facing: "right" },
      characterAction: "protagonist_investigates",
      characterExpression: "curious",
      environmentSetting: "midnight_city_rooftop",
      environmentProps: ["hologram_console", "floating_data_nodes"],
      cameraMovement: "dolly_push_in",
      transitionType: "iris_reveal",
      continuityTag,
      lightingDirection: "Cool cyan rim light on deep midnight backdrop.",
      animationDirection: "Smooth camera push-in as protagonist raises hand toward the anomaly.",
      sfxRequirement: "Subtle low-frequency pulse riser (procedural).",
      sfxCue: "riser",
      sfxTiming: "start",
      assetType: assetTypes[0],
    },
    {
      index: 2,
      title: copy[1].title,
      durationSeconds: perScene,
      narrationText: copy[1].narration,
      subtitleText: copy[1].sub,
      cameraDirection: cameras[1],
      visualDescription: `Protagonist walks through dark server corridor explaining the core twist of ${idea.topic}.`,
      visualPurpose: "Sustain momentum with animated character gestures and shifting camera parallax",
      onScreenText: copy[1].onScreen,
      animationTemplate: "story_sequence",
      characterId,
      characterPosition: { x: 0.52, y: 0.74, scale: 1.02, facing: "right" },
      characterAction: "walking",
      characterExpression: "focused",
      environmentSetting: "dark_server_corridor",
      environmentProps: ["warning_beacon", "floating_data_nodes"],
      cameraMovement: "tracking_shot",
      transitionType: "whip_pan",
      continuityTag,
      lightingDirection: "Balanced slate-blue and amber volumetric shafts.",
      animationDirection: "Dynamic parallax pan following character motion.",
      sfxRequirement: "Soft telemetry whoosh transition.",
      sfxCue: "whoosh",
      sfxTiming: "start",
      assetType: assetTypes[1],
    },
    {
      index: 3,
      title: copy[2].title,
      durationSeconds: perScene,
      narrationText: copy[2].narration,
      subtitleText: copy[2].sub,
      cameraDirection: cameras[2],
      visualDescription: `Protagonist reacts to the final revelation in glowing lab with dramatic lighting shift.`,
      visualPurpose: "Deliver memorable emotional payoff and loop-ready ending",
      onScreenText: copy[2].onScreen,
      animationTemplate: "object_reveal",
      characterId,
      characterPosition: { x: 0.50, y: 0.74, scale: 1.05, facing: "right" },
      characterAction: "reveal_discovery",
      characterExpression: "confident",
      environmentSetting: "glowing_lab",
      environmentProps: ["hologram_console", "floating_data_nodes"],
      cameraMovement: "dramatic_zoom_out",
      transitionType: "dip_to_black",
      continuityTag,
      lightingDirection: "Clean cinematic contrast with warm amber key highlight.",
      animationDirection: "Measured pull-out revealing the full environment.",
      sfxRequirement: "Clean resonant chime tail.",
      sfxCue: "chime",
      sfxTiming: "end",
      assetType: assetTypes[2],
    },
  ];

  if (!isShort) {
    scenes.splice(2, 0, {
      index: 3,
      title: isHindi
        ? "व्यावहारिक प्रभाव"
        : isHinglish
          ? "Real-World Impact"
          : "Real-World Implications",
      durationSeconds: perScene,
      narrationText: isHindi
        ? "व्यवहार में छोटे-छोटे ढांचागत सुधार समय के साथ जुड़कर जटिल प्रणालियों को विश्वसनीय बनाते हैं।"
        : isHinglish
          ? "Practice me chhote structural advantages time ke saath compound hote hain aur fragile systems ko reliable banate hain."
          : "In practice, small structural advantages compound over time, turning fragile prototypes into reliable systems.",
      subtitleText: isHindi
        ? "छोटे सुधार समय के साथ सिस्टम को मजबूत बनाते हैं।"
        : isHinglish
          ? "Chhote advantages time ke saath compound hote hain."
          : "Small structural advantages compound into reliable systems.",
      cameraDirection: cameras[3],
      visualDescription: `HUD telemetry card comparing baseline vs optimized outcomes.`,
      visualPurpose: "Demonstrate compounding effect over timeline",
      onScreenText: isHindi ? "तुलनात्मक परिणाम" : "COMPOUNDING",
      animationTemplate: "moving_timeline",
      lightingDirection: "Crisp neutral key light with dark vignette.",
      animationDirection: "Steady analytical focus hold.",
      sfxRequirement: "Subtle reveal cue.",
      sfxCue: "reveal",
      assetType: assetTypes[3],
    });
    scenes.forEach((s, i) => {
      s.index = i + 1;
    });
  }

  return validateProductionScript({
    title: idea.title,
    hook: scenes[0].narrationText,
    scenes,
    totalEstimatedSeconds: scenes.reduce((s, sc) => s + sc.durationSeconds, 0),
    factualNotes: [
      `Original ${lang.narrationLanguage} script aligned with approved ProductionBrief; no unverified external statistics fabricated.`,
    ],
  });
}

export async function generateOriginalProductionScript(
  idea: ContentIdea,
  deps: ScriptGeneratorDeps = {}
): Promise<{
  script: ProductionScript;
  researchSummary: string;
  languageStrategy: LanguageStrategy;
  soundDesignPlan: SoundDesignPlan;
}> {
  const languageStrategy =
    idea.productionBrief.languageStrategy ??
    selectOptimalLanguage({
      topic: idea.topic,
      format: idea.format,
      isExperiment: idea.isExperiment,
    });

  const researchSummary = `Topic: ${idea.topic} | Format: ${idea.format} | Language: ${languageStrategy.narrationLanguage} | Target: ${idea.productionBrief.targetAspectRatio} (${idea.productionBrief.targetDurationSeconds}s). Grounded strictly in approved ProductionBrief without fabricating external stats.`;

  const aiRunner =
    deps.generateWithAi ??
    (async (prompt: string) => {
      try {
        const res = await routeTextTask({
          taskName: "youtube_production_script",
          systemInstruction:
            "You are ULTRON's scriptwriter. Return ONLY valid JSON matching {title, hook, factualNotes, scenes: [{index, title, durationSeconds, narrationText, subtitleText, cameraDirection, visualDescription, characterId, characterPosition, characterAction, characterExpression, environmentSetting, environmentProps, cameraMovement, transitionType, continuityTag, lightingDirection, animationDirection, sfxRequirement, sfxCue, sfxTiming, assetType}]}. Never invent factual statistics or copy any creator.",
          prompt,
        });
        return res.data || null;
      } catch {
        return null;
      }
    });

  const prompt = `Create an original ${idea.productionBrief.targetAspectRatio} video script in ${languageStrategy.narrationLanguage} (subtitles: ${languageStrategy.subtitleLanguage}, on-screen text: ${languageStrategy.onScreenTextLanguage}) for "${idea.title}" (${idea.topic}, pillar: ${idea.pillar || "general"}, format: ${idea.format}). ${idea.openingHook ? `Opening hook: ${idea.openingHook}.` : ""} ${idea.curiosityGap ? `Curiosity gap: ${idea.curiosityGap}.` : ""} ${languageStrategy.narrationLanguage === "hindi" ? "Use natural Devanagari Hindi while keeping core technical terms clear." : languageStrategy.narrationLanguage === "hinglish" ? "Use natural conversational Hinglish (Roman script), not mechanical translation." : "Use crisp authoritative English."} Brief: ${idea.productionBrief.scriptRequirements}. Allowed cameraDirection: slow_push_in, slow_pull_out, pan_right, static_focus. Allowed assetType: procedural_3d_grid, procedural_orbital, procedural_waveform, procedural_hud_card.`;

  try {
    const raw = await aiRunner(prompt);
    if (raw) {
      const cleaned = raw
        .replace(/^```json\s*/i, "")
        .replace(/```$/i, "")
        .trim();
      const parsed = JSON.parse(cleaned) as Partial<ProductionScript>;
      if (Array.isArray(parsed.scenes) && parsed.scenes.length >= 2) {
        const script = validateProductionScript({
          title: String(parsed.title || idea.title),
          hook: String(parsed.hook || parsed.scenes[0]?.narrationText || ""),
          scenes: parsed.scenes,
          totalEstimatedSeconds: 0,
          factualNotes: Array.isArray(parsed.factualNotes)
            ? parsed.factualNotes.map(String)
            : ["Generated via ULTRON AI router; operator review required."],
        });
        return {
          script,
          researchSummary,
          languageStrategy,
          soundDesignPlan: buildSoundDesignPlan(script, idea.format),
        };
      }
    }
  } catch {
    // Fall back deterministically if AI output is unavailable or malformed
  }

  const fallbackScript = buildDeterministicScript(idea, languageStrategy);
  return {
    script: fallbackScript,
    researchSummary,
    languageStrategy,
    soundDesignPlan: buildSoundDesignPlan(fallbackScript, idea.format),
  };
}

import { routeTextTask } from "@/lib/server/ai/router";
import type { ContentIdea } from "../strategy/types";
import { validateProductionScript } from "./scene-planner";
import type {
  ProceduralAssetType,
  ProductionScene,
  ProductionScript,
} from "./types";

export interface ScriptGeneratorDeps {
  generateWithAi?: (prompt: string) => Promise<string | null>;
}

function buildDeterministicScript(idea: ContentIdea): ProductionScript {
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

  const scenes: ProductionScene[] = [
    {
      index: 1,
      title: "Opening Hook",
      durationSeconds: perScene,
      narrationText: `${idea.title}. Most people overlook the core mechanism behind ${idea.topic}, yet a single structural shift changes everything.`,
      subtitleText: `${idea.title}. One structural shift changes everything.`,
      cameraDirection: cameras[0],
      visualDescription: `High-contrast 3D perspective grid opening around ${idea.topic}.`,
      lightingDirection: "Cool cyan rim light on deep obsidian backdrop.",
      animationDirection: "Smooth camera push-in with subtle HUD frame lock.",
      sfxRequirement: "Subtle low-frequency pulse riser (royalty-free).",
      assetType: assetTypes[0],
    },
    {
      index: 2,
      title: "Core Mechanism Breakdown",
      durationSeconds: perScene,
      narrationText: `When you strip away the surface noise, ${idea.topic} operates on clear, measurable principles that scale predictably under real constraints.`,
      subtitleText: `${idea.topic} scales on clear, measurable principles.`,
      cameraDirection: cameras[1],
      visualDescription: `3D orbital wireframe diagram illustrating ${idea.format} structure.`,
      lightingDirection: "Balanced slate-blue and amber key highlights.",
      animationDirection: "Horizontal pan across geometric nodes.",
      sfxRequirement: "Soft telemetry tick transition.",
      assetType: assetTypes[1],
    },
    {
      index: 3,
      title: "Measured Insight & Takeaway",
      durationSeconds: perScene,
      narrationText: `That is why focusing on first-principles execution outperforms guesswork. Stay analytical, and observe what the data confirms next.`,
      subtitleText: `First-principles execution outperforms guesswork.`,
      cameraDirection: cameras[2],
      visualDescription: `Signal waveform telemetry resolving into a clean summary card.`,
      lightingDirection: "Clean studio contrast with restrained red accent.",
      animationDirection: "Measured pull-out settling to static end frame.",
      sfxRequirement: "Clean resonant chime tail.",
      assetType: assetTypes[2],
    },
  ];

  if (!isShort) {
    scenes.splice(2, 0, {
      index: 3,
      title: "Real-World Implications",
      durationSeconds: perScene,
      narrationText: `In practice, small structural advantages compound over time, turning fragile prototypes into reliable systems.`,
      subtitleText: `Small structural advantages compound into reliable systems.`,
      cameraDirection: cameras[3],
      visualDescription: `HUD telemetry card comparing baseline vs optimized outcomes.`,
      lightingDirection: "Crisp neutral key light with dark vignette.",
      animationDirection: "Steady analytical focus hold.",
      sfxRequirement: "Subtle atmospheric bed.",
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
      "Original conceptual script aligned with approved ProductionBrief; no unverified external statistics fabricated.",
    ],
  });
}

export async function generateOriginalProductionScript(
  idea: ContentIdea,
  deps: ScriptGeneratorDeps = {}
): Promise<{ script: ProductionScript; researchSummary: string }> {
  const researchSummary = `Topic: ${idea.topic} | Format: ${idea.format} | Target: ${idea.productionBrief.targetAspectRatio} (${idea.productionBrief.targetDurationSeconds}s). Grounded strictly in approved ProductionBrief without fabricating external stats.`;

  const aiRunner =
    deps.generateWithAi ??
    (async (prompt: string) => {
      try {
        const res = await routeTextTask({
          taskName: "youtube_production_script",
          systemInstruction:
            "You are ULTRON's scriptwriter. Return ONLY valid JSON matching {title, hook, factualNotes, scenes: [{index, title, durationSeconds, narrationText, subtitleText, cameraDirection, visualDescription, lightingDirection, animationDirection, sfxRequirement, assetType}]}. Never invent factual statistics or copy any creator.",
          prompt,
        });
        return res.data || null;
      } catch {
        return null;
      }
    });

  const prompt = `Create an original ${idea.productionBrief.targetAspectRatio} video script for "${idea.title}" (${idea.topic}, format: ${idea.format}). Brief: ${idea.productionBrief.scriptRequirements}. Allowed cameraDirection: slow_push_in, slow_pull_out, pan_right, static_focus. Allowed assetType: procedural_3d_grid, procedural_orbital, procedural_waveform, procedural_hud_card.`;

  try {
    const raw = await aiRunner(prompt);
    if (raw) {
      const cleaned = raw
        .replace(/^```json\s*/i, "")
        .replace(/```$/i, "")
        .trim();
      const parsed = JSON.parse(cleaned) as Partial<ProductionScript>;
      if (Array.isArray(parsed.scenes) && parsed.scenes.length >= 2) {
        return {
          script: validateProductionScript({
            title: String(parsed.title || idea.title),
            hook: String(parsed.hook || parsed.scenes[0]?.narrationText || ""),
            scenes: parsed.scenes,
            totalEstimatedSeconds: 0,
            factualNotes: Array.isArray(parsed.factualNotes)
              ? parsed.factualNotes.map(String)
              : ["Generated via ULTRON AI router; operator review required."],
          }),
          researchSummary,
        };
      }
    }
  } catch {
    // Fall back deterministically if AI output is unavailable or malformed
  }

  return {
    script: buildDeterministicScript(idea),
    researchSummary,
  };
}

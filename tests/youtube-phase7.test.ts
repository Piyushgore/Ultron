import assert from "node:assert/strict";
import test from "node:test";
import { validateProductionScript } from "@/lib/server/youtube-studio/production/scene-planner";
import { generateOriginalProductionScript } from "@/lib/server/youtube-studio/production/script-generator";
import type { ContentIdea } from "@/lib/server/youtube-studio/strategy/types";

test("Phase 7: story planning preserves character continuity, transitions, props, and SFX timing", async () => {
  const idea: ContentIdea = {
    id: "idea-p7-01",
    title: "AI Agent Architecture Secret",
    concept: "3-beat character story",
    topic: "autonomous systems",
    targetAudience: "Developers",
    format: "animated_story",
    suggestedDurationSeconds: 30,
    creativeDirection: "Articulated 2D character story",
    whySelected: "High retention format",
    supportingEvidence: ["Strong Shorts completion"],
    expectedDifficulty: "low",
    confidenceScore: 0.85,
    potentialRisks: [],
    priorityRank: 1,
    isExperiment: false,
    status: "approved",
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    productionBrief: {
      originalConcept: "3-beat character story",
      scriptRequirements: "3-beat character story",
      sceneShotPlanRequirements: "3 scenes with continuity",
      visualStyleDirection: "Articulated character in layered 2.5D environments",
      narrationRequirements: "Hindi ElevenLabs narration",
      targetAspectRatio: "9:16",
      targetDurationSeconds: 30,
      subtitleRequirements: "Devanagari UTF-8 SRT",
      assetRequirements: ["character_rig", "layered_environment"],
      qualityCriteria: ["1080x1920", "30fps", "motionDetected"],
      languageStrategy: {
        narrationLanguage: "hindi",
        subtitleLanguage: "hindi",
        onScreenTextLanguage: "hindi",
        titleLanguage: "hindi",
        descriptionLanguage: "hindi",
        languageSelectionReason: "Audience preference",
      },
    },
  };

  const generated = await generateOriginalProductionScript(idea, {
    generateWithAi: async () => null,
  });

  assert.equal(generated.script.scenes.length, 3);
  const firstChar = generated.script.scenes[0].characterId;
  const firstTag = generated.script.scenes[0].continuityTag;
  assert.ok(firstChar);
  assert.ok(firstTag);

  for (const scene of generated.script.scenes) {
    assert.equal(scene.characterId, firstChar);
    assert.equal(scene.continuityTag, firstTag);
    assert.ok(scene.characterPosition);
    assert.ok(scene.characterPosition.x >= 0.24 && scene.characterPosition.x <= 0.76);
    assert.ok(scene.characterPosition.y >= 0.5 && scene.characterPosition.y <= 0.8);
    assert.ok(Array.isArray(scene.environmentProps) && scene.environmentProps.length > 0);
    assert.ok(scene.transitionType);
    assert.ok(scene.sfxTiming === "start" || scene.sfxTiming === "mid" || scene.sfxTiming === "end");
  }

  // Verify scene-planner clamps out-of-bounds character positions and preserves continuity
  const validated = validateProductionScript({
    title: "Clamp Test",
    scenes: [
      {
        index: 1,
        title: "One",
        durationSeconds: 5,
        narrationText: "पहला दृश्य।",
        subtitleText: "पहला दृश्य।",
        cameraDirection: "slow_push_in",
        visualDescription: "Scene 1",
        characterId: "mira_analyst",
        characterPosition: { x: 0.05, y: 0.99, scale: 3.0, facing: "left" },
        lightingDirection: "Rim",
        animationDirection: "Walk",
        sfxRequirement: "Whoosh",
        assetType: "procedural_3d_grid",
      },
      {
        index: 2,
        title: "Two",
        durationSeconds: 5,
        narrationText: "दूसरा दृश्य।",
        subtitleText: "दूसरा दृश्य।",
        cameraDirection: "pan_right",
        visualDescription: "Scene 2",
        lightingDirection: "Rim",
        animationDirection: "Point",
        sfxRequirement: "Chime",
        assetType: "procedural_orbital",
      },
    ],
  });

  assert.equal(validated.scenes[0].characterPosition?.x, 0.24);
  assert.equal(validated.scenes[0].characterPosition?.y, 0.8);
  assert.equal(validated.scenes[0].characterPosition?.scale, 1.35);
  assert.equal(validated.scenes[0].characterPosition?.facing, "left");
  assert.equal(validated.scenes[1].characterId, "mira_analyst");
  assert.equal(validated.scenes[1].continuityTag, validated.scenes[0].continuityTag);
});

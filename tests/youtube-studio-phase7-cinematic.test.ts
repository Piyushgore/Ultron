import assert from "node:assert/strict";
import test from "node:test";
import {
  enforceScriptLanguageConsistency,
  validateScriptLanguageConsistency,
} from "../lib/server/youtube-studio/language-validator";
import { validateProductionScript } from "../lib/server/youtube-studio/production/scene-planner";
import { generateOriginalProductionScript } from "../lib/server/youtube-studio/production/script-generator";
import { startProductionForIdea } from "../lib/server/youtube-studio/production/service";
import {
  assertShortsPortraitSpec,
  resolvePresetDimensions,
  type ProductionJob,
} from "../lib/server/youtube-studio/production/types";
import type { ContentIdea } from "../lib/server/youtube-studio/strategy/types";

test("Phase 7 portrait enforcement: 9:16 always resolves to 1080x1920 30 FPS", () => {
  const fromPreview = resolvePresetDimensions("preview_480p", "9:16");
  assert.equal(fromPreview.width, 1080);
  assert.equal(fromPreview.height, 1920);
  assert.equal(fromPreview.fps, 30);

  const from720 = resolvePresetDimensions("low_mem_720p", "9:16");
  assert.equal(from720.width, 1080);
  assert.equal(from720.height, 1920);

  assert.throws(() =>
    assertShortsPortraitSpec({ width: 480, height: 854, fps: 30 })
  );
  assert.throws(() =>
    assertShortsPortraitSpec({ width: 1920, height: 1080, fps: 30 })
  );
  assert.doesNotThrow(() =>
    assertShortsPortraitSpec({ width: 1080, height: 1920, fps: 30 })
  );
});

test("LanguageConsistencyEngine enforces Hindi, English, and Hinglish without mixing", () => {
  const hindiScript = validateProductionScript({
    title: "वॉयेजर अंतरिक्ष यान का रहस्य",
    hook: "क्या आपने सोचा है कि एक यान अरबों किलोमीटर दूर से कैसे सिग्नल भेजता है?",
    scenes: [
      {
        index: 1,
        title: "अंतरिक्ष यात्रा",
        durationSeconds: 8,
        narrationText: "वॉयेजर एक यान आज भी गहरे अंतरिक्ष से डेटा भेज रहा है।",
        subtitleText: "This is wrong English subtitle.",
        cameraDirection: "slow_push_in",
        visualDescription: "Voyager spacecraft gliding past Jupiter orbit.",
        lightingDirection: "Deep space rim light",
        animationDirection: "Slow push in",
        sfxRequirement: "riser",
        assetType: "procedural_orbital",
      },
    ],
  });

  // Drifted subtitleText should be normalized to match valid Hindi narrationText
  const enforcedHindi = enforceScriptLanguageConsistency(hindiScript, "hindi");
  assert.equal(enforcedHindi.validation.valid, true);
  assert.equal(
    enforcedHindi.script.scenes[0].subtitleText,
    hindiScript.scenes[0].narrationText
  );

  // Mixed English narrationText under hindi target must fail validation
  const mixedScript = validateProductionScript({
    title: "अंतरिक्ष यान",
    hook: "अंतरिक्ष में सिग्नल कैसे काम करता है?",
    scenes: [
      {
        index: 1,
        title: "दृश्य एक",
        durationSeconds: 8,
        narrationText: "Spacecraft sends telemetry signals back to Earth.",
        subtitleText: "Spacecraft sends telemetry signals back to Earth.",
        cameraDirection: "slow_push_in",
        visualDescription: "Spacecraft orbit.",
        lightingDirection: "Dark",
        animationDirection: "Pan",
        sfxRequirement: "none",
        assetType: "procedural_orbital",
      },
    ],
  });
  const badHindi = validateScriptLanguageConsistency(mixedScript, "hindi");
  assert.equal(badHindi.valid, false);
  assert.ok(badHindi.issues.length > 0);

  // English rejects Devanagari
  const engCheck = validateScriptLanguageConsistency(hindiScript, "english");
  assert.equal(engCheck.valid, false);
});

test("Scene planner infers subject-driven visuals and disables cartoon presenter by default", () => {
  const script = validateProductionScript({
    title: "Voyager Deep Space Signal",
    scenes: [
      {
        index: 1,
        title: "Orbital Launch",
        durationSeconds: 8,
        narrationText: "A spacecraft glides beyond the edge of our solar system.",
        subtitleText: "A spacecraft glides beyond the edge of our solar system.",
        cameraDirection: "slow_push_in",
        visualDescription: "Voyager spacecraft in deep space orbit near planet.",
        lightingDirection: "Rim glow",
        animationDirection: "Smooth orbital glide",
        sfxRequirement: "riser",
        assetType: "procedural_orbital",
      },
      {
        index: 2,
        title: "Neural Signal Decoding",
        durationSeconds: 8,
        narrationText: "AI algorithms decode faint telemetry from billions of miles away.",
        subtitleText: "AI algorithms decode faint telemetry from billions of miles away.",
        cameraDirection: "pan_right",
        visualDescription: "Neural network nodes decoding telemetry waveform.",
        lightingDirection: "Cyan pulse",
        animationDirection: "Parallax pan",
        sfxRequirement: "whoosh",
        assetType: "procedural_waveform",
      },
    ],
  });

  assert.equal(script.scenes[0].showPresenter, false);
  assert.equal(script.scenes[0].visualSubject, "space");
  assert.equal(script.scenes[0].environmentSetting, "deep_space_orbit");
  assert.equal(script.scenes[1].visualSubject, "ai_tech");
  assert.ok(script.storyboardSummary?.includes("deep_space_orbit"));
  assert.ok(Object.keys(script.assetContinuityMap || {}).length > 0);
});

test("startProductionForIdea locks 9:16 Shorts to 1080x1920 and persists captionMode", async () => {
  let saved: ProductionJob[] = [];
  const fakeIdea = {
    id: "idea-p7-1",
    title: "How Neural Networks See",
    concept: "Explain neural feature maps visually",
    topic: "AI Vision",
    format: "3d_animated_short",
    pillar: "unknown_facts",
    targetAudience: "Tech curious viewers",
    suggestedDurationSeconds: 45,
    creativeDirection: "Neural nodes and optics",
    whySelected: "Strong retention potential",
    supportingEvidence: [],
    expectedDifficulty: "medium",
    status: "approved",
    confidenceScore: 85,
    productionBrief: {
      originalConcept: "Explain neural feature maps",
      scriptRequirements: "3 crisp scenes",
      sceneShotPlanRequirements: "3 portrait scenes",
      visualStyleDirection: "Neural nodes and optics",
      narrationRequirements: "Authoritative",
      targetAspectRatio: "9:16",
      targetDurationSeconds: 45,
      subtitleRequirements: "Word-by-word portrait captions",
      assetRequirements: ["neural_mesh_nodes"],
      qualityCriteria: ["1080x1920 portrait"],
      languageStrategy: {
        narrationLanguage: "english",
        subtitleLanguage: "english",
        onScreenTextLanguage: "english",
        titleLanguage: "english",
        descriptionLanguage: "english",
        languageSelectionReason: "Test default",
      },
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as unknown as ContentIdea;

  const job = await startProductionForIdea(
    {
      ideaId: fakeIdea.id,
      preset: "preview_480p",
      captionMode: "none",
      runSynchronously: false,
    },
    {
      getIdeaById: async () => fakeIdea,
      storeDeps: {
        read: async () => saved,
        write: async (jobs) => {
          saved = jobs;
        },
      },
    }
  );

  assert.equal(job.preset, "final_shorts_1080x1920");
  assert.equal(job.aspectRatio, "9:16");
  assert.equal(job.captionMode, "none");
});

test("languageOverride lets operator force Hindi/English/Hinglish over ULTRON suggestion", async () => {
  let saved: ProductionJob[] = [];
  const fakeIdea = {
    id: "idea-p7-lang",
    title: "How Neural Networks See",
    concept: "Explain neural feature maps visually",
    topic: "AI Vision",
    format: "3d_animated_short",
    pillar: "unknown_facts",
    targetAudience: "Tech curious viewers",
    suggestedDurationSeconds: 45,
    creativeDirection: "Neural nodes and optics",
    whySelected: "Strong retention potential",
    supportingEvidence: [],
    expectedDifficulty: "medium",
    status: "approved",
    confidenceScore: 85,
    productionBrief: {
      originalConcept: "Explain neural feature maps",
      scriptRequirements: "3 crisp scenes",
      sceneShotPlanRequirements: "3 portrait scenes",
      visualStyleDirection: "Neural nodes and optics",
      narrationRequirements: "Authoritative",
      targetAspectRatio: "9:16",
      targetDurationSeconds: 45,
      subtitleRequirements: "Word-by-word portrait captions",
      assetRequirements: ["neural_mesh_nodes"],
      qualityCriteria: ["1080x1920 portrait"],
      languageStrategy: {
        narrationLanguage: "english",
        subtitleLanguage: "english",
        onScreenTextLanguage: "english",
        titleLanguage: "english",
        descriptionLanguage: "english",
        languageSelectionReason: "ULTRON auto-selected english",
      },
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  } as unknown as ContentIdea;

  const job = await startProductionForIdea(
    {
      ideaId: fakeIdea.id,
      languageOverride: "hindi",
      runSynchronously: false,
    },
    {
      getIdeaById: async () => fakeIdea,
      storeDeps: {
        read: async () => saved,
        write: async (jobs) => {
          saved = jobs;
        },
      },
    }
  );

  assert.equal(job.narrationLanguage, "hindi");
  assert.equal(job.subtitleLanguage, "hindi");
  assert.equal(job.onScreenTextLanguage, "hindi");
  assert.equal(job.titleLanguage, "hindi");
  assert.equal(job.descriptionLanguage, "hindi");
  assert.match(job.languageSelectionReason || "", /Explicitly set by user/i);

  const generated = await generateOriginalProductionScript(fakeIdea, {
    generateWithAi: async () => null,
    languageOverride: "hinglish",
  });
  assert.equal(generated.languageStrategy.narrationLanguage, "hinglish");
  assert.equal(generated.script.languageValidation?.targetLanguage, "hinglish");
});

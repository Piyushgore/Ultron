import crypto from "node:crypto";
import { selectOptimalLanguage, type LanguageStrategy } from "../language";
import type { YouTubeStudioIntelligenceReport } from "../types";
import type { PerformanceFeedbackReport } from "../feedback/types";
import { PILLAR_STORY_SEEDS, type PillarStorySeed } from "./pillar-stories";
import { STRATEGY_FORMAT_META } from "./scoring";
import { buildNextEpisodeIdea } from "./series";
import {
  ALL_CONTENT_PILLARS,
  type ContentIdea,
  type ContentPillarId,
  type FormatScore,
  type PillarScore,
  type ProductionBrief,
  type StorySeries,
  type StrategyConfig,
  type StrategyFormatId,
  type TopicOpportunity,
} from "./types";
import { verifyStoryResearch } from "./verification";

function tokenizeNormalized(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((w) => w.length > 2)
  );
}

export function isNearDuplicateConcept(
  candidateTitleOrConcept: string,
  existingIdeas: Array<{ title: string; concept: string }>
): boolean {
  const candTokens = tokenizeNormalized(candidateTitleOrConcept);
  if (candTokens.size === 0) return false;

  for (const existing of existingIdeas) {
    const existingTokens = tokenizeNormalized(
      `${existing.title} ${existing.concept}`
    );
    if (existingTokens.size === 0) continue;

    let intersection = 0;
    for (const token of candTokens) {
      if (existingTokens.has(token)) intersection += 1;
    }
    const union = candTokens.size + existingTokens.size - intersection;
    const jaccard = union > 0 ? intersection / union : 0;
    if (jaccard >= 0.65) {
      return true;
    }
  }
  return false;
}

const ANGLE_TEMPLATES: Record<
  StrategyFormatId,
  Array<{
    angle: string;
    hookStyle: string;
    visualStyle: string;
    risk: string;
  }>
> = {
  "3d_animated_short": [
    {
      angle: "60-Second Visual Paradox",
      hookStyle: "Immediate curiosity-gap visual hook in first 1.5 seconds with rapid kinetic motion and payoff.",
      visualStyle: "High-contrast 9:16 vertical storytelling, dynamic camera push-in, animated diagrams, and bold centered captions.",
      risk: "Retention drop in first 3 seconds if pacing or opening visual is slow.",
    },
    {
      angle: "Micro-Scale 3D Breakdown",
      hookStyle: "Start with a surprising claim, then zoom into animated 3D mechanics in under 45 seconds.",
      visualStyle: "Clean 3D cutaway animations, atmospheric rim lighting, deliberate scene reveals, and strong ending payoff.",
      risk: "Shorts viewed-vs-swiped-away metric is unavailable until Analytics API exposes it.",
    },
    {
      angle: "Before vs After Simulation",
      hookStyle: "Fast visual contrast between common intuition and real outcome within 2 seconds.",
      visualStyle: "Dark cinematic 9:16 framing, animated stats/timelines, procedural risers and impacts.",
      risk: "Over-cluttered text overlays can hurt mobile legibility.",
    },
    {
      angle: "Rapid 3-Stage Mechanism Reveal",
      hookStyle: "Show the payoff mystery first, then reveal 3 crisp animated stages with tight transitions.",
      visualStyle: "Dynamic 9:16 object reveals, particle energy bursts, and crisp readable subtitles.",
      risk: "Needs tight transitions so total runtime stays under 50 seconds.",
    },
  ],
  cinematic_documentary: [
    {
      angle: "Hidden Turning Point Investigation",
      hookStyle: "Open with an unanswered technical or historical turning point.",
      visualStyle: "Widescreen 16:9 atmospheric sequences, slow dolly shots, restrained HUD accents.",
      risk: "Higher production effort; requires strong chapter pacing to sustain >50% retention.",
    },
    {
      angle: "System Architecture Origin Story",
      hookStyle: "Trace how an everyday breakthrough evolved from an improbable prototype.",
      visualStyle: "Archival-inspired matte frames blended with clean 3D schematics.",
      risk: "Long-form pacing may lose casual viewers without clear visual resets every 60-90s.",
    },
  ],
  animated_story: [
    {
      angle: "Original Character Dilemma",
      hookStyle: "Introduce a flawed original protagonist facing an escalating constraint.",
      visualStyle: "Cohesive 3D/stylized character framing, moody chiaroscuro lighting, expressive pacing.",
      risk: "Character consistency across scenes requires disciplined asset reuse.",
    },
    {
      angle: "First-Person Observer Log",
      hookStyle: "Framing the narrative as a recovered mission log with rising stakes.",
      visualStyle: "Atmospheric sci-fi / noir palette with focused environmental storytelling.",
      risk: "Exposition-heavy openings reduce early retention.",
    },
  ],
  explainer: [
    {
      angle: "First-Principles Visual Explainer",
      hookStyle: "Strip away jargon in 15 seconds and build up from one clear mental model.",
      visualStyle: "Dark-mode vector + 3D diagrams with deliberate step-by-step callouts.",
      risk: "Too much detail too early can alienate broader audience segments.",
    },
    {
      angle: "Common Myth vs Measured Reality",
      hookStyle: "Challenge a widespread assumption using clear visual demonstrations.",
      visualStyle: "Clean split-screen comparisons and crisp kinetic annotations.",
      risk: "Requires accurate technical verification before script lock.",
    },
  ],
  experimental: [
    {
      angle: "Hybrid Interactive / Reverse-Chronology Cut",
      hookStyle: "Start from the final consequence and rewind through 3 rapid causal steps.",
      visualStyle: "Experimental pacing test with high-contrast chapter markers.",
      risk: "Experimental structure may polarize retention; capped to exploration budget.",
    },
    {
      angle: "Minimalist Audio-First Tension Piece",
      hookStyle: "Lead with sound design and sparse typography before revealing the subject.",
      visualStyle: "Ultra-minimalist dark canvas, deliberate pauses, Kokoro mature narration.",
      risk: "Low baseline data; strictly evaluated as a controlled test.",
    },
  ],
};

function buildProductionBrief(params: {
  title: string;
  concept: string;
  format: StrategyFormatId;
  topic: string;
  durationSeconds: number;
  hookStyle: string;
  visualStyle: string;
  languageStrategy: LanguageStrategy;
}): ProductionBrief {
  const meta = STRATEGY_FORMAT_META[params.format];
  const isShort = meta.aspectRatio === "9:16";
  return {
    originalConcept: params.concept,
    scriptRequirements: `${isShort ? "Tight 95-125 word" : "Structured multi-act"} original script on "${params.topic}" in ${params.languageStrategy.narrationLanguage}. ${params.hookStyle} Zero copied competitor scripts or branding.`,
    sceneShotPlanRequirements: `${isShort ? "6-10 rapid visual beats (3-5s each)" : "Structured chapters with visual resets every 60-90s"} matching narration pacing.`,
    visualStyleDirection: params.visualStyle,
    narrationRequirements:
      "ULTRON mature, calm, authoritative voice (Kokoro am_michael at ~0.88 speed, deliberate sentence pauses; Piper fallback).",
    targetAspectRatio: meta.aspectRatio,
    targetDurationSeconds: params.durationSeconds,
    subtitleRequirements: isShort
      ? "High-contrast centered kinetic Unicode captions (2-4 words/line) safe from Shorts UI margins."
      : "Clean lower-third synchronized Unicode captions with technical terms verified.",
    assetRequirements: [
      `Original ${params.format} procedural animation assets for ${params.topic}`,
      "Original procedural ambient bed & cues (ducked under narration, -14 LUFS)",
      "Verified factual/technical notes for script accuracy",
    ],
    qualityCriteria: [
      "Original concept and assets only",
      "Strong opening visual hook within first 5 seconds",
      "Consistent narration audio loudness (-14 to -16 LUFS target, zero clipping)",
      "Explicit operator approval required before Phase 3 production and before YouTube publishing",
    ],
    languageStrategy: params.languageStrategy,
  };
}

function buildIdeaFromPillarSeed(params: {
  seed: PillarStorySeed;
  rank: number;
  isExperiment: boolean;
  report: YouTubeStudioIntelligenceReport;
  feedback?: PerformanceFeedbackReport | null;
  nowIso: string;
  now: Date;
}): ContentIdea | null {
  const { seed, rank, isExperiment, report, feedback, nowIso, now } = params;
  const verification = verifyStoryResearch({
    pillar: seed.pillar,
    title: seed.title,
    concept: seed.concept,
    references: seed.references,
    now,
  });
  if (verification.status === "rejected_insufficient_evidence") {
    return null;
  }

  const languageStrategy = selectOptimalLanguage({
    topic: seed.topic,
    format: seed.preferredFormat,
    report,
    isExperiment,
  });

  const applicableRecs = (feedback?.recommendations || [])
    .filter(
      (r) =>
        r.targetArea === "hook" ||
        r.targetArea === "pacing" ||
        r.targetArea === "pillar_allocation"
    )
    .slice(0, 2);
  const learningNotes = applicableRecs.map(
    (r) => `Learning insight (${r.confidence}, n=${r.sampleSize}): ${r.action}`
  );

  return {
    id: `idea-${crypto.randomUUID().slice(0, 8)}`,
    title: seed.title,
    concept: seed.concept,
    topic: seed.topic,
    targetAudience: seed.targetAudience,
    format: seed.preferredFormat,
    pillar: seed.pillar,
    suggestedDurationSeconds: seed.durationSeconds,
    creativeDirection: `${seed.openingHook} ${seed.narrativeArc.development}`,
    whySelected: isExperiment
      ? `Controlled exploration slot in '${seed.pillar}' to diversify channel storytelling.`
      : `Selected for '${seed.pillar}' pillar based on story-first hook, verification status (${verification.status}), and historical performance signals.`,
    supportingEvidence: [
      ...verification.notes,
      ...verification.references.map((r) => `${r.sourceName}: ${r.url}`),
      ...learningNotes,
    ],
    expectedDifficulty: "medium",
    confidenceScore: verification.status === "verified" ? 0.82 : 0.72,
    potentialRisks: [
      "First 2 seconds must retain viewers before narration escalation.",
    ],
    priorityRank: rank,
    isExperiment,
    status: "planned",
    openingHook: seed.openingHook,
    curiosityGap: seed.curiosityGap,
    narrativeArc: seed.narrativeArc,
    emotionalProgression: seed.emotionalProgression,
    storyOutline: seed.scenes,
    endingNote: seed.endingNote,
    naturalCta: seed.naturalCta,
    intendedViewerResponse: seed.intendedViewerResponse,
    verification,
    productionBrief: buildProductionBrief({
      title: seed.title,
      concept: seed.concept,
      format: seed.preferredFormat,
      topic: seed.topic,
      durationSeconds: seed.durationSeconds,
      hookStyle:
        applicableRecs[0]
          ? `${seed.openingHook} [Apply: ${applicableRecs[0].title}]`
          : seed.openingHook,
      visualStyle: `9:16 portrait animated storytelling with ${seed.characterId} in ${seed.environmentSetting}.`,
      languageStrategy,
    }),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function generateContentPlanIdeas(params: {
  report: YouTubeStudioIntelligenceReport;
  formatScores: FormatScore[];
  topicOpportunities: TopicOpportunity[];
  config: StrategyConfig;
  existingIdeas: ContentIdea[];
  pillarScores?: PillarScore[];
  seriesList?: StorySeries[];
  feedback?: PerformanceFeedbackReport | null;
  now?: Date;
}): ContentIdea[] {
  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const planSize = Math.min(12, Math.max(1, params.config.planSize));
  const enabledPillars = params.config.enabledPillars?.length
    ? params.config.enabledPillars
    : [...ALL_CONTENT_PILLARS];
  const generated: ContentIdea[] = [];
  const seenConcepts: Array<{ title: string; concept: string }> = [
    ...params.existingIdeas.map((i) => ({ title: i.title, concept: i.concept })),
  ];

  // 1. Include next episode from an active serialized_fiction series when eligible
  if (
    enabledPillars.includes("serialized_fiction") &&
    Array.isArray(params.seriesList)
  ) {
    for (const s of params.seriesList) {
      if (generated.length >= planSize) break;
      const sr = params.feedback?.seriesReports.find((r) => r.seriesId === s.id);
      if (sr && (sr.recommendation === "pause" || sr.recommendation === "conclude")) {
        continue;
      }
      try {
        const { idea } = buildNextEpisodeIdea({
          series: s,
          report: params.report,
          existingIdeas: [...params.existingIdeas, ...generated],
          seriesReport: sr,
          now,
        });
        if (!isNearDuplicateConcept(`${idea.title} ${idea.concept}`, seenConcepts)) {
          seenConcepts.push({ title: idea.title, concept: idea.concept });
          generated.push(idea);
          break;
        }
      } catch {
        // Series concluded, duplicate, or awaiting previous episode summary
      }
    }
  }

  // 2. Fill story-first ideas across enabled pillars weighted by feedback + pillarScores
  const feedbackTopPillars = (params.feedback?.pillarInsights || [])
    .filter((pi) => pi.sampleCount >= (params.feedback?.config.minSampleForLearning ?? 3))
    .map((pi) => pi.key as ContentPillarId)
    .filter((p) => enabledPillars.includes(p));
  const baseOrdered =
    params.pillarScores && params.pillarScores.length > 0
      ? params.pillarScores
          .map((ps) => ps.pillar)
          .filter((p) => enabledPillars.includes(p))
      : enabledPillars;
  const orderedPillars = Array.from(
    new Set([...feedbackTopPillars, ...baseOrdered])
  );

  for (let pIdx = 0; pIdx < orderedPillars.length && generated.length < planSize; pIdx++) {
    const pillar = orderedPillars[pIdx];
    const seeds = PILLAR_STORY_SEEDS.filter((s) => s.pillar === pillar);
    for (const seed of seeds) {
      if (generated.length >= planSize) break;
      if (isNearDuplicateConcept(`${seed.title} ${seed.concept}`, seenConcepts)) {
        continue;
      }
      const idea = buildIdeaFromPillarSeed({
        seed,
        rank: generated.length + 1,
        isExperiment: pIdx >= Math.max(1, orderedPillars.length - 2),
        report: params.report,
        feedback: params.feedback,
        nowIso,
        now,
      });
      if (idea) {
        seenConcepts.push({ title: idea.title, concept: idea.concept });
        generated.push(idea);
        break;
      }
    }
  }

  const experimentSlots = Math.min(
    planSize,
    Math.max(1, Math.round(planSize * params.config.experimentRatio))
  );
  const exploitSlots = Math.max(0, planSize - generated.length - experimentSlots);

  const exploitFormats = params.formatScores.filter(
    (f) => f.allocationRole === "exploit"
  );
  const exploreFormats = params.formatScores.filter(
    (f) => f.allocationRole !== "exploit"
  );

  const primaryPool =
    exploitFormats.length > 0 ? exploitFormats : params.formatScores;
  const explorePool =
    exploreFormats.length > 0 ? exploreFormats : [...params.formatScores].reverse();

  const topics =
    params.topicOpportunities.length > 0
      ? params.topicOpportunities
      : [
          {
            topic: "AI & Technology",
            videoCount: 0,
            avgViews: 0,
            performanceVsBaselinePct: null,
            opportunityScore: 55,
            confidence: "low" as const,
            rationale: "Default exploration topic.",
          },
        ];

  const createIdeaForSlot = (
    slotIdx: number,
    formatScore: FormatScore,
    isExperiment: boolean
  ): ContentIdea | null => {
    const templates = ANGLE_TEMPLATES[formatScore.format];
    const meta = STRATEGY_FORMAT_META[formatScore.format];
    const maxAttempts = Math.max(4, templates.length * topics.length + 2);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const topicOpp = topics[(slotIdx + attempt) % topics.length];
      const tpl =
        templates[
          (slotIdx + Math.floor(attempt / topics.length)) % templates.length
        ];
      const variantSuffix =
        attempt >= templates.length ? ` — Deep Cut #${attempt + 1}` : "";
      const title = `${topicOpp.topic}: ${tpl.angle}${variantSuffix}`;
      const concept = `Original ${meta.label.toLowerCase()} piece exploring ${topicOpp.topic} through "${tpl.angle}" — ${tpl.hookStyle}`;

      if (isNearDuplicateConcept(`${title} ${concept}`, seenConcepts)) {
        continue;
      }

      seenConcepts.push({ title, concept });

      const supportingEvidence: string[] = [
        `Channel baseline median views: ${params.report.baseline.medianViews.toLocaleString()} (sample size: ${params.report.baseline.sampleSize}).`,
        `Format score for ${formatScore.label}: ${formatScore.score}/100 (${formatScore.explanation})`,
        `Topic signal for ${topicOpp.topic}: ${topicOpp.rationale}`,
      ];

      const potentialRisks: string[] = [tpl.risk];
      if (formatScore.missingMetrics.length > 0) {
        potentialRisks.push(
          `Missing analytics metrics (${formatScore.missingMetrics.slice(0, 3).join(", ")}) reduce prediction certainty.`
        );
      }

      const id = `idea-${crypto.randomUUID().slice(0, 8)}`;
      return {
        id,
        title,
        concept,
        topic: topicOpp.topic,
        targetAudience: isExperiment
          ? `Curiosity-driven viewers testing ${meta.label} in ${topicOpp.topic}`
          : `Core ${topicOpp.topic} audience responding to ${meta.label}`,
        format: formatScore.format,
        suggestedDurationSeconds: meta.defaultDurationSeconds,
        creativeDirection: `${tpl.hookStyle} ${tpl.visualStyle}`,
        whySelected: isExperiment
          ? `Allocated to exploration budget (${Math.round(params.config.experimentRatio * 100)}%) to test ${formatScore.label} in ${topicOpp.topic} without over-committing.`
          : `Selected for exploitation slot based on ${formatScore.label} performance (${formatScore.score}/100) and ${topicOpp.topic} opportunity (${topicOpp.opportunityScore}/100).`,
        supportingEvidence,
        expectedDifficulty: meta.difficulty,
        confidenceScore: formatScore.confidence,
        potentialRisks,
        priorityRank: slotIdx + 1,
        isExperiment,
        status: "planned",
        productionBrief: buildProductionBrief({
          title,
          concept,
          format: formatScore.format,
          topic: topicOpp.topic,
          durationSeconds: meta.defaultDurationSeconds,
          hookStyle: tpl.hookStyle,
          visualStyle: tpl.visualStyle,
          languageStrategy: selectOptimalLanguage({
            topic: topicOpp.topic,
            format: formatScore.format,
            report: params.report,
            isExperiment,
          }),
        }),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
    }
    return null;
  };

  const remainingSlots = Math.max(0, planSize - generated.length);
  const extraExp = Math.min(remainingSlots, experimentSlots);
  const extraExploit = Math.max(0, remainingSlots - extraExp);

  for (let i = 0; i < extraExploit; i++) {
    let idea = createIdeaForSlot(
      generated.length,
      primaryPool[i % primaryPool.length],
      false
    );
    if (!idea) {
      for (const fallbackFmt of params.formatScores) {
        idea = createIdeaForSlot(generated.length, fallbackFmt, false);
        if (idea) break;
      }
    }
    if (idea) generated.push(idea);
  }

  for (let i = 0; i < extraExp && generated.length < planSize; i++) {
    let idea = createIdeaForSlot(
      generated.length,
      explorePool[i % explorePool.length],
      true
    );
    if (!idea) {
      for (const fallbackFmt of [...params.formatScores].reverse()) {
        idea = createIdeaForSlot(generated.length, fallbackFmt, true);
        if (idea) break;
      }
    }
    if (idea) generated.push(idea);
  }

  return generated.map((idea, idx) => ({ ...idea, priorityRank: idx + 1 }));
}

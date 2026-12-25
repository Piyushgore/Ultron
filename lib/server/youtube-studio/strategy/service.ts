import crypto from "node:crypto";
import { getPerformanceFeedbackReport } from "../feedback/service";
import { getYouTubeChannelIntelligence } from "../intelligence";
import type { YouTubeStudioIntelligenceReport } from "../types";
import { generateContentPlanIdeas } from "./generator";
import {
  STRATEGY_FORMAT_META,
  buildRecommendedDirectionSummary,
  rankTopicOpportunities,
  scoreFormats,
  scorePillars,
} from "./scoring";
import {
  buildNextEpisodeIdea,
  createStarterSeries,
  syncSeriesEpisodeStatus,
} from "./series";
import {
  readPersistedStrategy,
  sanitizeStrategyConfig,
  writePersistedStrategy,
  type StrategyPersistedRecord,
  type StrategyStoreDeps,
} from "./store";
import type {
  ContentIdea,
  ContentPillarId,
  ContentPlanState,
  IdeaStatus,
  StorySeries,
  StrategyConfig,
  StrategyDecisionRecord,
  StrategyFormatId,
} from "./types";

const GENERATION_COOLDOWN_MS = 10_000;

export interface StrategyServiceDeps {
  getIntelligence?: () => Promise<YouTubeStudioIntelligenceReport>;
  storeDeps?: StrategyStoreDeps;
  now?: () => Date;
  bypassCooldown?: boolean;
}

function hydratePlanState(
  persisted: StrategyPersistedRecord,
  report: YouTubeStudioIntelligenceReport
): ContentPlanState {
  const formatScores = scoreFormats(report, persisted.config);
  const pillarScores = scorePillars(report, persisted.config);
  const topicOpportunities = rankTopicOpportunities(report);
  const recommendedDirection = buildRecommendedDirectionSummary({
    formatScores,
    topicOpportunities,
    report,
  });

  const strongestFormat = formatScores[0] ?? null;
  const weakestFormat =
    formatScores.length > 1 ? formatScores[formatScores.length - 1] : null;

  return {
    config: persisted.config,
    generatedAt: persisted.generatedAt,
    channelId: report.channel?.id ?? persisted.channelId,
    recommendedDirection,
    strongestFormat,
    weakestFormat,
    formatScores,
    pillarScores,
    series: persisted.series ?? [],
    topicOpportunities,
    ideas: [...persisted.ideas].sort((a, b) => a.priorityRank - b.priorityRank),
    decisions: persisted.decisions,
    dataGaps: report.strategistSignals.dataGaps,
    lastGenerationAt: persisted.lastGenerationAt,
  };
}

export async function getContentStrategyState(
  deps: StrategyServiceDeps = {}
): Promise<ContentPlanState> {
  const getIntelligence =
    deps.getIntelligence ?? (() => getYouTubeChannelIntelligence());
  const [persisted, report] = await Promise.all([
    readPersistedStrategy(deps.storeDeps),
    getIntelligence(),
  ]);
  return hydratePlanState(persisted, report);
}

export async function generateContentPlan(
  options?: {
    replacePlanned?: boolean;
  },
  deps: StrategyServiceDeps = {}
): Promise<ContentPlanState> {
  const now = (deps.now ?? (() => new Date()))();
  const getIntelligence =
    deps.getIntelligence ?? (() => getYouTubeChannelIntelligence());
  const [persisted, report] = await Promise.all([
    readPersistedStrategy(deps.storeDeps),
    getIntelligence(),
  ]);

  if (!deps.bypassCooldown && persisted.lastGenerationAt) {
    const elapsed =
      now.getTime() - new Date(persisted.lastGenerationAt).getTime();
    if (elapsed >= 0 && elapsed < GENERATION_COOLDOWN_MS) {
      throw new Error(
        `Strategy regeneration cooldown active (${Math.ceil(
          (GENERATION_COOLDOWN_MS - elapsed) / 1000
        )}s remaining).`
      );
    }
  }

  const formatScores = scoreFormats(report, persisted.config);
  const pillarScores = scorePillars(report, persisted.config);
  const topicOpportunities = rankTopicOpportunities(report);
  const activeSeries =
    persisted.series && persisted.series.length > 0
      ? persisted.series
      : [createStarterSeries(now)];
  const recommendedDirection = buildRecommendedDirectionSummary({
    formatScores,
    topicOpportunities,
    report,
  });

  const retainedIdeas =
    options?.replacePlanned !== false
      ? persisted.ideas.filter((i) => i.status !== "planned")
      : persisted.ideas;

  const feedback = await getPerformanceFeedbackReport({
    getIntelligence: () => Promise.resolve(report),
    readStrategy: async () => persisted,
    now: () => now,
  }).catch(() => null);

  const newIdeas = generateContentPlanIdeas({
    report,
    formatScores,
    topicOpportunities,
    config: persisted.config,
    existingIdeas: retainedIdeas,
    pillarScores,
    seriesList: activeSeries,
    feedback,
    now,
  });

  const mergedIdeas = [...retainedIdeas, ...newIdeas].map((idea, idx) => ({
    ...idea,
    priorityRank:
      idea.status === "approved" ? idx + 1 : idea.priorityRank + retainedIdeas.length,
  }));

  const primaryFormat = formatScores[0]?.format ?? "3d_animated_short";
  const experimentFormats = formatScores
    .filter((f) => f.allocationRole !== "exploit")
    .map((f) => f.format);

  const decision: StrategyDecisionRecord = {
    id: `dec-${crypto.randomUUID().slice(0, 8)}`,
    decidedAt: now.toISOString(),
    recommendedDirection,
    primaryFormat,
    experimentFormats,
    confidence: report.strategistSignals.confidence,
    reasoning: `Generated ${newIdeas.length} idea(s) across ${formatScores.length} evaluated formats (${Math.round(
      persisted.config.experimentRatio * 100
    )}% exploration allocation).`,
    userOutcome: "pending",
  };

  const saved = await writePersistedStrategy(
    {
      ...persisted,
      generatedAt: now.toISOString(),
      channelId: report.channel?.id ?? persisted.channelId,
      ideas: mergedIdeas,
      series: activeSeries,
      decisions: [decision, ...persisted.decisions],
      lastGenerationAt: now.toISOString(),
    },
    deps.storeDeps
  );

  return hydratePlanState(saved, report);
}

export async function updateContentIdea(
  params: {
    ideaId: string;
    status?: IdeaStatus;
    format?: StrategyFormatId;
    topic?: string;
    priorityRank?: number;
    userNotes?: string;
    laterPerformanceNotes?: string;
  },
  deps: StrategyServiceDeps = {}
): Promise<ContentPlanState> {
  const now = (deps.now ?? (() => new Date()))();
  const getIntelligence =
    deps.getIntelligence ?? (() => getYouTubeChannelIntelligence());
  const [persisted, report] = await Promise.all([
    readPersistedStrategy(deps.storeDeps),
    getIntelligence(),
  ]);

  const idx = persisted.ideas.findIndex((i) => i.id === params.ideaId);
  if (idx === -1) {
    throw new Error("Content idea not found.");
  }

  const current = persisted.ideas[idx];
  const nextFormat =
    params.format && STRATEGY_FORMAT_META[params.format]
      ? params.format
      : current.format;
  const nextMeta = STRATEGY_FORMAT_META[nextFormat];

  const updatedIdea: ContentIdea = {
    ...current,
    status: params.status ?? current.status,
    format: nextFormat,
    suggestedDurationSeconds:
      nextFormat !== current.format
        ? nextMeta.defaultDurationSeconds
        : current.suggestedDurationSeconds,
    topic: params.topic?.trim() || current.topic,
    priorityRank:
      typeof params.priorityRank === "number" &&
      Number.isFinite(params.priorityRank)
        ? Math.max(1, Math.round(params.priorityRank))
        : current.priorityRank,
    userNotes:
      params.userNotes !== undefined ? params.userNotes : current.userNotes,
    productionBrief:
      nextFormat !== current.format
        ? {
            ...current.productionBrief,
            targetAspectRatio: nextMeta.aspectRatio,
            targetDurationSeconds: nextMeta.defaultDurationSeconds,
          }
        : current.productionBrief,
    updatedAt: now.toISOString(),
  };

  const nextIdeas = [...persisted.ideas];
  nextIdeas[idx] = updatedIdea;

  const userOutcome: StrategyDecisionRecord["userOutcome"] =
    params.status === "approved"
      ? "approved"
      : params.status === "rejected"
        ? "rejected"
        : "modified";

  const decisionRecord: StrategyDecisionRecord = {
    id: `dec-${crypto.randomUUID().slice(0, 8)}`,
    decidedAt: now.toISOString(),
    recommendedDirection: `Idea "${updatedIdea.title}" (${updatedIdea.format})`,
    primaryFormat: updatedIdea.format,
    experimentFormats: updatedIdea.isExperiment ? [updatedIdea.format] : [],
    confidence:
      updatedIdea.confidenceScore >= 0.72
        ? "high"
        : updatedIdea.confidenceScore >= 0.42
          ? "medium"
          : "low",
    reasoning: updatedIdea.whySelected,
    ideaId: updatedIdea.id,
    ideaTitle: updatedIdea.title,
    userOutcome,
    laterPerformanceNotes: params.laterPerformanceNotes,
  };

  const nextSeries = syncSeriesEpisodeStatus(
    persisted.series ?? [],
    updatedIdea,
    updatedIdea.status,
    now
  );

  const saved = await writePersistedStrategy(
    {
      ...persisted,
      ideas: nextIdeas,
      series: nextSeries,
      decisions: [decisionRecord, ...persisted.decisions],
    },
    deps.storeDeps
  );

  return hydratePlanState(saved, report);
}

export async function generateNextSeriesEpisode(
  seriesId: string,
  deps: StrategyServiceDeps = {}
): Promise<ContentPlanState> {
  const now = (deps.now ?? (() => new Date()))();
  const getIntelligence =
    deps.getIntelligence ?? (() => getYouTubeChannelIntelligence());
  const [persisted, report] = await Promise.all([
    readPersistedStrategy(deps.storeDeps),
    getIntelligence(),
  ]);

  const seriesList =
    persisted.series && persisted.series.length > 0
      ? persisted.series
      : [createStarterSeries(now)];
  const targetSeries = seriesList.find((s) => s.id === seriesId);
  if (!targetSeries) {
    throw new Error("Story series not found.");
  }

  const feedback = await getPerformanceFeedbackReport({
    getIntelligence: () => Promise.resolve(report),
    readStrategy: async () => persisted,
    now: () => now,
  }).catch(() => null);
  const seriesReport =
    feedback?.seriesReports.find((r) => r.seriesId === seriesId) ?? null;

  const { idea, updatedSeries } = buildNextEpisodeIdea({
    series: targetSeries,
    report,
    existingIdeas: persisted.ideas,
    seriesReport,
    now,
  });

  const nextSeries = seriesList.map((s) =>
    s.id === seriesId ? updatedSeries : s
  );
  const saved = await writePersistedStrategy(
    {
      ...persisted,
      ideas: [idea, ...persisted.ideas],
      series: nextSeries,
      lastGenerationAt: now.toISOString(),
    },
    deps.storeDeps
  );

  return hydratePlanState(saved, report);
}

export async function createStorySeries(
  input: {
    title: string;
    description: string;
    pillar?: ContentPillarId;
    overallArc: string;
    plannedEpisodeCount?: number | null;
    characterId?: string;
    characterName?: string;
    continuityNotes?: string;
  },
  deps: StrategyServiceDeps = {}
): Promise<ContentPlanState> {
  const now = (deps.now ?? (() => new Date()))();
  const iso = now.toISOString();
  const getIntelligence =
    deps.getIntelligence ?? (() => getYouTubeChannelIntelligence());
  const [persisted, report] = await Promise.all([
    readPersistedStrategy(deps.storeDeps),
    getIntelligence(),
  ]);

  const title = input.title.trim();
  if (!title) throw new Error("Series title is required.");

  const newSeries: StorySeries = {
    id: `series-${crypto.randomUUID().slice(0, 8)}`,
    title,
    description: input.description.trim() || title,
    pillar: input.pillar || "serialized_fiction",
    characters: [
      {
        characterId: input.characterId || "arav_investigator",
        name: input.characterName || "Arav",
        role: "Protagonist",
        continuityNotes:
          input.continuityNotes || "Consistent character rig across episodes.",
      },
    ],
    continuityRules: [
      "Preserve character appearance, tone, and unresolved threads across episodes.",
    ],
    overallArc: input.overallArc.trim() || title,
    plannedEpisodeCount:
      typeof input.plannedEpisodeCount === "number" &&
      input.plannedEpisodeCount > 0
        ? Math.round(input.plannedEpisodeCount)
        : null,
    currentPlotPosition: "Episode 1 ready to plan.",
    previousEpisodeSummary: null,
    unresolvedThreads: [input.overallArc.trim() || `Core mystery of ${title}`],
    futureEpisodeOutlines: [],
    episodes: [],
    createdAt: iso,
    updatedAt: iso,
  };

  const saved = await writePersistedStrategy(
    {
      ...persisted,
      series: [newSeries, ...(persisted.series ?? [])],
    },
    deps.storeDeps
  );

  return hydratePlanState(saved, report);
}

export async function updateStrategyConfiguration(
  patch: Partial<StrategyConfig>,
  deps: StrategyServiceDeps = {}
): Promise<ContentPlanState> {
  const getIntelligence =
    deps.getIntelligence ?? (() => getYouTubeChannelIntelligence());
  const [persisted, report] = await Promise.all([
    readPersistedStrategy(deps.storeDeps),
    getIntelligence(),
  ]);

  const nextConfig = sanitizeStrategyConfig(patch, persisted.config);
  const saved = await writePersistedStrategy(
    {
      ...persisted,
      config: nextConfig,
    },
    deps.storeDeps
  );

  return hydratePlanState(saved, report);
}

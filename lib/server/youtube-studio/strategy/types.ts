import type { LanguageStrategy } from "../language";

export type StrategyFormatId =
  | "3d_animated_short"
  | "cinematic_documentary"
  | "animated_story"
  | "explainer"
  | "experimental";

export type IdeaStatus = "planned" | "approved" | "rejected" | "completed";

export type ConfidenceLevel = "high" | "medium" | "low";

export interface StrategyConfig {
  planSize: number;
  experimentRatio: number;
  enabledFormats: StrategyFormatId[];
  minSampleForHighConfidence: number;
}

export interface FormatScore {
  format: StrategyFormatId;
  label: string;
  mappedPhase1Categories: string[];
  sampleCount: number;
  score: number; // 0-100
  confidence: number; // 0-1
  confidenceLabel: ConfidenceLevel;
  allocationRole: "exploit" | "explore" | "insufficient_data";
  baselineDeltaPct: number | null;
  avgEngagementRatePct: number | null;
  avgRetentionPct: number | null;
  explanation: string;
  missingMetrics: string[];
}

export interface TopicOpportunity {
  topic: string;
  videoCount: number;
  avgViews: number;
  performanceVsBaselinePct: number | null;
  opportunityScore: number; // 0-100
  confidence: ConfidenceLevel;
  rationale: string;
}

export interface ProductionBrief {
  originalConcept: string;
  scriptRequirements: string;
  sceneShotPlanRequirements: string;
  visualStyleDirection: string;
  narrationRequirements: string;
  targetAspectRatio: "9:16" | "16:9";
  targetDurationSeconds: number;
  subtitleRequirements: string;
  assetRequirements: string[];
  qualityCriteria: string[];
  languageStrategy?: LanguageStrategy;
}

export interface ContentIdea {
  id: string;
  title: string;
  concept: string;
  topic: string;
  targetAudience: string;
  format: StrategyFormatId;
  suggestedDurationSeconds: number;
  creativeDirection: string;
  whySelected: string;
  supportingEvidence: string[];
  expectedDifficulty: "low" | "medium" | "high";
  confidenceScore: number; // 0-1
  potentialRisks: string[];
  priorityRank: number;
  isExperiment: boolean;
  status: IdeaStatus;
  productionBrief: ProductionBrief;
  createdAt: string;
  updatedAt: string;
  userNotes?: string;
}

export interface StrategyDecisionRecord {
  id: string;
  decidedAt: string;
  recommendedDirection: string;
  primaryFormat: StrategyFormatId;
  experimentFormats: StrategyFormatId[];
  confidence: ConfidenceLevel;
  reasoning: string;
  ideaId?: string;
  ideaTitle?: string;
  userOutcome: "pending" | "approved" | "rejected" | "modified";
  laterPerformanceNotes?: string;
}

export interface ContentPlanState {
  config: StrategyConfig;
  generatedAt: string | null;
  channelId: string | null;
  recommendedDirection: string;
  strongestFormat: FormatScore | null;
  weakestFormat: FormatScore | null;
  formatScores: FormatScore[];
  topicOpportunities: TopicOpportunity[];
  ideas: ContentIdea[];
  decisions: StrategyDecisionRecord[];
  dataGaps: string[];
  lastGenerationAt: string | null;
}

export const DEFAULT_STRATEGY_CONFIG: StrategyConfig = {
  planSize: 6,
  experimentRatio: 0.33,
  enabledFormats: [
    "3d_animated_short",
    "cinematic_documentary",
    "animated_story",
    "explainer",
    "experimental",
  ],
  minSampleForHighConfidence: 10,
};

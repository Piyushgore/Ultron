import type { LanguageStrategy } from "../language";

export type StrategyFormatId =
  | "3d_animated_short"
  | "cinematic_documentary"
  | "animated_story"
  | "explainer"
  | "experimental";

export type ContentPillarId =
  | "indian_mythology"
  | "horror_mystery"
  | "unknown_facts"
  | "serialized_fiction"
  | "real_life_stories";

export type IdeaStatus = "planned" | "approved" | "rejected" | "completed";

export type ConfidenceLevel = "high" | "medium" | "low";

export interface StorySceneOutline {
  sceneNumber: number;
  title: string;
  beat: "hook" | "setup" | "escalation" | "climax" | "payoff" | "cliffhanger";
  durationSeconds: number;
  visualDirection: string;
  narrationDirection: string;
  emotionalTone: string;
  sfxCue:
    | "riser"
    | "whoosh"
    | "impact"
    | "reveal"
    | "chime"
    | "footstep"
    | "heartbeat"
    | "data_blip"
    | "thunder"
    | "none";
  characterId?: string;
  characterAction?: string;
  characterExpression?: string;
  environmentSetting?: string;
  cameraMovement?: string;
  transitionType?: "cut" | "crossfade" | "whip_pan" | "iris_reveal" | "dip_to_black";
}

export interface ResearchReference {
  title: string;
  url: string;
  sourceName: string;
  publishedDate?: string;
  verified: boolean;
  claimSummary: string;
  evidenceStrength: "primary" | "secondary" | "traditional_text" | "unverified";
}

export interface VerificationReport {
  status:
    | "verified"
    | "tradition_noted"
    | "fictional_labeled"
    | "rejected_insufficient_evidence";
  checkedAt: string;
  notes: string[];
  references: ResearchReference[];
}

export interface SeriesCharacterProfile {
  characterId: string;
  name: string;
  role: string;
  continuityNotes: string;
}

export interface SeriesEpisodeRecord {
  episodeNumber: number;
  ideaId?: string;
  title: string;
  summary: string;
  status: "published" | "approved" | "pending" | "rejected";
  cliffhangerHook?: string;
  createdAt: string;
}

export interface StorySeries {
  id: string;
  title: string;
  description: string;
  pillar: ContentPillarId;
  characters: SeriesCharacterProfile[];
  continuityRules: string[];
  overallArc: string;
  plannedEpisodeCount: number | null; // null = open-ended
  currentPlotPosition: string;
  previousEpisodeSummary: string | null;
  unresolvedThreads: string[];
  futureEpisodeOutlines: Array<{
    episodeNumber: number;
    title: string;
    premise: string;
  }>;
  episodes: SeriesEpisodeRecord[];
  createdAt: string;
  updatedAt: string;
}

export interface PillarScore {
  pillar: ContentPillarId;
  label: string;
  sampleCount: number;
  score: number; // 0-100
  confidence: number; // 0-1
  confidenceLabel: ConfidenceLevel;
  targetAllocationPct: number;
  avgEngagementRatePct: number | null;
  avgRetentionPct: number | null;
  avgViewDurationSeconds: number | null;
  missingMetrics: string[];
  explanation: string;
}

export interface StrategyConfig {
  planSize: number;
  experimentRatio: number;
  enabledFormats: StrategyFormatId[];
  minSampleForHighConfidence: number;
  enabledPillars?: ContentPillarId[];
  pillarAllocation?: Record<ContentPillarId, number>;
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
  pillar?: ContentPillarId;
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
  openingHook?: string;
  curiosityGap?: string;
  narrativeArc?: {
    beginning: string;
    development: string;
    payoff: string;
  };
  emotionalProgression?: string[];
  storyOutline?: StorySceneOutline[];
  endingNote?: string;
  naturalCta?: string;
  intendedViewerResponse?: string;
  verification?: VerificationReport;
  seriesId?: string;
  episodeNumber?: number;
  isCliffhanger?: boolean;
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
  pillarScores?: PillarScore[];
  series?: StorySeries[];
  topicOpportunities: TopicOpportunity[];
  ideas: ContentIdea[];
  decisions: StrategyDecisionRecord[];
  dataGaps: string[];
  lastGenerationAt: string | null;
}

export const ALL_CONTENT_PILLARS: readonly ContentPillarId[] = [
  "indian_mythology",
  "horror_mystery",
  "unknown_facts",
  "serialized_fiction",
  "real_life_stories",
] as const;

export const DEFAULT_PILLAR_ALLOCATION: Record<ContentPillarId, number> = {
  indian_mythology: 25,
  horror_mystery: 20,
  unknown_facts: 20,
  serialized_fiction: 20,
  real_life_stories: 15,
};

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
  enabledPillars: [...ALL_CONTENT_PILLARS],
  pillarAllocation: { ...DEFAULT_PILLAR_ALLOCATION },
};

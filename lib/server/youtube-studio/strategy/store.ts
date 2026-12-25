import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import {
  ALL_CONTENT_PILLARS,
  DEFAULT_PILLAR_ALLOCATION,
  DEFAULT_STRATEGY_CONFIG,
  type ContentIdea,
  type ContentPillarId,
  type ContentPlanState,
  type StorySeries,
  type StrategyConfig,
  type StrategyDecisionRecord,
} from "./types";

const STRATEGY_VAULT_KEY = "yt_studio_strategy_v1";
const MAX_IDEAS = 60;
const MAX_DECISIONS = 100;
const MAX_SERIES = 25;

export interface StrategyPersistedRecord {
  config: StrategyConfig;
  generatedAt: string | null;
  channelId: string | null;
  ideas: ContentIdea[];
  decisions: StrategyDecisionRecord[];
  series?: StorySeries[];
  lastGenerationAt: string | null;
}

export interface StrategyStoreDeps {
  read?: () => Promise<StrategyPersistedRecord | null>;
  write?: (record: StrategyPersistedRecord) => Promise<void>;
}

const defaultStoreDeps: Required<StrategyStoreDeps> = {
  read: () => readEncryptedVaultKey<StrategyPersistedRecord>(STRATEGY_VAULT_KEY),
  write: async (record) => {
    await writeEncryptedVaultKey(STRATEGY_VAULT_KEY, record);
  },
};

export function inferLegacyPillar(idea: ContentIdea): ContentPillarId {
  if (idea.pillar && ALL_CONTENT_PILLARS.includes(idea.pillar)) {
    return idea.pillar;
  }
  const text = `${idea.title} ${idea.topic} ${idea.concept}`.toLowerCase();
  if (/mahabharat|karna|arjun|krishna|bhishma|yudhishthira|mytholog/.test(text)) {
    return "indian_mythology";
  }
  if (/horror|haunted|ghost|shadow|supernatural|mystery|stalker|night/.test(text)) {
    return "horror_mystery";
  }
  if (/part\s*\d+|episode\s*\d+|series|chapter/.test(text) || idea.seriesId) {
    return "serialized_fiction";
  }
  if (/surviv|real|histor|incident|expedition|rescue/.test(text)) {
    return "real_life_stories";
  }
  return "unknown_facts";
}

export function migrateLegacyIdea(idea: ContentIdea): ContentIdea {
  const pillar = inferLegacyPillar(idea);
  return {
    ...idea,
    pillar,
    openingHook: idea.openingHook || idea.title,
    curiosityGap:
      idea.curiosityGap ||
      idea.concept ||
      `What is the hidden turning point behind ${idea.topic}?`,
  };
}

export function sanitizeStrategyConfig(
  patch?: Partial<StrategyConfig> | null,
  current: StrategyConfig = DEFAULT_STRATEGY_CONFIG
): StrategyConfig {
  const rawSize = Number(patch?.planSize ?? current.planSize);
  const planSize = Number.isFinite(rawSize)
    ? Math.min(12, Math.max(3, Math.round(rawSize)))
    : current.planSize;

  const rawRatio = Number(patch?.experimentRatio ?? current.experimentRatio);
  const experimentRatio = Number.isFinite(rawRatio)
    ? Number(Math.min(0.5, Math.max(0.1, rawRatio)).toFixed(2))
    : current.experimentRatio;

  const allowedFormats = new Set(DEFAULT_STRATEGY_CONFIG.enabledFormats);
  const rawFormats = Array.isArray(patch?.enabledFormats)
    ? patch!.enabledFormats.filter((f) => allowedFormats.has(f))
    : current.enabledFormats;
  const enabledFormats =
    rawFormats.length > 0 ? rawFormats : DEFAULT_STRATEGY_CONFIG.enabledFormats;

  const rawMin = Number(
    patch?.minSampleForHighConfidence ?? current.minSampleForHighConfidence
  );
  const minSampleForHighConfidence = Number.isFinite(rawMin)
    ? Math.min(30, Math.max(5, Math.round(rawMin)))
    : current.minSampleForHighConfidence;

  const allowedPillars = new Set<ContentPillarId>(ALL_CONTENT_PILLARS);
  const rawPillars = Array.isArray(patch?.enabledPillars)
    ? patch.enabledPillars.filter((p): p is ContentPillarId =>
        allowedPillars.has(p)
      )
    : current.enabledPillars ?? [...ALL_CONTENT_PILLARS];
  const enabledPillars =
    rawPillars.length > 0 ? rawPillars : [...ALL_CONTENT_PILLARS];

  const baseAlloc = current.pillarAllocation ?? DEFAULT_PILLAR_ALLOCATION;
  const mergedAlloc: Record<ContentPillarId, number> = { ...baseAlloc };
  if (patch?.pillarAllocation && typeof patch.pillarAllocation === "object") {
    for (const pillar of ALL_CONTENT_PILLARS) {
      const val = Number(patch.pillarAllocation[pillar]);
      if (Number.isFinite(val) && val >= 0 && val <= 100) {
        mergedAlloc[pillar] = Math.round(val);
      }
    }
  }

  return {
    planSize,
    experimentRatio,
    enabledFormats,
    minSampleForHighConfidence,
    enabledPillars,
    pillarAllocation: mergedAlloc,
  };
}

export async function readPersistedStrategy(
  deps: StrategyStoreDeps = {}
): Promise<StrategyPersistedRecord> {
  const read = deps.read ?? defaultStoreDeps.read;
  const stored = await read().catch(() => null);
  if (!stored || typeof stored !== "object") {
    return {
      config: DEFAULT_STRATEGY_CONFIG,
      generatedAt: null,
      channelId: null,
      ideas: [],
      decisions: [],
      series: [],
      lastGenerationAt: null,
    };
  }

  return {
    config: sanitizeStrategyConfig(stored.config),
    generatedAt: stored.generatedAt ?? null,
    channelId: stored.channelId ?? null,
    ideas: Array.isArray(stored.ideas)
      ? stored.ideas.slice(0, MAX_IDEAS).map(migrateLegacyIdea)
      : [],
    decisions: Array.isArray(stored.decisions)
      ? stored.decisions.slice(0, MAX_DECISIONS)
      : [],
    series: Array.isArray(stored.series)
      ? stored.series.slice(0, MAX_SERIES)
      : [],
    lastGenerationAt: stored.lastGenerationAt ?? null,
  };
}

export async function writePersistedStrategy(
  record: StrategyPersistedRecord,
  deps: StrategyStoreDeps = {}
): Promise<StrategyPersistedRecord> {
  const write = deps.write ?? defaultStoreDeps.write;
  const trimmed: StrategyPersistedRecord = {
    config: sanitizeStrategyConfig(record.config),
    generatedAt: record.generatedAt,
    channelId: record.channelId,
    ideas: record.ideas.slice(0, MAX_IDEAS),
    decisions: record.decisions.slice(0, MAX_DECISIONS),
    series: Array.isArray(record.series) ? record.series.slice(0, MAX_SERIES) : [],
    lastGenerationAt: record.lastGenerationAt,
  };
  await write(trimmed);
  return trimmed;
}

export type { ContentPlanState };

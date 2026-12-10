import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import {
  DEFAULT_STRATEGY_CONFIG,
  type ContentIdea,
  type ContentPlanState,
  type StrategyConfig,
  type StrategyDecisionRecord,
} from "./types";

const STRATEGY_VAULT_KEY = "yt_studio_strategy_v1";
const MAX_IDEAS = 60;
const MAX_DECISIONS = 100;

export interface StrategyPersistedRecord {
  config: StrategyConfig;
  generatedAt: string | null;
  channelId: string | null;
  ideas: ContentIdea[];
  decisions: StrategyDecisionRecord[];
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

  return {
    planSize,
    experimentRatio,
    enabledFormats,
    minSampleForHighConfidence,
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
      lastGenerationAt: null,
    };
  }

  return {
    config: sanitizeStrategyConfig(stored.config),
    generatedAt: stored.generatedAt ?? null,
    channelId: stored.channelId ?? null,
    ideas: Array.isArray(stored.ideas) ? stored.ideas.slice(0, MAX_IDEAS) : [],
    decisions: Array.isArray(stored.decisions)
      ? stored.decisions.slice(0, MAX_DECISIONS)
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
    lastGenerationAt: record.lastGenerationAt,
  };
  await write(trimmed);
  return trimmed;
}

export type { ContentPlanState };

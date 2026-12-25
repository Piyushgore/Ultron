import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import {
  DEFAULT_LEARNING_CONFIG,
  type LearningConfig,
  type VideoPerformanceSnapshot,
} from "./types";

const FEEDBACK_VAULT_KEY = "yt_studio_feedback_v1";
const MAX_SNAPSHOTS = 300;

export interface FeedbackPersistedRecord {
  version: number;
  config: LearningConfig;
  snapshots: VideoPerformanceSnapshot[];
  lastRefreshedAt: string | null;
}

export interface FeedbackStoreDeps {
  read?: () => Promise<FeedbackPersistedRecord | null>;
  write?: (record: FeedbackPersistedRecord) => Promise<void>;
}

const defaultDeps: Required<FeedbackStoreDeps> = {
  read: () => readEncryptedVaultKey<FeedbackPersistedRecord>(FEEDBACK_VAULT_KEY),
  write: async (record) => {
    await writeEncryptedVaultKey(FEEDBACK_VAULT_KEY, record);
  },
};

export function sanitizeLearningConfig(
  patch?: Partial<LearningConfig> | null,
  current: LearningConfig = DEFAULT_LEARNING_CONFIG
): LearningConfig {
  const minRaw = Number(
    patch?.minSampleForLearning ?? current.minSampleForLearning
  );
  const minSampleForLearning = Number.isFinite(minRaw)
    ? Math.min(20, Math.max(2, Math.round(minRaw)))
    : current.minSampleForLearning;

  const floorRaw = Number(
    patch?.explorationFloorPct ?? current.explorationFloorPct
  );
  const explorationFloorPct = Number.isFinite(floorRaw)
    ? Math.min(50, Math.max(10, Math.round(floorRaw)))
    : current.explorationFloorPct;

  return { minSampleForLearning, explorationFloorPct };
}

export async function readPersistedFeedback(
  deps: FeedbackStoreDeps = {}
): Promise<FeedbackPersistedRecord> {
  const read = deps.read ?? defaultDeps.read;
  const stored = await read().catch(() => null);
  if (!stored || typeof stored !== "object") {
    return {
      version: 1,
      config: DEFAULT_LEARNING_CONFIG,
      snapshots: [],
      lastRefreshedAt: null,
    };
  }
  return {
    version: typeof stored.version === "number" ? stored.version : 1,
    config: sanitizeLearningConfig(stored.config),
    snapshots: Array.isArray(stored.snapshots)
      ? stored.snapshots.slice(-MAX_SNAPSHOTS)
      : [],
    lastRefreshedAt: stored.lastRefreshedAt ?? null,
  };
}

export async function writePersistedFeedback(
  record: FeedbackPersistedRecord,
  deps: FeedbackStoreDeps = {}
): Promise<FeedbackPersistedRecord> {
  const write = deps.write ?? defaultDeps.write;
  const trimmed: FeedbackPersistedRecord = {
    version: 1,
    config: sanitizeLearningConfig(record.config),
    snapshots: record.snapshots.slice(-MAX_SNAPSHOTS),
    lastRefreshedAt: record.lastRefreshedAt,
  };
  await write(trimmed);
  return trimmed;
}

export function mergeVideoSnapshots(
  existing: VideoPerformanceSnapshot[],
  incoming: VideoPerformanceSnapshot[]
): VideoPerformanceSnapshot[] {
  const map = new Map<string, VideoPerformanceSnapshot>();
  for (const snap of existing) {
    map.set(`${snap.videoId}:${snap.snapshotDate}:${snap.ageBucket}`, snap);
  }
  for (const snap of incoming) {
    map.set(`${snap.videoId}:${snap.snapshotDate}:${snap.ageBucket}`, snap);
  }
  return Array.from(map.values())
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
    .slice(-MAX_SNAPSHOTS);
}

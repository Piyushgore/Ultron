import { getYouTubeChannelIntelligence } from "../intelligence";
import { listProductionJobs } from "../production/store";
import { readPersistedStrategy } from "../strategy/store";
import type { YouTubeStudioIntelligenceReport } from "../types";
import { buildPerformanceFeedbackReport } from "./analyzer";
import {
  mergeVideoSnapshots,
  readPersistedFeedback,
  sanitizeLearningConfig,
  writePersistedFeedback,
  type FeedbackStoreDeps,
} from "./store";
import type { LearningConfig, PerformanceFeedbackReport } from "./types";

const CACHE_TTL_MS = 5 * 60 * 1000;
let cachedReport: { atMs: number; report: PerformanceFeedbackReport } | null =
  null;

export interface FeedbackServiceDeps {
  getIntelligence?: () => Promise<YouTubeStudioIntelligenceReport>;
  storeDeps?: FeedbackStoreDeps;
  readStrategy?: typeof readPersistedStrategy;
  listJobs?: typeof listProductionJobs;
  now?: () => Date;
  bypassCache?: boolean;
}

export function clearFeedbackCacheForTests(): void {
  cachedReport = null;
}

export async function getPerformanceFeedbackReport(
  deps: FeedbackServiceDeps = {}
): Promise<PerformanceFeedbackReport> {
  const now = (deps.now ?? (() => new Date()))();
  if (
    !deps.bypassCache &&
    !deps.getIntelligence &&
    cachedReport &&
    now.getTime() - cachedReport.atMs < CACHE_TTL_MS
  ) {
    return cachedReport.report;
  }

  const getIntel =
    deps.getIntelligence ?? (() => getYouTubeChannelIntelligence());
  const readStrat = deps.readStrategy ?? (() => readPersistedStrategy());
  const listJobsFn = deps.listJobs ?? (() => listProductionJobs());

  const [report, strategy, jobs, persisted] = await Promise.all([
    getIntel(),
    readStrat(),
    listJobsFn(),
    readPersistedFeedback(deps.storeDeps),
  ]);

  const { feedback, newSnapshots } = buildPerformanceFeedbackReport({
    report,
    ideas: strategy.ideas,
    jobs,
    seriesList: strategy.series ?? [],
    storedSnapshots: persisted.snapshots,
    config: persisted.config,
    now,
  });

  if (newSnapshots.length > 0) {
    const merged = mergeVideoSnapshots(persisted.snapshots, newSnapshots);
    await writePersistedFeedback(
      {
        ...persisted,
        snapshots: merged,
        lastRefreshedAt: now.toISOString(),
      },
      deps.storeDeps
    ).catch(() => undefined);
  }

  if (!deps.getIntelligence) {
    cachedReport = { atMs: now.getTime(), report: feedback };
  }
  return feedback;
}

export async function updateLearningConfiguration(
  patch: Partial<LearningConfig>,
  deps: FeedbackServiceDeps = {}
): Promise<PerformanceFeedbackReport> {
  const persisted = await readPersistedFeedback(deps.storeDeps);
  const nextConfig = sanitizeLearningConfig(patch, persisted.config);
  await writePersistedFeedback(
    {
      ...persisted,
      config: nextConfig,
    },
    deps.storeDeps
  );
  clearFeedbackCacheForTests();
  return getPerformanceFeedbackReport({ ...deps, bypassCache: true });
}

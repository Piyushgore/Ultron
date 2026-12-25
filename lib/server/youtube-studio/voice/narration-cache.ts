import crypto from "node:crypto";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";

const NARRATION_CACHE_VAULT_KEY = "yt_studio_narration_cache_v1";
const MAX_CACHED_CLIPS = 24;

export interface CachedNarrationEntry {
  cacheKey: string;
  voiceId: string;
  modelId: string;
  characterCount: number;
  contentType: string;
  audioBase64: string;
  createdAt: string;
}

export interface NarrationCacheDeps {
  read?: () => Promise<CachedNarrationEntry[] | null>;
  write?: (entries: CachedNarrationEntry[]) => Promise<void>;
  now?: () => Date;
}

const defaultDeps: Required<Pick<NarrationCacheDeps, "read" | "write">> = {
  read: () =>
    readEncryptedVaultKey<CachedNarrationEntry[]>(NARRATION_CACHE_VAULT_KEY),
  write: async (entries) => {
    await writeEncryptedVaultKey(NARRATION_CACHE_VAULT_KEY, entries);
  },
};

const inFlightRequests = new Map<string, Promise<unknown>>();

export function buildNarrationCacheKey(params: {
  text: string;
  voiceId: string;
  modelId: string;
  voiceSettings: Record<string, unknown>;
  outputFormat: string;
}): string {
  const canonical = JSON.stringify({
    text: params.text.trim(),
    voiceId: params.voiceId.trim(),
    modelId: params.modelId.trim(),
    voiceSettings: params.voiceSettings,
    outputFormat: params.outputFormat,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

export async function getCachedNarrationAudio(
  cacheKey: string,
  deps: NarrationCacheDeps = {}
): Promise<CachedNarrationEntry | null> {
  const entries = (await (deps.read ?? defaultDeps.read)().catch(() => null)) ?? [];
  return entries.find((e) => e.cacheKey === cacheKey) ?? null;
}

export async function saveCachedNarrationAudio(
  entry: Omit<CachedNarrationEntry, "createdAt">,
  deps: NarrationCacheDeps = {}
): Promise<void> {
  const entries = (await (deps.read ?? defaultDeps.read)().catch(() => null)) ?? [];
  const filtered = entries.filter((e) => e.cacheKey !== entry.cacheKey);
  const next: CachedNarrationEntry[] = [
    {
      ...entry,
      createdAt: (deps.now ?? (() => new Date()))().toISOString(),
    },
    ...filtered,
  ].slice(0, MAX_CACHED_CLIPS);
  await (deps.write ?? defaultDeps.write)(next);
}

export async function withInFlightNarrationDedup<T>(
  cacheKey: string,
  fn: () => Promise<T>
): Promise<T> {
  const existing = inFlightRequests.get(cacheKey);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = fn().finally(() => {
    inFlightRequests.delete(cacheKey);
  });
  inFlightRequests.set(cacheKey, promise);
  return promise;
}

import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import type { ProductionJob } from "./types";

const PRODUCTION_VAULT_KEY = "yt_studio_production_v1";
export const MAX_PRODUCTION_JOBS = 20;

export interface ProductionStoreDeps {
  read?: () => Promise<ProductionJob[] | null>;
  write?: (jobs: ProductionJob[]) => Promise<void>;
}

const defaultDeps: Required<ProductionStoreDeps> = {
  read: () => readEncryptedVaultKey<ProductionJob[]>(PRODUCTION_VAULT_KEY),
  write: async (jobs) => {
    await writeEncryptedVaultKey(PRODUCTION_VAULT_KEY, jobs);
  },
};

export async function listProductionJobs(
  deps: ProductionStoreDeps = {}
): Promise<ProductionJob[]> {
  const read = deps.read ?? defaultDeps.read;
  const jobs = (await read().catch(() => null)) ?? [];
  return [...jobs]
    .slice(0, MAX_PRODUCTION_JOBS)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function getProductionJob(
  jobId: string,
  deps: ProductionStoreDeps = {}
): Promise<ProductionJob | null> {
  const jobs = await listProductionJobs(deps);
  return jobs.find((j) => j.id === jobId) ?? null;
}

export async function saveProductionJob(
  job: ProductionJob,
  deps: ProductionStoreDeps = {}
): Promise<ProductionJob[]> {
  const read = deps.read ?? defaultDeps.read;
  const write = deps.write ?? defaultDeps.write;
  const existing = (await read().catch(() => null)) ?? [];

  const filtered = existing.filter((j) => j.id !== job.id);
  const next = [job, ...filtered]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_PRODUCTION_JOBS);

  await write(next);
  return next;
}

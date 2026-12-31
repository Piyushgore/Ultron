import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import { getValidDriveAccessToken } from "../cloud/drive-oauth";
import { trashDriveFile } from "../cloud/drive";
import { deleteNotificationsForJobIds } from "../notifications";
import type { ProductionJob, ProductionJobStatus } from "./types";

const PRODUCTION_VAULT_KEY = "yt_studio_production_v1";
const PRODUCTION_DELETED_IDS_KEY = "yt_studio_production_deleted_ids_v1";
export const MAX_PRODUCTION_JOBS = 20;

export const ACTIVE_DELETION_BLOCKED_STATUSES = new Set<ProductionJobStatus>([
  "QUEUED",
  "RESEARCHING",
  "SCRIPTING",
  "STORYBOARDING",
  "ASSET_GENERATION",
  "NARRATION",
  "RENDERING",
  "QUALITY_CHECK",
  "UPLOADING_TO_YOUTUBE",
]);

export interface ProductionStoreDeps {
  read?: () => Promise<ProductionJob[] | null>;
  write?: (jobs: ProductionJob[]) => Promise<void>;
  readDeletedIds?: () => Promise<string[] | null>;
  writeDeletedIds?: (ids: string[]) => Promise<void>;
  cascadeDeleteNotifications?: (jobIds: string[]) => Promise<number>;
  trashDriveFileFn?: (fileId: string) => Promise<boolean>;
}

const defaultDeps: Required<ProductionStoreDeps> = {
  read: () => readEncryptedVaultKey<ProductionJob[]>(PRODUCTION_VAULT_KEY),
  write: async (jobs) => {
    await writeEncryptedVaultKey(PRODUCTION_VAULT_KEY, jobs);
  },
  readDeletedIds: () =>
    readEncryptedVaultKey<string[]>(PRODUCTION_DELETED_IDS_KEY),
  writeDeletedIds: async (ids) => {
    await writeEncryptedVaultKey(PRODUCTION_DELETED_IDS_KEY, ids);
  },
  cascadeDeleteNotifications: (jobIds) => deleteNotificationsForJobIds(jobIds),
  trashDriveFileFn: async (fileId) => {
    const auth = await getValidDriveAccessToken().catch(() => null);
    if (!auth?.accessToken) return false;
    return trashDriveFile({ accessToken: auth.accessToken, fileId }).catch(
      () => false
    );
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
  const readDeleted = deps.readDeletedIds ?? defaultDeps.readDeletedIds;

  const [existingRaw, deletedRaw] = await Promise.all([
    read().catch(() => null),
    readDeleted().catch(() => null),
  ]);
  const existing = existingRaw ?? [];
  const deletedSet = new Set(Array.isArray(deletedRaw) ? deletedRaw : []);

  // Prevent racing worker callbacks from resurrecting a job deleted by the user
  if (deletedSet.has(job.id)) {
    return [...existing]
      .slice(0, MAX_PRODUCTION_JOBS)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  const filtered = existing.filter((j) => j.id !== job.id);
  const next = [job, ...filtered]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, MAX_PRODUCTION_JOBS);

  await write(next);
  return next;
}

export async function deleteProductionJobs(params: {
  jobIds: string[];
  deleteDriveDrafts?: boolean;
  deps?: ProductionStoreDeps;
}): Promise<{
  deletedIds: string[];
  skippedActiveIds: string[];
  driveTrashedCount: number;
  notificationsRemoved: number;
  jobs: ProductionJob[];
}> {
  const deps = params.deps ?? {};
  const read = deps.read ?? defaultDeps.read;
  const write = deps.write ?? defaultDeps.write;
  const readDeleted = deps.readDeletedIds ?? defaultDeps.readDeletedIds;
  const writeDeleted = deps.writeDeletedIds ?? defaultDeps.writeDeletedIds;
  const cascadeNotifs =
    deps.cascadeDeleteNotifications ?? defaultDeps.cascadeDeleteNotifications;
  const trashFn = deps.trashDriveFileFn ?? defaultDeps.trashDriveFileFn;

  const requested = new Set(
    (params.jobIds || []).map((id) => String(id).trim()).filter(Boolean)
  );
  const existing = (await read().catch(() => null)) ?? [];

  const deletedIds: string[] = [];
  const skippedActiveIds: string[] = [];
  const toDeleteJobs: ProductionJob[] = [];
  const remaining: ProductionJob[] = [];

  for (const job of existing) {
    if (!requested.has(job.id)) {
      remaining.push(job);
      continue;
    }
    if (ACTIVE_DELETION_BLOCKED_STATUSES.has(job.status)) {
      skippedActiveIds.push(job.id);
      remaining.push(job);
      continue;
    }
    deletedIds.push(job.id);
    toDeleteJobs.push(job);
  }

  let driveTrashedCount = 0;
  if (params.deleteDriveDrafts && toDeleteJobs.length > 0) {
    const fileIds = new Set<string>();
    for (const job of toDeleteJobs) {
      // Never trash Drive files belonging to a published YouTube video
      if (job.status === "PUBLISHED") continue;
      if (job.driveManifestFileId) fileIds.add(job.driveManifestFileId);
      for (const art of job.driveArtifacts || []) {
        if (art.driveFileId) fileIds.add(art.driveFileId);
      }
    }
    for (const fid of fileIds) {
      const ok = await trashFn(fid);
      if (ok) driveTrashedCount += 1;
    }
  }

  if (deletedIds.length > 0) {
    const prevDeleted = (await readDeleted().catch(() => null)) ?? [];
    const nextDeleted = Array.from(
      new Set([...deletedIds, ...prevDeleted])
    ).slice(0, 60);
    await writeDeleted(nextDeleted);
    await write(
      remaining
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, MAX_PRODUCTION_JOBS)
    );
  }

  const notificationsRemoved =
    deletedIds.length > 0 ? await cascadeNotifs(deletedIds) : 0;

  return {
    deletedIds,
    skippedActiveIds,
    driveTrashedCount,
    notificationsRemoved,
    jobs: remaining.sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

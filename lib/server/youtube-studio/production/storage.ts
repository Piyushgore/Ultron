import fsSync, { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_-]{3,80}$/;
const SAFE_FILE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$/;
const MIN_FREE_DISK_BYTES = 250 * 1024 * 1024; // 250 MB safety floor

function isDirectoryWritableSync(dirPath: string): boolean {
  try {
    fsSync.accessSync(dirPath, fsSync.constants.W_OK | fsSync.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function getStudioArtifactsRoot(
  env: Record<string, string | undefined> = process.env,
  deps?: { homedir?: () => string; tmpdir?: () => string }
): string {
  const override = env.ULTRON_STUDIO_ARTIFACTS_DIR?.trim();
  if (override) {
    return path.resolve(override);
  }

  const home = (env.HOME?.trim() || (deps?.homedir ?? os.homedir)()).trim();
  if (home && isDirectoryWritableSync(home)) {
    return path.join(home, ".ultron-agent", "studio-artifacts");
  }

  const tmp = (deps?.tmpdir ?? os.tmpdir)();
  return path.join(tmp, "ultron-studio-artifacts");
}

export function validateSafeJobId(jobId: string): string {
  const trimmed = jobId.trim();
  if (!SAFE_ID_PATTERN.test(trimmed)) {
    throw new Error("Invalid production job ID.");
  }
  return trimmed;
}

export function validateSafeArtifactFilename(filename: string): string {
  const trimmed = filename.trim();
  if (
    !SAFE_FILE_PATTERN.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.includes("/") ||
    trimmed.includes("\\")
  ) {
    throw new Error("Invalid artifact filename.");
  }
  return trimmed;
}

export function resolveSafeJobDir(
  jobId: string,
  env: Record<string, string | undefined> = process.env
): string {
  const safeId = validateSafeJobId(jobId);
  const root = getStudioArtifactsRoot(env);
  const dir = path.resolve(root, safeId);
  if (!dir.startsWith(`${root}${path.sep}`)) {
    throw new Error("Artifact job path escaped storage root.");
  }
  return dir;
}

export function resolveSafeArtifactPath(
  jobId: string,
  filename: string,
  env: Record<string, string | undefined> = process.env
): string {
  const jobDir = resolveSafeJobDir(jobId, env);
  const safeFile = validateSafeArtifactFilename(filename);
  const full = path.resolve(jobDir, safeFile);
  if (!full.startsWith(`${jobDir}${path.sep}`)) {
    throw new Error("Artifact file path escaped job directory.");
  }
  return full;
}

export async function ensureJobDir(
  jobId: string,
  env: Record<string, string | undefined> = process.env
): Promise<string> {
  const dir = resolveSafeJobDir(jobId, env);
  await fs.mkdir(dir, { recursive: true });
  return dir;
}

export async function assertSufficientDiskSpace(
  targetDir: string,
  minBytes: number = MIN_FREE_DISK_BYTES
): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  await fs.access(targetDir, fsSync.constants.W_OK | fsSync.constants.X_OK);

  try {
    const stats = await fs.statfs(targetDir);
    const freeBytes = Number(stats.bavail) * Number(stats.bsize);
    if (Number.isFinite(freeBytes) && freeBytes < minBytes) {
      throw new Error(
        `Insufficient disk space for video production (${Math.round(
          freeBytes / (1024 * 1024)
        )} MB available, ${Math.round(minBytes / (1024 * 1024))} MB required).`
      );
    }
  } catch (err) {
    if (err instanceof Error && /Insufficient disk space/i.test(err.message)) {
      throw err;
    }
    // Ignore statfs unavailability only if the filesystem itself doesn't support statfs
  }
}

export async function cleanupTempJobFiles(
  jobId: string,
  filenames: string[],
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  for (const name of filenames) {
    try {
      const target = resolveSafeArtifactPath(jobId, name, env);
      await fs.unlink(target).catch(() => {});
    } catch {
      // ignore invalid names during cleanup
    }
  }
}

export async function cleanupJobArtifacts(
  jobId: string,
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  const dir = resolveSafeJobDir(jobId, env);
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
}

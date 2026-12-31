import assert from "node:assert/strict";
import test from "node:test";
import {
  deleteProductionJobs,
  saveProductionJob,
} from "../lib/server/youtube-studio/production/store";
import type { ProductionJob } from "../lib/server/youtube-studio/production/types";

function makeJob(
  id: string,
  status: ProductionJob["status"],
  extra?: Partial<ProductionJob>
): ProductionJob {
  return {
    id,
    ideaId: `idea-${id}`,
    ideaTitle: `Job ${id}`,
    format: "3d_animated_short",
    status,
    progressPct: 100,
    currentStageLabel: status,
    aspectRatio: "9:16",
    preset: "final_shorts_1080x1920",
    retryCount: 0,
    maxRetries: 2,
    createdAt: `2026-12-30T10:00:0${id.slice(-1)}.000Z`,
    updatedAt: "2026-12-30T10:05:00.000Z",
    ...extra,
  };
}

test("deleteProductionJobs removes terminal jobs, protects active jobs, cascades notifications, prevents worker resurrection, and protects published Drive artifacts", async () => {
  let storedJobs: ProductionJob[] = [
    makeJob("1", "RENDERING"),
    makeJob("2", "FAILED", {
      driveManifestFileId: "drv-manifest-2",
      driveArtifacts: [{ filename: "v.mp4", driveFileId: "drv-vid-2", subfolder: "01" }],
    }),
    makeJob("3", "PUBLISHED", {
      driveManifestFileId: "drv-manifest-3",
    }),
  ];
  let deletedTombstones: string[] = [];
  const trashedDriveIds: string[] = [];
  const cascadedJobIds: string[] = [];

  const deps = {
    read: async () => storedJobs,
    write: async (jobs: ProductionJob[]) => {
      storedJobs = jobs;
    },
    readDeletedIds: async () => deletedTombstones,
    writeDeletedIds: async (ids: string[]) => {
      deletedTombstones = ids;
    },
    cascadeDeleteNotifications: async (ids: string[]) => {
      cascadedJobIds.push(...ids);
      return ids.length;
    },
    trashDriveFileFn: async (fid: string) => {
      trashedDriveIds.push(fid);
      return true;
    },
  };

  const res = await deleteProductionJobs({
    jobIds: ["1", "2", "3"],
    deleteDriveDrafts: true,
    deps,
  });

  assert.deepEqual(res.skippedActiveIds, ["1"]);
  assert.deepEqual(res.deletedIds, ["2", "3"]);
  assert.deepEqual(cascadedJobIds, ["2", "3"]);
  // Only unpublished job 2's Drive files were trashed; published job 3's Drive file was protected!
  assert.deepEqual(trashedDriveIds.sort(), ["drv-manifest-2", "drv-vid-2"]);
  assert.deepEqual(
    storedJobs.map((j) => j.id),
    ["1"]
  );

  // Racing worker callback for deleted job 2 must NOT resurrect it
  await saveProductionJob(makeJob("2", "FAILED"), deps);
  assert.equal(
    storedJobs.some((j) => j.id === "2"),
    false
  );
});

import { readDriveConfig, type DriveConnectionConfig } from "./cloud/drive";
import {
  listStudioNotifications,
  type StudioNotification,
} from "./notifications";
import { listProductionJobs } from "./production/store";
import type { ProductionJob } from "./production/types";
import { readPersistedStrategy } from "./strategy/store";
import type { ContentIdea } from "./strategy/types";

export function mentionsYouTubeStudio(message: string): boolean {
  return /\b(youtube|studio|video|videos|short|shorts|topic|topics|idea|ideas|approve|approved|production|producing|stage|progress|render|rendering|publish|published|upload|review|drive|thumbnail|metadata|script|language|hindi|hinglish|failed|status)\b/i.test(
    message
  );
}

export interface StudioChatContextDeps {
  readStrategy?: () => Promise<{ ideas: ContentIdea[] }>;
  readJobs?: () => Promise<ProductionJob[]>;
  readNotifications?: () => Promise<StudioNotification[]>;
  readDrive?: () => Promise<DriveConnectionConfig | null>;
  timeoutMs?: number;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise.catch(() => fallback),
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

export async function buildStudioContextSummary(
  deps: StudioChatContextDeps = {}
): Promise<string> {
  const timeoutMs = deps.timeoutMs ?? 1500;

  const [strategy, jobs, notifications, driveCfg] = await Promise.all([
    withTimeout(
      (deps.readStrategy ?? (() => readPersistedStrategy()))(),
      timeoutMs,
      { ideas: [] as ContentIdea[] }
    ),
    withTimeout(
      (deps.readJobs ?? (() => listProductionJobs()))(),
      timeoutMs,
      [] as ProductionJob[]
    ),
    withTimeout(
      (deps.readNotifications ?? (() => listStudioNotifications()))(),
      timeoutMs,
      [] as StudioNotification[]
    ),
    withTimeout(
      (deps.readDrive ?? (() => readDriveConfig()))(),
      timeoutMs,
      null as DriveConnectionConfig | null
    ),
  ]);

  const ideas = strategy?.ideas || [];
  if (ideas.length === 0 && jobs.length === 0) {
    return "No YouTube Studio content ideas or production jobs exist yet.";
  }

  const approvedIdeas = ideas.filter((i) => i.status === "approved");
  const plannedIdeas = ideas.filter((i) => i.status === "planned");
  const activeJobs = jobs.filter((j) =>
    [
      "QUEUED",
      "RESEARCHING",
      "SCRIPTING",
      "STORYBOARDING",
      "ASSET_GENERATION",
      "NARRATION",
      "RENDERING",
      "QUALITY_CHECK",
      "UPLOADING_TO_YOUTUBE",
    ].includes(j.status)
  );
  const reviewJobs = jobs.filter(
    (j) =>
      j.status === "READY_FOR_REVIEW" ||
      j.status === "AWAITING_PUBLISH_APPROVAL"
  );
  const approvedPublishJobs = jobs.filter((j) => j.status === "APPROVED");
  const publishedJobs = jobs.filter((j) => j.status === "PUBLISHED");
  const failedJobs = jobs.filter(
    (j) => j.status === "FAILED" || j.status === "PUBLISH_FAILED"
  );

  const lines: string[] = [
    `Drive Storage: ${
      driveCfg?.parentFolderName
        ? `Connected (${driveCfg.parentFolderName})`
        : "Not connected"
    }`,
    `Selected/Approved Ideas (${approvedIdeas.length}): ${
      approvedIdeas.length > 0
        ? approvedIdeas
            .slice(0, 5)
            .map(
              (i) =>
                `"${i.title}" [topic: ${i.topic}, format: ${i.format}, lang: ${
                  i.productionBrief.languageStrategy?.narrationLanguage || "english"
                }]`
            )
            .join("; ")
        : "None"
    }`,
    `Planned Ideas (${plannedIdeas.length}): ${
      plannedIdeas.length > 0
        ? plannedIdeas
            .slice(0, 4)
            .map((i) => `"${i.title}" (${i.topic})`)
            .join("; ")
        : "None"
    }`,
    `Active Production Jobs (${activeJobs.length}): ${
      activeJobs.length > 0
        ? activeJobs
            .slice(0, 4)
            .map(
              (j) =>
                `${j.id} "${j.ideaTitle}" -> ${j.status} (${j.progressPct}%, stage: ${j.currentStageLabel}, lang: ${
                  j.narrationLanguage || "english"
                })`
            )
            .join("; ")
        : "None"
    }`,
    `Awaiting Your Review (${reviewJobs.length}): ${
      reviewJobs.length > 0
        ? reviewJobs
            .slice(0, 4)
            .map(
              (j) =>
                `${j.id} "${j.ideaTitle}" (QC: ${
                  j.qualityReport?.qualityScore ?? "N/A"
                }/100, status: ${j.status})`
            )
            .join("; ")
        : "None"
    }`,
    `Approved for Publishing (${approvedPublishJobs.length}): ${
      approvedPublishJobs.length > 0
        ? approvedPublishJobs
            .slice(0, 4)
            .map(
              (j) =>
                `${j.id} "${j.metadataPackage?.title || j.ideaTitle}" (${
                  j.publishing?.privacyStatus || "private"
                })`
            )
            .join("; ")
        : "None"
    }`,
    `Published Videos (${publishedJobs.length}): ${
      publishedJobs.length > 0
        ? publishedJobs
            .slice(0, 4)
            .map(
              (j) =>
                `"${j.publishing?.approvedMetadataSnapshot?.title || j.ideaTitle}" -> ${
                  j.publishing?.youtubeUrl || j.publishing?.youtubeVideoId || "published"
                }`
            )
            .join("; ")
        : "None"
    }`,
    `Failed Jobs (${failedJobs.length}): ${
      failedJobs.length > 0
        ? failedJobs
            .slice(0, 4)
            .map(
              (j) =>
                `${j.id} "${j.ideaTitle}" (${j.status}: ${
                  j.publishing?.lastError || j.error || "unknown error"
                })`
            )
            .join("; ")
        : "None"
    }`,
    `Unread Review Notifications: ${
      notifications.filter((n) => n.status === "review_required").length
    }`,
  ];

  return lines.join("\n");
}

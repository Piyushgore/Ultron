import crypto from "node:crypto";
import { sendGmailReply } from "@/lib/server/google-apis";
import { getValidGoogleAccessToken } from "@/lib/server/google-oauth";
import {
  readEncryptedVaultKey,
  writeEncryptedVaultKey,
} from "@/lib/server/vault-store";
import type { ProductionJob } from "./production/types";

const NOTIFICATIONS_VAULT_KEY = "yt_studio_notifications_v1";

export interface StudioNotification {
  id: string;
  jobId: string;
  videoTitle: string;
  reviewUrl: string;
  status: "review_required" | "acknowledged";
  summary: string;
  emailSent: boolean;
  emailId?: string;
  emailError?: string;
  createdAt: string;
  acknowledgedAt?: string;
}

export interface NotificationStoreDeps {
  read?: () => Promise<StudioNotification[] | null>;
  write?: (items: StudioNotification[]) => Promise<void>;
  getAuth?: typeof getValidGoogleAccessToken;
  sendEmail?: typeof sendGmailReply;
  now?: () => Date;
}

const defaultStore: Required<Pick<NotificationStoreDeps, "read" | "write">> = {
  read: () => readEncryptedVaultKey<StudioNotification[]>(NOTIFICATIONS_VAULT_KEY),
  write: async (items) => {
    await writeEncryptedVaultKey(NOTIFICATIONS_VAULT_KEY, items);
  },
};

export async function listStudioNotifications(
  deps: NotificationStoreDeps = {}
): Promise<StudioNotification[]> {
  const items = await (deps.read ?? defaultStore.read)().catch(() => null);
  return Array.isArray(items) ? items : [];
}

export async function acknowledgeStudioNotification(
  notificationId: string,
  deps: NotificationStoreDeps = {}
): Promise<StudioNotification[]> {
  const items = await listStudioNotifications(deps);
  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  const next = items.map((n) =>
    n.id === notificationId
      ? { ...n, status: "acknowledged" as const, acknowledgedAt: nowIso }
      : n
  );
  await (deps.write ?? defaultStore.write)(next);
  return next;
}

export async function notifyJobReadyForReview(params: {
  job: ProductionJob;
  reviewUrl?: string;
  deps?: NotificationStoreDeps;
}): Promise<StudioNotification> {
  const deps = params.deps ?? {};
  const existing = await listStudioNotifications(deps);
  const already = existing.find((n) => n.jobId === params.job.id);
  if (already) {
    // Strictly deduplicate: never create duplicate notifications or send duplicate emails
    return already;
  }

  const nowIso = (deps.now ?? (() => new Date()))().toISOString();
  const reviewUrl = params.reviewUrl || "/studio";
  const qualityScore = params.job.qualityReport?.qualityScore ?? 100;
  const lang = params.job.narrationLanguage || "english";
  const summary = `Draft completed (${lang}, QC ${qualityScore}/100) and awaiting your review before publishing.`;

  let emailSent = false;
  let emailId: string | undefined;
  let emailError: string | undefined;

  try {
    const { session, accessToken } = await (
      deps.getAuth ?? getValidGoogleAccessToken
    )();
    if (accessToken && session?.email) {
      const sent = await (deps.sendEmail ?? sendGmailReply)(accessToken, {
        to: session.email,
        subject: `[ULTRON Studio] Ready for Review: ${params.job.ideaTitle}`,
        body: [
          `Video Title: ${params.job.ideaTitle}`,
          `Production Status: ${params.job.status}`,
          `Summary: ${summary}`,
          `Review in ULTRON Studio: ${reviewUrl}`,
          "",
          "No Drive tokens or private artifact links are included in this notice.",
        ].join("\n"),
      });
      emailSent = true;
      emailId = sent.id || undefined;
    } else {
      emailError = "Primary Google/Gmail session not connected.";
    }
  } catch (err) {
    emailError =
      err instanceof Error ? err.message : "Failed to send Gmail notification.";
  }

  const created: StudioNotification = {
    id: `notif-${crypto.randomUUID().slice(0, 8)}`,
    jobId: params.job.id,
    videoTitle: params.job.ideaTitle,
    reviewUrl,
    status: "review_required",
    summary,
    emailSent,
    emailId,
    emailError,
    createdAt: nowIso,
  };

  await (deps.write ?? defaultStore.write)([created, ...existing].slice(0, 50));
  return created;
}

export async function deleteNotificationsForJobIds(
  jobIds: string[],
  deps: NotificationStoreDeps = {}
): Promise<number> {
  if (!jobIds.length) return 0;
  const targetSet = new Set(jobIds);
  const existing = await listStudioNotifications(deps);
  const next = existing.filter((n) => !targetSet.has(n.jobId));
  const removedCount = existing.length - next.length;
  if (removedCount > 0) {
    await (deps.write ?? defaultStore.write)(next);
  }
  return removedCount;
}

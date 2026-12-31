"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  Clapperboard,
  Cloud,
  Download,
  ExternalLink,
  FolderCheck,
  Globe2,
  HardDrive,
  Loader2,
  Music2,
  Play,
  RotateCcw,
  Square,
  Trash2,
} from "lucide-react";
import { YouTubePublishingReview } from "@/components/YouTubePublishingReview";
import type { StudioNotification } from "@/lib/server/youtube-studio/notifications";
import type { ContentLanguage } from "@/lib/server/youtube-studio/language";
import type {
  ContentIdea,
  ContentPlanState,
} from "@/lib/server/youtube-studio/strategy/types";
import type {
  CaptionMode,
  ProductionJob,
  RenderPresetId,
} from "@/lib/server/youtube-studio/production/types";

const ACTIVE_STATES = new Set([
  "QUEUED",
  "RESEARCHING",
  "SCRIPTING",
  "STORYBOARDING",
  "ASSET_GENERATION",
  "NARRATION",
  "RENDERING",
  "QUALITY_CHECK",
]);

interface CloudStatusView {
  workerMode: "local" | "github_actions";
  configured: boolean;
  reason: string | null;
  drive: {
    driveConnected: boolean;
    driveEmail: string | null;
    usingDedicatedDriveClient: boolean;
    driveOAuthConfigured: boolean;
    hasDriveScope: boolean;
    authorizeUrl: string;
    folderSelected: boolean;
    folderVerified: boolean;
    config: {
      parentFolderId: string;
      parentFolderName: string;
      verifiedAt: string;
    } | null;
  };
  youtubePublishing?: {
    status:
      | "connected"
      | "not_connected"
      | "authorization_required"
      | "authorization_failed";
    hasUploadScope: boolean;
    email: string | null;
    authorizeUrl: string;
    requiredScope: string;
    message: string;
  };
}

export function YouTubeProductionPanel() {
  const [approvedIdeas, setApprovedIdeas] = useState<ContentIdea[]>([]);
  const [jobs, setJobs] = useState<ProductionJob[]>([]);
  const [notifications, setNotifications] = useState<StudioNotification[]>([]);
  const [cloudStatus, setCloudStatus] = useState<CloudStatusView | null>(null);
  const [presetByIdea, setPresetByIdea] = useState<Record<string, RenderPresetId>>(
    {}
  );
  const [defaultCaptionMode, setDefaultCaptionMode] = useState<CaptionMode>(() => {
    if (typeof window === "undefined") return "word_by_word";
    return window.localStorage.getItem("ultron_studio_caption_mode") === "none"
      ? "none"
      : "word_by_word";
  });
  const [captionModeByIdea, setCaptionModeByIdea] = useState<
    Record<string, CaptionMode>
  >({});
  const [defaultLanguage, setDefaultLanguage] = useState<ContentLanguage>(() => {
    if (typeof window === "undefined") return "english";
    const saved = window.localStorage.getItem("ultron_studio_video_language");
    return saved === "hindi" || saved === "hinglish" ? saved : "english";
  });
  const [languageByIdea, setLanguageByIdea] = useState<
    Record<string, ContentLanguage>
  >({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedJobId, setExpandedJobId] = useState<string | null>(null);
  const [selectedJobIds, setSelectedJobIds] = useState<string[]>([]);
  const [deleteDialogIds, setDeleteDialogIds] = useState<string[] | null>(null);
  const [deleteDriveDrafts, setDeleteDriveDrafts] = useState(false);
  const [uploadOAuthError] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get(
      "youtube_upload_error"
    );
  });

  const refreshData = useCallback(async () => {
    try {
      const [stratRes, prodRes, notifRes] = await Promise.all([
        fetch("/api/youtube-studio/strategy", { cache: "no-store" }),
        fetch("/api/youtube-studio/production", { cache: "no-store" }),
        fetch("/api/youtube-studio/notifications", { cache: "no-store" }),
      ]);
      if (notifRes.ok) {
        const notifData = (await notifRes.json()) as {
          notifications?: StudioNotification[];
        };
        setNotifications(notifData.notifications || []);
      }
      if (stratRes.ok) {
        const strat = (await stratRes.json()) as ContentPlanState;
        setApprovedIdeas(
          (strat.ideas || []).filter((i) => i.status === "approved")
        );
      }
      if (prodRes.ok) {
        const prod = (await prodRes.json()) as {
          jobs?: ProductionJob[];
          cloudStatus?: CloudStatusView;
        };
        setJobs(prod.jobs || []);
        if (prod.cloudStatus) {
          setCloudStatus(prod.cloudStatus);
        }
      }
    } catch {
      // ignore transient polling errors
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetch("/api/youtube-studio/strategy", { cache: "no-store" }).then((r) =>
        r.ok ? r.json() : null
      ),
      fetch("/api/youtube-studio/production", { cache: "no-store" }).then((r) =>
        r.ok ? r.json() : null
      ),
      fetch("/api/youtube-studio/notifications", { cache: "no-store" }).then(
        (r) => (r.ok ? r.json() : null)
      ),
    ])
      .then(([strat, prod, notif]) => {
        if (cancelled) return;
        if (notif?.notifications) {
          setNotifications(notif.notifications as StudioNotification[]);
        }
        if (strat?.ideas) {
          setApprovedIdeas(
            (strat.ideas as ContentIdea[]).filter(
              (i) => i.status === "approved"
            )
          );
        }
        if (prod?.jobs) {
          const loadedJobs = prod.jobs as ProductionJob[];
          setJobs(loadedJobs);
          const reviewable = loadedJobs.find(
            (j) =>
              j.status === "READY_FOR_REVIEW" ||
              j.status === "AWAITING_PUBLISH_APPROVAL" ||
              j.status === "PUBLISH_FAILED"
          );
          if (reviewable) {
            setExpandedJobId((prev) => prev ?? reviewable.id);
          }
        }
        if (prod?.cloudStatus) {
          setCloudStatus(prod.cloudStatus as CloudStatusView);
        }
      })
      .catch(() => {});

    const onStudioRefresh = () => {
      void refreshData();
    };
    window.addEventListener("ultron:studio-refresh", onStudioRefresh);
    return () => {
      cancelled = true;
      window.removeEventListener("ultron:studio-refresh", onStudioRefresh);
    };
  }, [refreshData]);

  const hasActiveJob = jobs.some((j) => ACTIVE_STATES.has(j.status));
  useEffect(() => {
    if (!hasActiveJob) return;
    const tick = () => {
      if (typeof document !== "undefined" && document.hidden) return;
      void refreshData();
    };
    const timer = setInterval(tick, 4000);
    const onVis = () => {
      if (!document.hidden) void refreshData();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [hasActiveJob, refreshData]);

  const deletableJobs = jobs.filter((j) => !ACTIVE_STATES.has(j.status));
  const toggleSelectJob = (jobId: string) => {
    setSelectedJobIds((prev) =>
      prev.includes(jobId) ? prev.filter((id) => id !== jobId) : [...prev, jobId]
    );
  };

  const confirmDeleteJobs = async () => {
    if (!deleteDialogIds || deleteDialogIds.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/production", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jobIds: deleteDialogIds,
          deleteDriveDrafts,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to delete production history.");
      }
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs as ProductionJob[]);
      }
      setSelectedJobIds((prev) =>
        prev.filter((id) => !deleteDialogIds.includes(id))
      );
      setDeleteDialogIds(null);
      setDeleteDriveDrafts(false);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to delete production history."
      );
    } finally {
      setBusy(false);
    }
  };

  const postPublishingAction = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/publishing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Publishing action failed.");
      }
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs as ProductionJob[]);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Publishing action failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const acknowledgeNotification = async (id: string) => {
    try {
      const res = await fetch("/api/youtube-studio/notifications", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "acknowledge", id }),
      });
      if (res.ok) {
        const data = await res.json();
        setNotifications(data.notifications || []);
      }
    } catch {
      // ignore
    }
  };

  const postAction = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/production", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Production action failed.");
      }
      if (Array.isArray(data.jobs)) {
        setJobs(data.jobs as ProductionJob[]);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Production action failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const postDriveAction = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/drive", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Google Drive action failed.");
      }
      await refreshData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Google Drive action failed."
      );
    } finally {
      setBusy(false);
    }
  };

  const openGooglePicker = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/youtube-studio/drive?picker=1", {
        cache: "no-store",
      });
      const data = (await res.json()) as {
        pickerToken?: string | null;
        pickerApiKey?: string | null;
        error?: string;
      };
      if (!res.ok || !data.pickerToken) {
        throw new Error(data.error || "Authorize Google Drive first.");
      }
      if (!data.pickerApiKey) {
        throw new Error(
          "Google Picker API key (NEXT_PUBLIC_GOOGLE_PICKER_API_KEY) is not configured. Use 'Create / Verify ULTRON Studio Folder' instead."
        );
      }
      const win = window as unknown as {
        gapi?: {
          load: (lib: string, cb: () => void) => void;
        };
        google?: {
          picker?: {
            PickerBuilder: new () => {
              addView: (v: unknown) => unknown;
              setOAuthToken: (t: string) => unknown;
              setDeveloperKey: (k: string) => unknown;
              setCallback: (cb: (d: { action?: string; docs?: Array<{ id: string }> }) => void) => unknown;
              build: () => { setVisible: (v: boolean) => void };
            };
            DocsView: new (id?: unknown) => {
              setIncludeFolders: (b: boolean) => unknown;
              setSelectFolderEnabled: (b: boolean) => unknown;
            };
            ViewId: { FOLDERS: unknown };
            Action: { PICKED: string };
          };
        };
      };

      await new Promise<void>((resolve, reject) => {
        if (win.gapi) {
          resolve();
          return;
        }
        const script = document.createElement("script");
        script.src = "https://apis.google.com/js/api.js";
        script.onload = () => resolve();
        script.onerror = () =>
          reject(new Error("Failed to load Google Picker script."));
        document.body.appendChild(script);
      });

      win.gapi?.load("picker", () => {
        const pickerNs = win.google?.picker;
        if (!pickerNs) {
          setError("Google Picker failed to initialize.");
          setBusy(false);
          return;
        }
        const view = new pickerNs.DocsView(pickerNs.ViewId.FOLDERS);
        view.setIncludeFolders(true);
        view.setSelectFolderEnabled(true);
        const builder = new pickerNs.PickerBuilder();
        builder.addView(view);
        builder.setOAuthToken(data.pickerToken!);
        builder.setDeveloperKey(data.pickerApiKey!);
        builder.setCallback((picked) => {
          if (picked.action === pickerNs.Action.PICKED && picked.docs?.[0]?.id) {
            void postDriveAction({
              action: "select_folder",
              folderId: picked.docs[0].id,
            });
          } else {
            setBusy(false);
          }
        });
        builder.build().setVisible(true);
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to open Google Picker."
      );
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4 rounded-2xl border border-[#ff3046]/25 bg-[#07080f] p-4 font-mono">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3">
        <div>
          <h2 className="text-sm font-bold text-white flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-[#ff3046]" />
            <span>AUTONOMOUS VIDEO PRODUCTION ENGINE — PHASE 3</span>
          </h2>
          <p className="text-[11px] text-zinc-400 mt-0.5">
            Local procedural 3D/HUD visuals, Kokoro/Piper narration, SRT subtitles &amp; FFmpeg CPU-friendly rendering (no public auto-upload)
          </p>
        </div>

        <button
          type="button"
          onClick={() => void refreshData()}
          className="rounded-full border border-white/15 bg-black/50 px-3 py-1 text-xs text-zinc-300 hover:text-white cursor-pointer"
        >
          Sync Approved Ideas
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Persistent Completion Notifications */}
      {notifications.some((n) => n.status === "review_required") && (
        <div className="rounded-xl border border-emerald-400/35 bg-emerald-400/10 p-3 space-y-2 text-xs">
          <div className="font-semibold text-emerald-200 flex items-center gap-1.5">
            <Bell className="h-3.5 w-3.5" />
            <span>Completed Videos Awaiting Review</span>
          </div>
          {notifications
            .filter((n) => n.status === "review_required")
            .map((n) => (
              <div
                key={n.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-black/40 px-2.5 py-1.5"
              >
                <div className="text-zinc-200">
                  <span className="font-semibold">{n.videoTitle}</span> —{" "}
                  <span className="text-zinc-400">{n.summary}</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExpandedJobId(n.jobId)}
                    className="rounded border border-[#00e5ff]/40 bg-[#00e5ff]/15 px-2 py-0.5 text-[10px] text-[#00e5ff] cursor-pointer"
                  >
                    Open Review
                  </button>
                  <button
                    type="button"
                    onClick={() => void acknowledgeNotification(n.id)}
                    className="rounded border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-300 cursor-pointer"
                  >
                    Acknowledge
                  </button>
                </div>
              </div>
            ))}
        </div>
      )}

      {/* Cloud Worker, Google Drive & YouTube Publishing Status */}
      {cloudStatus && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
          <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                <Cloud className="h-3.5 w-3.5 text-[#00e5ff]" />
                <span>
                  Worker:{" "}
                  {cloudStatus.workerMode === "github_actions"
                    ? "GitHub Actions (ubuntu-latest)"
                    : "Local Linux Host"}
                </span>
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] ${
                  cloudStatus.configured
                    ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                    : "border-amber-400/40 bg-amber-400/10 text-amber-300"
                }`}
              >
                {cloudStatus.configured ? "Ready" : "Not Configured"}
              </span>
            </div>
            {cloudStatus.reason && (
              <p className="text-[11px] text-amber-300/90">
                {cloudStatus.reason}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 text-[#00e5ff]" />
                <span>Google Drive (ULTRON Studio)</span>
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] ${
                  cloudStatus.drive.folderVerified
                    ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                    : "border-amber-400/40 bg-amber-400/10 text-amber-300"
                }`}
              >
                {cloudStatus.drive.folderVerified
                  ? "Folder Verified"
                  : cloudStatus.drive.hasDriveScope
                    ? "Select Folder"
                    : "Connect Drive"}
              </span>
            </div>

            {cloudStatus.drive.driveConnected && (
              <div className="text-[11px] text-zinc-400">
                Drive Account:{" "}
                <span className="text-zinc-200">
                  {cloudStatus.drive.driveEmail || "Connected (drive.file only)"}
                </span>
              </div>
            )}

            {cloudStatus.drive.config && (
              <div className="text-[11px] text-zinc-300 flex items-center gap-1.5">
                <FolderCheck className="h-3.5 w-3.5 text-emerald-400" />
                <span>
                  Selected: {cloudStatus.drive.config.parentFolderName}
                </span>
              </div>
            )}

            <div className="flex flex-wrap gap-2">
              {!cloudStatus.drive.hasDriveScope ? (
                <a
                  href={cloudStatus.drive.authorizeUrl}
                  className="rounded-lg border border-amber-400/40 bg-amber-400/15 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-400/25"
                >
                  Connect Google Drive (drive.file)
                </a>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void postDriveAction({ action: "create_default" })
                    }
                    className="rounded-lg border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2.5 py-1 text-[11px] text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer disabled:opacity-40"
                  >
                    {cloudStatus.drive.folderVerified
                      ? "Re-verify ULTRON Studio"
                      : "Create / Verify ULTRON Studio"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void openGooglePicker()}
                    className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] text-zinc-200 hover:bg-white/10 cursor-pointer disabled:opacity-40"
                  >
                    Google Picker
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void postDriveAction({ action: "disconnect" })
                    }
                    className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-2.5 py-1 text-[11px] text-rose-300 cursor-pointer disabled:opacity-40"
                  >
                    Disconnect Google Drive
                  </button>
                </>
              )}
            </div>
          </div>

          {/* YouTube Publishing OAuth Status */}
          {cloudStatus.youtubePublishing && (
            <div className="rounded-xl border border-white/10 bg-black/40 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-zinc-200 flex items-center gap-1.5">
                  <Clapperboard className="h-3.5 w-3.5 text-[#ff3046]" />
                  <span>YouTube Publishing OAuth</span>
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] ${
                    uploadOAuthError
                      ? "border-rose-400/40 bg-rose-400/10 text-rose-300"
                      : cloudStatus.youtubePublishing.status === "connected"
                        ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                        : "border-amber-400/40 bg-amber-400/10 text-amber-300"
                  }`}
                >
                  {uploadOAuthError
                    ? "Authorization Failed"
                    : cloudStatus.youtubePublishing.status === "connected"
                      ? "Connected"
                      : cloudStatus.youtubePublishing.status === "not_connected"
                        ? "Not Connected"
                        : "Authorization Required"}
                </span>
              </div>

              {cloudStatus.youtubePublishing.email && (
                <div className="text-[11px] text-zinc-400">
                  Account:{" "}
                  <span className="text-zinc-200">
                    {cloudStatus.youtubePublishing.email}
                  </span>
                </div>
              )}

              <p className="text-[11px] text-zinc-400">
                {uploadOAuthError
                  ? `OAuth error: ${uploadOAuthError}`
                  : cloudStatus.youtubePublishing.message}
              </p>

              {(!cloudStatus.youtubePublishing.hasUploadScope ||
                uploadOAuthError) && (
                <a
                  href={cloudStatus.youtubePublishing.authorizeUrl}
                  className="inline-block rounded-lg border border-amber-400/40 bg-amber-400/15 px-2.5 py-1 text-[11px] text-amber-200 hover:bg-amber-400/25"
                >
                  Connect YouTube Publishing
                </a>
              )}
            </div>
          )}
        </div>
      )}

      {/* Approved Ideas Ready for Production */}
      <div className="space-y-2">
        <div className="text-[11px] uppercase text-zinc-400">
          Approved Ideas Ready for Production ({approvedIdeas.length})
        </div>
        {approvedIdeas.length === 0 ? (
          <p className="text-xs text-zinc-500">
            No approved ideas yet. Approve an idea in Phase 2 Content Ideas above to unlock production.
          </p>
        ) : (
          <div className="space-y-2">
            {approvedIdeas.map((idea) => {
              const isPortraitShort =
                idea.format === "3d_animated_short" ||
                idea.productionBrief.targetAspectRatio === "9:16";
              const defaultPreset: RenderPresetId = isPortraitShort
                ? "final_shorts_1080x1920"
                : presetByIdea[idea.id] || "final_landscape_1920x1080";
              const captionMode: CaptionMode =
                captionModeByIdea[idea.id] || defaultCaptionMode;
              const selectedLanguage: ContentLanguage =
                languageByIdea[idea.id] || defaultLanguage;
              const isRunning = jobs.some(
                (j) => j.ideaId === idea.id && ACTIVE_STATES.has(j.status)
              );
  return (
                <div
                  key={idea.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/40 p-3 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-white truncate">
                      {idea.title}
                    </div>
                    <div className="text-[11px] text-zinc-400">
                      {idea.format} &bull; {isPortraitShort ? "9:16 (1080×1920)" : idea.productionBrief.targetAspectRatio}{" "}
                      &bull; {idea.suggestedDurationSeconds}s
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Video Language"
                      value={selectedLanguage}
                      onChange={(e) => {
                        const lang = e.target.value as ContentLanguage;
                        setDefaultLanguage(lang);
                        if (typeof window !== "undefined") {
                          window.localStorage.setItem(
                            "ultron_studio_video_language",
                            lang
                          );
                        }
                        setLanguageByIdea((prev) => ({
                          ...prev,
                          [idea.id]: lang,
                        }));
                      }}
                      className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1 text-[11px] text-zinc-200"
                    >
                      <option value="english">Language: English</option>
                      <option value="hindi">Language: Hindi</option>
                      <option value="hinglish">Language: Hinglish</option>
                    </select>
                    <select
                      aria-label="Caption Mode"
                      value={captionMode}
                      onChange={(e) => {
                        const mode = e.target.value as CaptionMode;
                        setDefaultCaptionMode(mode);
                        if (typeof window !== "undefined") {
                          window.localStorage.setItem(
                            "ultron_studio_caption_mode",
                            mode
                          );
                        }
                        setCaptionModeByIdea((prev) => ({
                          ...prev,
                          [idea.id]: mode,
                        }));
                      }}
                      className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1 text-[11px] text-zinc-200"
                    >
                      <option value="word_by_word">
                        Word-by-word captions (Default)
                      </option>
                      <option value="none">No captions</option>
                    </select>
                    <select
                      value={defaultPreset}
                      disabled={isPortraitShort}
                      onChange={(e) =>
                        setPresetByIdea((prev) => ({
                          ...prev,
                          [idea.id]: e.target.value as RenderPresetId,
                        }))
                      }
                      className="rounded-lg border border-white/15 bg-[#090910] px-2 py-1 text-[11px] text-zinc-200 disabled:opacity-80"
                    >
                      {isPortraitShort ? (
                        <option value="final_shorts_1080x1920">
                          Shorts Portrait (1080×1920, 30 FPS)
                        </option>
                      ) : (
                        <>
                          <option value="final_landscape_1920x1080">
                            Final Landscape (1920×1080, 30 FPS)
                          </option>
                          <option value="low_mem_720p">Low-Memory HD (720p)</option>
                          <option value="preview_480p">Preview (480p CPU-Friendly)</option>
                        </>
                      )}
                    </select>
                    <button
                      type="button"
                      disabled={busy || isRunning}
                      onClick={() =>
                        void postAction({
                          action: "start",
                          ideaId: idea.id,
                          preset: defaultPreset,
                          captionMode,
                          languageOverride: selectedLanguage,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#ff3046]/50 bg-[#ff3046]/15 px-3 py-1 text-[11px] font-semibold text-rose-200 hover:bg-[#ff3046]/25 cursor-pointer disabled:opacity-40"
                    >
                      <Play className="h-3 w-3" />
                      <span>{isRunning ? "In Progress" : "Start Production"}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Production Jobs Queue & Draft Preview */}
      <div className="space-y-3 pt-2 border-t border-white/10">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] uppercase text-zinc-400">
            Production Jobs ({jobs.length})
          </div>
          {deletableJobs.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() =>
                  setSelectedJobIds((prev) =>
                    prev.length === deletableJobs.length
                      ? []
                      : deletableJobs.map((j) => j.id)
                  )
                }
                className="rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-zinc-300 hover:text-white cursor-pointer"
              >
                {selectedJobIds.length === deletableJobs.length
                  ? "Clear Selection"
                  : "Select Deletable"}
              </button>
              {selectedJobIds.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDeleteDialogIds(selectedJobIds)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-500/45 bg-rose-500/15 px-2.5 py-1 text-rose-200 hover:bg-rose-500/25 cursor-pointer disabled:opacity-40"
                >
                  <Trash2 className="h-3 w-3" />
                  <span>Delete Selected ({selectedJobIds.length})</span>
                </button>
              )}
            </div>
          )}
        </div>
        {jobs.length === 0 ? (
          <p className="text-xs text-zinc-500">No production jobs started yet.</p>
        ) : (
          jobs.map((job) => {
            const isActive = ACTIVE_STATES.has(job.status);
            const isExpanded = expandedJobId === job.id;
            const isSelected = selectedJobIds.includes(job.id);
  return (
              <div
                key={job.id}
                className="rounded-xl border border-white/10 bg-black/50 p-3.5 text-xs space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-white flex items-center gap-2">
                      {!isActive && (
                        <input
                          type="checkbox"
                          aria-label={`Select ${job.ideaTitle}`}
                          checked={isSelected}
                          onChange={() => toggleSelectJob(job.id)}
                          className="h-3.5 w-3.5 accent-[#ff3046] cursor-pointer"
                        />
                      )}
                      {isActive && <Loader2 className="h-3.5 w-3.5 animate-spin text-[#00e5ff]" />}
                      {job.status === "READY_FOR_REVIEW" && (
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                      {job.status === "FAILED" && (
                        <AlertTriangle className="h-3.5 w-3.5 text-rose-400" />
                      )}
                      <span>{job.ideaTitle}</span>
                    </div>
                    <div className="text-[11px] text-zinc-400 mt-0.5 flex flex-wrap items-center gap-2">
                      <span>
                        ID: {job.id} &bull; {job.format} ({job.aspectRatio}) &bull;{" "}
                        {job.status} ({job.progressPct}%) &bull; {job.currentStageLabel}
                        {job.workerMode && ` • ${job.workerMode}`}
                        {job.attemptNumber && ` • Attempt #${job.attemptNumber}`}
                        {job.githubRunId && ` • Run ${job.githubRunId}`}
                        {job.narrationProviderUsed &&
                          ` • Voice: ${job.narrationProviderUsed}`}
                      </span>
                      {job.narrationLanguage && (
                        <span className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          <Globe2 className="h-3 w-3 text-[#00e5ff]" />
                          <span>{job.narrationLanguage}</span>
                        </span>
                      )}
                      {job.soundDesignPlan?.enabled && (
                        <span className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          <Music2 className="h-3 w-3 text-amber-300" />
                          <span>{job.soundDesignPlan.ambientBed}</span>
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 rounded border border-white/15 bg-white/5 px-1.5 py-0.5 text-[10px] text-zinc-300">
                        {job.captionMode === "none" ? "No captions" : "Word-by-word captions"}
                      </span>
                      {job.qualityReport?.status && (
                        <span
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${
                            job.qualityReport.status === "PASSED"
                              ? "border-emerald-400/40 bg-emerald-400/10 text-emerald-300"
                              : job.qualityReport.status === "PASSED_WITH_WARNINGS"
                                ? "border-amber-400/40 bg-amber-400/10 text-amber-300"
                                : "border-rose-400/40 bg-rose-400/10 text-rose-300"
                          }`}
                        >
                          QA: {job.qualityReport.status}
                        </span>
                      )}
                    </div>
                    {job.languageSelectionReason && (
                      <div className="text-[10px] text-zinc-500 mt-0.5">
                        Language rationale: {job.languageSelectionReason}
                      </div>
                    )}
                    <div className="text-[10px] text-zinc-500 mt-0.5">
                      Created: {new Date(job.createdAt).toLocaleString()}
                      {job.lastHeartbeatAt &&
                        ` • Last Heartbeat: ${new Date(job.lastHeartbeatAt).toLocaleString()}`}
                      {job.driveArtifacts &&
                        job.driveArtifacts.length > 0 &&
                        ` • Drive Artifacts: ${job.driveArtifacts.length}`}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5">
                    {isActive && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          void postAction({ action: "cancel", jobId: job.id })
                        }
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-400/40 bg-rose-400/10 px-2.5 py-1 text-[11px] text-rose-300 cursor-pointer"
                      >
                        <Square className="h-3 w-3" />
                        <span>Cancel</span>
                      </button>
                    )}
                    {(job.status === "FAILED" ||
                      job.status === "CANCELLED" ||
                      job.status === "PAUSED") &&
                      job.retryCount < job.maxRetries && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void postAction({ action: "retry", jobId: job.id })
                          }
                          className="inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-400/10 px-2.5 py-1 text-[11px] text-amber-200 cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" />
                          <span>
                            Retry ({job.retryCount}/{job.maxRetries})
                          </span>
                        </button>
                      )}
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedJobId(isExpanded ? null : job.id)
                      }
                      className={`rounded-lg border px-2.5 py-1 text-[11px] cursor-pointer ${
                        job.status === "READY_FOR_REVIEW" ||
                        job.status === "AWAITING_PUBLISH_APPROVAL"
                          ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-200 hover:bg-emerald-400/25"
                          : "border-white/15 bg-white/5 text-zinc-300 hover:text-white"
                      }`}
                    >
                      {isExpanded
                        ? "Hide Details"
                        : job.status === "READY_FOR_REVIEW" ||
                            job.status === "AWAITING_PUBLISH_APPROVAL"
                          ? "Review & Approve for YouTube Publishing"
                          : "Inspect Draft"}
                    </button>
                    {!isActive && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setDeleteDialogIds([job.id])}
                        title="Delete from production history"
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20 cursor-pointer disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>Delete</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Progress Bar */}
                <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                  <div
                    className={`h-full transition-all ${
                      job.status === "FAILED"
                        ? "bg-rose-500"
                        : job.status === "READY_FOR_REVIEW"
                          ? "bg-emerald-400"
                          : "bg-[#00e5ff]"
                    }`}
                    style={{ width: `${job.progressPct}%` }}
                  />
                </div>

                {job.error && (
                  <div className="text-[11px] text-rose-300">{job.error}</div>
                )}

                {isExpanded && (
                  <div className="space-y-3 pt-2 border-t border-white/10">
                    {/* Video Player & Download */}
                    {job.videoRef && (
                      <div className="space-y-2">
                        <video
                          controls
                          className="max-h-80 w-full rounded-xl border border-white/15 bg-black"
                          src={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                            job.id
                          )}&file=${encodeURIComponent(job.videoRef)}`}
                        />
                        <div className="flex flex-wrap gap-2">
                          <a
                            href={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                              job.id
                            )}&file=${encodeURIComponent(
                              job.videoRef
                            )}&download=1`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3 py-1 text-[11px] text-[#00e5ff]"
                          >
                            <Download className="h-3.5 w-3.5" />
                            <span>Download MP4 Draft</span>
                          </a>
                          {job.subtitleRef && (
                            <a
                              href={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                                job.id
                              )}&file=${encodeURIComponent(
                                job.subtitleRef
                              )}&download=1`}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1 text-[11px] text-zinc-200"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>Download Subtitles (.srt)</span>
                            </a>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Storyboard & Scene Previews */}
                    {job.script && job.script.scenes.length > 0 && (
                      <div className="rounded-lg border border-white/10 bg-[#090910] p-3 text-[11px] space-y-2">
                        <div className="font-semibold text-zinc-200">
                          Storytelling Storyboard ({job.script.scenes.length} scenes)
                        </div>
                        <div className="space-y-1.5">
                          {job.script.scenes.map((sc) => (
                            <div
                              key={sc.index}
                              className="rounded border border-white/10 bg-black/40 p-2 space-y-0.5"
                            >
                              <div className="font-semibold text-zinc-100">
                                Scene {sc.index}: {sc.title} ({sc.durationSeconds}s)
                                {sc.environmentSetting && ` • ${sc.environmentSetting}`}
                                {sc.characterAction && ` • ${sc.characterAction}`}
                                {sc.cameraMovement && ` • ${sc.cameraMovement}`}
                              </div>
                              <div className="text-zinc-300">
                                Narration: {sc.narrationText}
                              </div>
                              <div className="text-zinc-400">
                                Subtitle: {sc.subtitleText}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Quality Report */}
                    {job.qualityReport && (
                      <div className="rounded-lg border border-white/10 bg-[#090910] p-3 text-[11px] space-y-1.5">
                        <div className="font-semibold text-zinc-200">
                          Quality Control Report:{" "}
                          <span
                            className={
                              job.qualityReport.overallPassed
                                ? "text-emerald-300"
                                : "text-rose-300"
                            }
                          >
                            {job.qualityReport.overallPassed ? "PASSED" : "FAILED"}
                            {typeof job.qualityReport.qualityScore === "number"
                              ? ` (${job.qualityReport.qualityScore}/100)`
                              : ""}
                          </span>
                        </div>
                        {job.qualityReport.checks.map((chk) => (
                          <div key={chk.name} className="text-zinc-300">
                            <span className="uppercase text-[10px] mr-2 text-zinc-400">
                              [{chk.status}]
                            </span>
                            {chk.detail}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Script & Scenes */}
                    {job.script && (
                      <div className="space-y-2">
                        <div className="text-[11px] text-zinc-400">
                          Storyboard &amp; Narration ({job.script.scenes.length} scenes, ~
                          {job.script.totalEstimatedSeconds}s)
                        </div>
                        {job.script.scenes.map((sc) => (
                          <div
                            key={sc.index}
                            className="rounded-lg border border-white/10 bg-[#090910] p-2.5 text-[11px] space-y-1"
                          >
                            <div className="font-semibold text-zinc-200">
                              Scene {sc.index}: {sc.title} ({sc.durationSeconds}s &bull;{" "}
                              {sc.cameraDirection})
                            </div>
                            <div className="text-zinc-300">{sc.narrationText}</div>
                            {sc.audioAssetRef && (
                              <audio
                                controls
                                className="h-8 w-full mt-1"
                                src={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
                                  job.id
                                )}&file=${encodeURIComponent(sc.audioAssetRef)}`}
                              />
                            )}
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Review, Metadata Editor & Publishing Console */}
                    {(job.status === "READY_FOR_REVIEW" ||
                      job.status === "AWAITING_PUBLISH_APPROVAL" ||
                      job.status === "APPROVED" ||
                      job.status === "UPLOADING_TO_YOUTUBE" ||
                      job.status === "PUBLISHED" ||
                      job.status === "PUBLISH_FAILED") && (
                      <YouTubePublishingReview
                        job={job}
                        busy={busy}
                        youtubeUploadAuthorized={Boolean(
                          cloudStatus?.youtubePublishing?.hasUploadScope
                        )}
                        youtubeAuthorizeUrl={
                          cloudStatus?.youtubePublishing?.authorizeUrl ||
                          "/api/auth/google?upload=1&next=/studio"
                        }
                        onAction={postPublishingAction}
                      />
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Published Video History */}
      {jobs.some((j) => j.status === "PUBLISHED" && j.publishing?.youtubeUrl) && (
        <div className="space-y-2 border-t border-white/10 pt-3">
          <div className="text-[11px] uppercase text-zinc-400">
            Published Video History
          </div>
          <div className="space-y-1.5">
            {jobs
              .filter((j) => j.status === "PUBLISHED" && j.publishing?.youtubeUrl)
              .map((j) => (
                <div
                  key={`pub-${j.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/5 px-3 py-2 text-xs"
                >
                  <span className="text-zinc-200 font-semibold">
                    {j.publishing?.approvedMetadataSnapshot?.title || j.ideaTitle}
                  </span>
                  <a
                    href={j.publishing!.youtubeUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#00e5ff] underline text-[11px]"
                  >
                    <span>{j.publishing!.youtubeUrl}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              ))}
          </div>
        </div>
      )}

      {deleteDialogIds && deleteDialogIds.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-rose-500/40 bg-[#080912] p-5 text-xs space-y-4 shadow-[0_0_40px_rgba(255,48,70,0.2)]">
            <h3 className="text-sm font-bold text-white">
              Delete {deleteDialogIds.length} Production History{" "}
              {deleteDialogIds.length === 1 ? "Entry" : "Entries"}?
            </h3>
            <p className="text-zinc-300 leading-relaxed">
              This removes the selected completed/failed items from your visible
              production history and clears their review notifications. Permanent
              configuration, OAuth tokens, budget records, and published YouTube
              videos are never touched.
            </p>
            <label className="flex items-start gap-2 rounded-xl border border-white/10 bg-black/50 p-3 text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={deleteDriveDrafts}
                onChange={(e) => setDeleteDriveDrafts(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 accent-[#ff3046]"
              />
              <span>
                Also move unpublished Google Drive draft artifacts to Trash
                (published videos&apos; Drive files remain untouched).
              </span>
            </label>
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDeleteDialogIds(null);
                  setDeleteDriveDrafts(false);
                }}
                className="rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-zinc-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void confirmDeleteJobs()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 font-semibold text-white hover:bg-rose-500 cursor-pointer disabled:opacity-50"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Confirm Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

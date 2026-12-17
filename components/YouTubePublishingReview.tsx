"use client";

import { useState } from "react";
import { CheckCircle2, ExternalLink, Send, ShieldCheck } from "lucide-react";
import type {
  ProductionJob,
  YouTubeMetadataPackage,
} from "@/lib/server/youtube-studio/production/types";

export function YouTubePublishingReview(props: {
  job: ProductionJob;
  busy: boolean;
  youtubeUploadAuthorized?: boolean;
  youtubeAuthorizeUrl?: string;
  onAction: (payload: Record<string, unknown>) => Promise<void>;
}) {
  const {
    job,
    busy,
    youtubeUploadAuthorized = false,
    youtubeAuthorizeUrl = "/api/auth/google?upload=1&next=/studio",
    onAction,
  } = props;
  const pkg = job.metadataPackage;

  const [title, setTitle] = useState(pkg?.title || job.ideaTitle);
  const [description, setDescription] = useState(pkg?.description || "");
  const [hashtagsText, setHashtagsText] = useState(
    (pkg?.hashtags || []).join(" ")
  );
  const [tagsText, setTagsText] = useState((pkg?.tags || []).join(", "));
  const [categoryId, setCategoryId] = useState(pkg?.categoryId || "28");
  const [playlist, setPlaylist] = useState(pkg?.suggestedPlaylist || "");
  const [privacyStatus, setPrivacyStatus] = useState<
    "private" | "unlisted" | "public"
  >(job.publishing?.privacyStatus || "private");
  const [scheduledAt, setScheduledAt] = useState(
    job.publishing?.scheduledPublishAt || ""
  );
  const [thumbnailApproved, setThumbnailApproved] = useState(
    Boolean(pkg?.thumbnailApproved)
  );

  if (!pkg) {
    return (
      <div className="rounded-xl border border-[#00e5ff]/25 bg-[#090912] p-3 text-xs flex items-center justify-between gap-3">
        <span className="text-zinc-300">
          Generate automated YouTube metadata &amp; publishing package to begin review.
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void onAction({ action: "generate_metadata", jobId: job.id })
          }
          className="rounded-lg border border-[#00e5ff]/40 bg-[#00e5ff]/15 px-3 py-1.5 text-[11px] text-[#00e5ff] cursor-pointer disabled:opacity-40"
        >
          Prepare Publishing Package
        </button>
      </div>
    );
  }

  const handleSaveMetadata = async () => {
    const patch: Partial<YouTubeMetadataPackage> = {
      title: title.trim(),
      description: description.trim(),
      hashtags: hashtagsText
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean),
      tags: tagsText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      categoryId: categoryId.trim() || "28",
      suggestedPlaylist: playlist.trim() || null,
      thumbnailApproved,
    };
    await onAction({
      action: "update_metadata",
      jobId: job.id,
      patch,
    });
  };

  return (
    <div className="rounded-xl border border-white/15 bg-[#090912] p-3.5 space-y-3 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2">
        <div className="font-semibold text-white flex items-center gap-1.5">
          <ShieldCheck className="h-4 w-4 text-[#00e5ff]" />
          <span>Publishing Review &amp; Approval (Metadata v{pkg.version})</span>
        </div>
        <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-300">
          {job.status}
        </span>
      </div>

      {job.status === "PUBLISHED" && job.publishing?.youtubeUrl && (
        <div className="rounded-lg border border-emerald-400/40 bg-emerald-400/10 p-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="text-emerald-200 flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4" />
            <span>
              Published ({job.publishing.privacyStatus}) — ID:{" "}
              {job.publishing.youtubeVideoId}
            </span>
          </div>
          <a
            href={job.publishing.youtubeUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-[#00e5ff] underline"
          >
            <span>Open on YouTube</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      )}

      {job.publishing?.lastError && (
        <div className="rounded-lg border border-rose-400/40 bg-rose-400/10 p-2 text-rose-200">
          Publish error (approved privacy preserved as{" "}
          <strong>{job.publishing.privacyStatus}</strong>):{" "}
          {job.publishing.lastError}
        </div>
      )}

      {/* Thumbnail Review */}
      {pkg.thumbnailRef && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-white/10 bg-black/40 p-2.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/youtube-studio/production/artifact?jobId=${encodeURIComponent(
              job.id
            )}&file=${encodeURIComponent(pkg.thumbnailRef)}`}
            alt="Generated thumbnail draft"
            className="h-20 w-36 rounded border border-white/15 object-cover"
          />
          <label className="flex items-center gap-2 text-zinc-200 cursor-pointer">
            <input
              type="checkbox"
              checked={thumbnailApproved}
              onChange={(e) => setThumbnailApproved(e.target.checked)}
            />
            <span>
              Approve generated thumbnail (thumbnails are never auto-approved)
            </span>
          </label>
        </div>
      )}

      {/* Alternative Title Suggestions */}
      {pkg.alternativeTitles.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-zinc-400">Alt titles:</span>
          {pkg.alternativeTitles.map((alt) => (
            <button
              key={alt}
              type="button"
              onClick={() => setTitle(alt)}
              className="rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-zinc-300 hover:text-white cursor-pointer"
            >
              {alt}
            </button>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        <label className="space-y-1">
          <span className="text-zinc-400">YouTube Title (max 100)</span>
          <input
            type="text"
            maxLength={100}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-zinc-100"
          />
        </label>
        <label className="space-y-1">
          <span className="text-zinc-400">Suggested Playlist / Category</span>
          <div className="flex gap-2">
            <input
              type="text"
              value={playlist}
              onChange={(e) => setPlaylist(e.target.value)}
              placeholder="Playlist"
              className="flex-1 rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-zinc-100"
            />
            <input
              type="text"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              placeholder="Cat ID"
              className="w-16 rounded-lg border border-white/15 bg-black/60 px-2 py-1.5 text-zinc-100"
            />
          </div>
        </label>
      </div>

      <label className="block space-y-1">
        <span className="text-zinc-400">Description</span>
        <textarea
          rows={3}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="w-full rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-zinc-100"
        />
      </label>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        <label className="space-y-1">
          <span className="text-zinc-400">Hashtags</span>
          <input
            type="text"
            value={hashtagsText}
            onChange={(e) => setHashtagsText(e.target.value)}
            className="w-full rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-zinc-100"
          />
        </label>
        <label className="space-y-1">
          <span className="text-zinc-400">Tags (comma-separated)</span>
          <input
            type="text"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            className="w-full rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-zinc-100"
          />
        </label>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        <label className="space-y-1">
          <span className="text-zinc-400">Privacy Status</span>
          <select
            value={privacyStatus}
            onChange={(e) =>
              setPrivacyStatus(
                e.target.value as "private" | "unlisted" | "public"
              )
            }
            className="w-full rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-zinc-100"
          >
            <option value="private">Private (default safe)</option>
            <option value="unlisted">Unlisted</option>
            <option value="public">Public</option>
          </select>
        </label>
        <label className="space-y-1">
          <span className="text-zinc-400">
            Schedule Publish (ISO, private only)
          </span>
          <input
            type="text"
            value={scheduledAt}
            onChange={(e) => setScheduledAt(e.target.value)}
            placeholder="2026-12-20T14:00:00Z (optional)"
            className="w-full rounded-lg border border-white/15 bg-black/60 px-2.5 py-1.5 text-zinc-100"
          />
        </label>
      </div>

      {job.status !== "PUBLISHED" && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveMetadata()}
            className="rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-zinc-100 hover:bg-white/15 cursor-pointer disabled:opacity-40"
          >
            Save Metadata
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void onAction({
                action: "approve",
                jobId: job.id,
                metadataVersion: pkg.version,
                privacyStatus,
                scheduledPublishAt: scheduledAt.trim() || null,
                thumbnailApproved,
              })
            }
            className="rounded-lg border border-amber-400/40 bg-amber-400/15 px-3 py-1.5 text-amber-200 hover:bg-amber-400/25 cursor-pointer disabled:opacity-40"
          >
            Approve v{pkg.version} for Publishing
          </button>

          {(job.status === "APPROVED" || job.status === "PUBLISH_FAILED") &&
            job.publishing?.approvedMetadataVersion === pkg.version && (
              youtubeUploadAuthorized ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void onAction({
                      action: "publish",
                      jobId: job.id,
                      metadataVersion: pkg.version,
                    })
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/50 bg-emerald-400/20 px-3 py-1.5 text-emerald-200 hover:bg-emerald-400/30 cursor-pointer disabled:opacity-40"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>Publish to YouTube</span>
                </button>
              ) : (
                <a
                  href={youtubeAuthorizeUrl}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/50 bg-amber-400/15 px-3 py-1.5 text-amber-200 hover:bg-amber-400/25"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>Connect YouTube Publishing</span>
                </a>
              )
            )}
        </div>
      )}
    </div>
  );
}

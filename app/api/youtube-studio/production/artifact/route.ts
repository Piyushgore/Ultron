import { promises as fs } from "node:fs";
import { NextResponse } from "next/server";
import { fetchDriveFileResponse } from "@/lib/server/youtube-studio/cloud/drive";
import { getValidDriveAccessToken } from "@/lib/server/youtube-studio/cloud/drive-oauth";
import {
  resolveSafeArtifactPath,
  validateSafeArtifactFilename,
  validateSafeJobId,
} from "@/lib/server/youtube-studio/production/storage";
import { getProductionJob } from "@/lib/server/youtube-studio/production/store";

function getMimeType(filename: string): string {
  if (filename.endsWith(".mp4")) return "video/mp4";
  if (filename.endsWith(".wav")) return "audio/wav";
  if (filename.endsWith(".png")) return "image/png";
  if (filename.endsWith(".srt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

export async function GET(request: Request) {
  try {
    const url = new URL(request.url);
    const jobId = url.searchParams.get("jobId") || "";
    const file = url.searchParams.get("file") || "";
    const download = url.searchParams.get("download") === "1";

    const safeJobId = validateSafeJobId(jobId);
    const safeFile = validateSafeArtifactFilename(file);
    const fullPath = resolveSafeArtifactPath(safeJobId, safeFile);
    const stat = await fs.stat(fullPath).catch(() => null);
    if (!stat || !stat.isFile()) {
      // Fall back to Google Drive artifact stream when produced on cloud worker
      const job = await getProductionJob(safeJobId);
      const driveMatch = job?.driveArtifacts?.find(
        (a) => a.filename === safeFile
      );
      if (driveMatch?.driveFileId) {
        const { accessToken } = await getValidDriveAccessToken();
        if (!accessToken) {
          return NextResponse.json(
            { error: "Google Drive session is not connected." },
            { status: 401 }
          );
        }
        const driveRes = await fetchDriveFileResponse({
          accessToken,
          fileId: driveMatch.driveFileId,
          rangeHeader: request.headers.get("range"),
        });
        if (!driveRes.ok && driveRes.status !== 206) {
          return NextResponse.json(
            { error: "Failed to stream artifact from Google Drive." },
            { status: driveRes.status }
          );
        }
        const respHeaders = new Headers({
          "Content-Type": getMimeType(safeFile),
          "Accept-Ranges": "bytes",
          "Cache-Control": "no-store",
        });
        if (download) {
          respHeaders.set(
            "Content-Disposition",
            `attachment; filename="${safeFile}"`
          );
        }
        const contentRange = driveRes.headers.get("content-range");
        if (contentRange) respHeaders.set("Content-Range", contentRange);
        const contentLength = driveRes.headers.get("content-length");
        if (contentLength) respHeaders.set("Content-Length", contentLength);

        return new Response(driveRes.body, {
          status: driveRes.status,
          headers: respHeaders,
        });
      }
      return NextResponse.json({ error: "Artifact not found." }, { status: 404 });
    }

    const mime = getMimeType(file);
    const rangeHeader = request.headers.get("range");
    const headers: Record<string, string> = {
      "Content-Type": mime,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
    };
    if (download) {
      headers["Content-Disposition"] = `attachment; filename="${file}"`;
    }

    if (rangeHeader && file.endsWith(".mp4")) {
      const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(stat.size - 1, Number(match[2])) : stat.size - 1;
        if (start >= 0 && start <= end && end < stat.size) {
          const handle = await fs.open(fullPath, "r");
          try {
            const len = end - start + 1;
            const buf = Buffer.alloc(len);
            await handle.read(buf, 0, len, start);
            return new Response(new Uint8Array(buf), {
              status: 206,
              headers: {
                ...headers,
                "Content-Range": `bytes ${start}-${end}/${stat.size}`,
                "Content-Length": String(len),
              },
            });
          } finally {
            await handle.close();
          }
        }
      }
    }

    const data = await fs.readFile(fullPath);
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        ...headers,
        "Content-Length": String(data.byteLength),
      },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : "Invalid artifact request.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

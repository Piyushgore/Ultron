import { promises as fs } from "node:fs";
import { NextResponse } from "next/server";
import { resolveSafeArtifactPath } from "@/lib/server/youtube-studio/production/storage";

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

    const fullPath = resolveSafeArtifactPath(jobId, file);
    const stat = await fs.stat(fullPath).catch(() => null);
    if (!stat || !stat.isFile()) {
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

import { NextResponse } from "next/server";
import { browsePublicWebForChat } from "@/lib/server/web-browser";

export async function POST(request: Request) {
  try {
    const body = await request.json().catch(() => ({}));
    const url = typeof body?.url === "string" ? body.url.trim() : "";
    const query = typeof body?.query === "string" ? body.query.trim() : "";

    if (!url && !query) {
      return NextResponse.json(
        { error: "Provide either 'url' or 'query'." },
        { status: 400 }
      );
    }

    const result = await browsePublicWebForChat({
      message: query || `Read and summarize ${url}`,
      url: url || null,
    });

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Cloud web browse failed.";
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}

import { NextResponse } from "next/server";
import { transcribeAudioWithGemini } from "@/lib/server/gemini";

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("audio");
    const langHint = String(formData.get("lang") || "auto");

    if (!file || !(file instanceof Blob)) {
      return NextResponse.json(
        { error: "Audio file is required." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    if (arrayBuffer.byteLength < 256) {
      return NextResponse.json({ transcript: "" });
    }

    const base64 = Buffer.from(arrayBuffer).toString("base64");
    const rawMime = file.type || "audio/webm";
    const mimeType = rawMime.split(";")[0].trim() || "audio/webm";

    const transcript = await transcribeAudioWithGemini({
      audioBase64: base64,
      mimeType,
      langHint,
    });

    return NextResponse.json({ transcript });
  } catch (error) {
    const msg =
      error instanceof Error ? error.message : "Audio transcription failed.";
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}

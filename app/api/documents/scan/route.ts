import { NextResponse } from "next/server";
import { scanUploadedDocument } from "@/lib/server/document-scanner";

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");

    if (!(file instanceof File)) {
      return NextResponse.json(
        { error: "Please attach a document file in the 'file' field." },
        { status: 400 }
      );
    }

    const arrayBuffer = await file.arrayBuffer();
    const result = await scanUploadedDocument({
      filename: file.name,
      mimeType: file.type || "application/octet-stream",
      bytes: Buffer.from(arrayBuffer),
    });

    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to scan document.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

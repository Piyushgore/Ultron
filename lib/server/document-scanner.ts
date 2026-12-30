import { execFile } from "node:child_process";
import zlib from "node:zlib";
import { GoogleGenAI } from "@google/genai";
import { getGeminiApiKey } from "@/lib/env";
import { GEMINI_FAST_MODEL, GEMINI_MODEL } from "@/lib/server/ai/gemini-provider";

export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_EXTRACTED_CHARS = 24_000;

export interface DocumentScanResult {
  filename: string;
  mimeType: string;
  sizeBytes: number;
  charCount: number;
  truncated: boolean;
  extractionMethod:
    | "utf8_text"
    | "docx_xml"
    | "pdftotext"
    | "gemini_multimodal";
  extractedText: string;
}

const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".csv",
  ".tsv",
  ".json",
  ".log",
  ".xml",
  ".yaml",
  ".yml",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".html",
  ".css",
  ".sql",
  ".env",
  ".ini",
  ".conf",
]);

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

function getExt(filename: string): string {
  const idx = filename.lastIndexOf(".");
  return idx >= 0 ? filename.slice(idx).toLowerCase() : "";
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

export function extractDocxXmlText(zipBuffer: Buffer): string {
  // Parse ZIP local file headers to locate word/document.xml without external deps
  let offset = 0;
  while (offset + 30 <= zipBuffer.length) {
    const sig = zipBuffer.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;

    const compression = zipBuffer.readUInt16LE(offset + 8);
    const compressedSize = zipBuffer.readUInt32LE(offset + 18);
    const fileNameLen = zipBuffer.readUInt16LE(offset + 26);
    const extraLen = zipBuffer.readUInt16LE(offset + 28);
    const nameStart = offset + 30;
    const dataStart = nameStart + fileNameLen + extraLen;
    if (dataStart + compressedSize > zipBuffer.length) break;

    const entryName = zipBuffer
      .subarray(nameStart, nameStart + fileNameLen)
      .toString("utf8");

    if (entryName === "word/document.xml") {
      const compressedData = zipBuffer.subarray(
        dataStart,
        dataStart + compressedSize
      );
      const xmlBuf =
        compression === 0
          ? compressedData
          : compression === 8
            ? zlib.inflateRawSync(compressedData)
            : null;
      if (!xmlBuf) {
        throw new Error("Unsupported DOCX compression method.");
      }
      const xml = xmlBuf.toString("utf8");
      const withBreaks = xml
        .replace(/<\/w:p>/g, "\n")
        .replace(/<w:tab\/>/g, "\t")
        .replace(/<w:br[^>]*\/>/g, "\n");
      const plain = decodeXmlEntities(withBreaks.replace(/<[^>]+>/g, ""))
        .replace(/\n{3,}/g, "\n\n")
        .trim();
      return plain;
    }

    offset = dataStart + compressedSize;
  }
  throw new Error("Could not locate word/document.xml inside DOCX archive.");
}

async function tryPdfToText(pdfBuffer: Buffer): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const child = execFile(
        "pdftotext",
        ["-", "-"],
        { maxBuffer: 5 * 1024 * 1024, timeout: 10_000 },
        (err, stdout) => {
          if (err || !stdout || !stdout.trim()) {
            resolve(null);
            return;
          }
          resolve(stdout.trim());
        }
      );
      child.stdin?.write(pdfBuffer);
      child.stdin?.end();
    } catch {
      resolve(null);
    }
  });
}

async function scanWithGeminiMultimodal(params: {
  bytes: Buffer;
  mimeType: string;
  filename: string;
}): Promise<string> {
  const apiKey = getGeminiApiKey();
  if (!apiKey) {
    throw new Error(
      "Document scanning for PDF/images requires GEMINI_API_KEY (or pdftotext for PDFs)."
    );
  }
  const ai = new GoogleGenAI({ apiKey });
  const b64 = params.bytes.toString("base64");
  const prompt = `Extract and transcribe all readable text, headings, tables, numbers, and key details from this uploaded document (${params.filename}). Preserve structure cleanly without inventing information.`;

  let lastErr: unknown;
  for (const model of [GEMINI_FAST_MODEL, GEMINI_MODEL]) {
    try {
      const resp = await ai.models.generateContent({
        model,
        contents: [
          {
            role: "user",
            parts: [
              { text: prompt },
              {
                inlineData: {
                  data: b64,
                  mimeType: params.mimeType,
                },
              },
            ],
          },
        ],
      });
      const text = resp.text?.trim();
      if (text) return text;
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    lastErr instanceof Error
      ? lastErr.message
      : "Gemini document extraction returned empty output."
  );
}

function finalizeResult(
  rawText: string,
  filename: string,
  mimeType: string,
  sizeBytes: number,
  extractionMethod: DocumentScanResult["extractionMethod"]
): DocumentScanResult {
  const cleaned = rawText.replace(/\u0000/g, "").trim();
  if (!cleaned) {
    throw new Error(`No readable text could be extracted from '${filename}'.`);
  }
  const truncated = cleaned.length > MAX_EXTRACTED_CHARS;
  const extractedText = truncated
    ? `${cleaned.slice(0, MAX_EXTRACTED_CHARS)}\n\n[Truncated after ${MAX_EXTRACTED_CHARS} characters]`
    : cleaned;

  return {
    filename,
    mimeType,
    sizeBytes,
    charCount: cleaned.length,
    truncated,
    extractionMethod,
    extractedText,
  };
}

export async function scanUploadedDocument(params: {
  filename: string;
  mimeType: string;
  bytes: Buffer;
}): Promise<DocumentScanResult> {
  const filename = params.filename.trim() || "document";
  const ext = getExt(filename);
  const mime = (params.mimeType || "").toLowerCase();

  if (params.bytes.length === 0) {
    throw new Error("Uploaded file is empty.");
  }
  if (params.bytes.length > MAX_DOCUMENT_BYTES) {
    throw new Error("Uploaded file exceeds 10 MB limit.");
  }

  if (
    TEXT_EXTENSIONS.has(ext) ||
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml"
  ) {
    return finalizeResult(
      params.bytes.toString("utf8"),
      filename,
      mime || "text/plain",
      params.bytes.length,
      "utf8_text"
    );
  }

  if (
    ext === ".docx" ||
    mime ===
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    const text = extractDocxXmlText(params.bytes);
    return finalizeResult(
      text,
      filename,
      mime ||
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      params.bytes.length,
      "docx_xml"
    );
  }

  if (ext === ".pdf" || mime === "application/pdf") {
    const localPdfText = await tryPdfToText(params.bytes);
    if (localPdfText) {
      return finalizeResult(
        localPdfText,
        filename,
        "application/pdf",
        params.bytes.length,
        "pdftotext"
      );
    }
    const geminiText = await scanWithGeminiMultimodal({
      bytes: params.bytes,
      mimeType: "application/pdf",
      filename,
    });
    return finalizeResult(
      geminiText,
      filename,
      "application/pdf",
      params.bytes.length,
      "gemini_multimodal"
    );
  }

  if (IMAGE_EXTENSIONS.has(ext) || mime.startsWith("image/")) {
    const resolvedMime = mime.startsWith("image/")
      ? mime
      : ext === ".png"
        ? "image/png"
        : ext === ".webp"
          ? "image/webp"
          : "image/jpeg";
    const geminiText = await scanWithGeminiMultimodal({
      bytes: params.bytes,
      mimeType: resolvedMime,
      filename,
    });
    return finalizeResult(
      geminiText,
      filename,
      resolvedMime,
      params.bytes.length,
      "gemini_multimodal"
    );
  }

  throw new Error(
    `Unsupported document type '${ext || mime || "unknown"}'. Supported: PDF, DOCX, TXT, MD, CSV, JSON, code files, and PNG/JPG/WEBP images.`
  );
}

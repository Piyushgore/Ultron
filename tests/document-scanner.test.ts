import assert from "node:assert/strict";
import test from "node:test";
import { scanUploadedDocument } from "../lib/server/document-scanner";
import { generateUltronChatReply } from "../lib/server/gemini";

function makeMinimalDocxZip(xmlContent: string): Buffer {
  const nameBuf = Buffer.from("word/document.xml", "utf8");
  const dataBuf = Buffer.from(xmlContent, "utf8");
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50, 0); // local file header signature
  header.writeUInt16LE(20, 4); // version needed
  header.writeUInt16LE(0, 6); // flags
  header.writeUInt16LE(0, 8); // compression = 0 (stored)
  header.writeUInt32LE(dataBuf.length, 18); // compressed size
  header.writeUInt32LE(dataBuf.length, 22); // uncompressed size
  header.writeUInt16LE(nameBuf.length, 26); // file name length
  header.writeUInt16LE(0, 28); // extra field length
  return Buffer.concat([header, nameBuf, dataBuf]);
}

test("scanUploadedDocument extracts UTF-8 text and DOCX XML cleanly", async () => {
  const txtRes = await scanUploadedDocument({
    filename: "notes.md",
    mimeType: "text/markdown",
    bytes: Buffer.from("# Q4 Roadmap\nLaunch ULTRON Core v2.", "utf8"),
  });
  assert.equal(txtRes.extractionMethod, "utf8_text");
  assert.match(txtRes.extractedText, /Launch ULTRON Core v2/);

  const docxBuf = makeMinimalDocxZip(
    "<w:document><w:body><w:p><w:r><w:t>Hello &amp; Welcome</w:t></w:r></w:p><w:p><w:r><w:t>Second Line</w:t></w:r></w:p></w:body></w:document>"
  );
  const docxRes = await scanUploadedDocument({
    filename: "brief.docx",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    bytes: docxBuf,
  });
  assert.equal(docxRes.extractionMethod, "docx_xml");
  assert.match(docxRes.extractedText, /Hello & Welcome/);
  assert.match(docxRes.extractedText, /Second Line/);
});

test("scanUploadedDocument rejects empty and unsupported files", async () => {
  await assert.rejects(
    () =>
      scanUploadedDocument({
        filename: "empty.txt",
        mimeType: "text/plain",
        bytes: Buffer.alloc(0),
      }),
    /empty/i
  );

  await assert.rejects(
    () =>
      scanUploadedDocument({
        filename: "archive.bin",
        mimeType: "application/octet-stream",
        bytes: Buffer.from([1, 2, 3, 4]),
      }),
    /Unsupported document type/i
  );
});

test("generateUltronChatReply includes scanned documentContext in prompt", async () => {
  let capturedPrompt = "";
  const res = await generateUltronChatReply({
    message: "Summarize this file",
    history: [],
    memories: [],
    documentContext: {
      filename: "report.txt",
      mimeType: "text/plain",
      content: "Revenue grew 42% in Q3.",
      truncated: false,
    },
    taskRunner: (async (opts: { prompt: string }) => {
      capturedPrompt = opts.prompt;
      return {
        provider: "gemini",
        model: "mock",
        data: {
          reply: "Revenue grew 42% in Q3, Sir.",
          spokenReply: "Revenue grew 42% in Q3, Sir.",
          memoriesToSave: [],
          calendarProposal: null,
          commsProposal: null,
          callProposal: null,
          computerProposal: null,
        },
      };
    }) as never,
  });

  assert.match(capturedPrompt, /ATTACHED SCANNED DOCUMENT \(report\.txt/);
  assert.match(capturedPrompt, /Revenue grew 42% in Q3/);
  assert.equal(res.reply, "Revenue grew 42% in Q3, Sir.");
});

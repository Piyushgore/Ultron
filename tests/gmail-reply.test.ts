import assert from "node:assert/strict";
import test from "node:test";
import {
  extractValidEmailAddresses,
  normalizeGmailToHeader,
  sendGmailReply,
} from "../lib/server/google-apis";
import {
  sanitizeEmailDraftBody,
  validateCommsDraftPayload,
} from "../lib/server/ai/validation";

test("Gmail To header normalizer handles display names with commas, quotes, multiple recipients, and rejects malformed", () => {
  assert.deepEqual(
    extractValidEmailAddresses('"Doe, John" <john.doe@example.com>'),
    ["john.doe@example.com"]
  );
  assert.deepEqual(
    extractValidEmailAddresses("Acme Support, Inc. <support@acme.com>"),
    ["support@acme.com"]
  );
  assert.equal(
    normalizeGmailToHeader(
      '"Alice, A" <alice@example.com>, bob@example.org, "Bob" <BOB@example.org>'
    ),
    "alice@example.com, bob@example.org"
  );
  assert.equal(normalizeGmailToHeader("Unknown Sender"), "");
  assert.equal(normalizeGmailToHeader("John Doe\r\nBcc: evil@attacker.com"), "");
});

test("sendGmailReply builds clean To, Re: subject, In-Reply-To, References, and threadId, and rejects missing recipient", async () => {
  let capturedBody: { raw: string; threadId?: string } | null = null;
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body || "{}"));
    return new Response(JSON.stringify({ id: "msg-123" }), { status: 200 });
  }) as typeof fetch;

  const res = await sendGmailReply("token-abc", {
    to: "Acme Support, Inc. <support@acme.com>",
    subject: "Order Update",
    body: "Thanks for the update!",
    threadId: "thr-999",
    inReplyTo: "<orig-1@acme.com>",
    references: "<root-0@acme.com> <orig-1@acme.com>",
    fetchImpl: mockFetch,
  });

  assert.equal(res.id, "msg-123");
  assert.equal(res.to, "support@acme.com");
  assert.ok(capturedBody);
  assert.equal((capturedBody as { threadId?: string }).threadId, "thr-999");

  const mime = Buffer.from(
    (capturedBody as { raw: string }).raw,
    "base64url"
  ).toString("utf8");
  assert.match(mime, /^To: support@acme\.com\r\n/m);
  assert.match(mime, /^Subject: Re: Order Update\r\n/m);
  assert.match(mime, /^In-Reply-To: <orig-1@acme\.com>\r\n/m);
  assert.match(mime, /^References: <root-0@acme\.com> <orig-1@acme\.com>\r\n/m);

  await assert.rejects(
    () =>
      sendGmailReply("token-abc", {
        to: "John Doe (no email)",
        body: "Hello",
        fetchImpl: mockFetch,
      }),
    /Invalid or missing recipient email address/
  );
});

test("sanitizeEmailDraftBody strips conversational preambles and markdown wrappers while preserving genuine email greetings", () => {
  assert.equal(
    sanitizeEmailDraftBody(
      "Sure, here is the concise draft made by me:\n\nHi John,\n\nI will send the updated deck by 5 PM.\n\nBest,\nPiyush"
    ),
    "Hi John,\n\nI will send the updated deck by 5 PM.\n\nBest,\nPiyush"
  );

  assert.equal(
    sanitizeEmailDraftBody(
      "Here's a polite email draft:\n```text\nDear Sir,\n\nThank you for confirming the schedule.\n```"
    ),
    "Dear Sir,\n\nThank you for confirming the schedule."
  );

  const structured = validateCommsDraftPayload({
    body: 'Certainly, here is your reply:\n\n"Hi Team,\n\nApproved for Friday."',
  });
  assert.equal(structured.body, "Hi Team,\n\nApproved for Friday.");
});

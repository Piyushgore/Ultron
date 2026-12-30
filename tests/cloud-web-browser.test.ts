import assert from "node:assert/strict";
import test from "node:test";
import { buildDefaultCapabilitySnapshot } from "../lib/server/ai/identity-protocol";
import { generateUltronChatReply } from "../lib/server/gemini";
import {
  browsePublicWebForChat,
  fetchPublicWebPage,
  shouldUseCloudWebBrowser,
} from "../lib/server/web-browser";

test("shouldUseCloudWebBrowser detects URLs and web searches without hijacking desktop commands", () => {
  assert.deepEqual(
    shouldUseCloudWebBrowser("Open browser and summarize https://example.com"),
    { shouldBrowse: true, url: "https://example.com" }
  );
  assert.deepEqual(
    shouldUseCloudWebBrowser("Search the web for latest SpaceX launch"),
    { shouldBrowse: true, url: null }
  );
  assert.deepEqual(shouldUseCloudWebBrowser("Open Nautilus"), {
    shouldBrowse: false,
    url: null,
  });
});

test("fetchPublicWebPage extracts readable content and blocks restricted/private URLs", async () => {
  await assert.rejects(
    () => fetchPublicWebPage("http://127.0.0.1:8080/secret"),
    /Blocked URL/i
  );
  await assert.rejects(
    () => fetchPublicWebPage("https://accounts.google.com/signin"),
    /Blocked URL/i
  );

  const page = await fetchPublicWebPage("https://example.com/article", {
    validateUrlFn: async () => ({ valid: true }),
    fetchFn: async () =>
      new Response(
        `<html><head><title>Example Article</title><meta name="description" content="Sample desc"></head><body><script>evil()</script><h1>Main Headline</h1><p>Hello from the cloud web reader.</p><a href="/about">About</a></body></html>`,
        { status: 200, headers: { "content-type": "text/html" } }
      ),
  });

  assert.equal(page.title, "Example Article");
  assert.equal(page.description, "Sample desc");
  assert.match(page.text, /Main Headline/);
  assert.match(page.text, /Hello from the cloud web reader/);
  assert.doesNotMatch(page.text, /evil\(\)/);
  assert.equal(page.links[0]?.href, "https://example.com/about");
});

test("generateUltronChatReply uses cloud webContext even when local PC agent is disconnected", async () => {
  const disconnectedCaps = buildDefaultCapabilitySnapshot({
    computerAgent: {
      connected: false,
      desktopAvailable: false,
      browserAvailable: false,
      emergencyStopActive: false,
      reason: "agent_unavailable",
    },
    integrations: {
      googleCalendarConnected: false,
      calendarWriteEnabled: false,
      gmailConnected: false,
      commsAvailable: false,
    },
  });

  const webContext = await browsePublicWebForChat({
    message: "Open https://example.com and summarize",
    url: "https://example.com",
    validateUrlFn: async () => ({ valid: true }),
    fetchFn: async () =>
      new Response(
        `<html><head><title>Example Domain</title></head><body><p>This domain is for use in illustrative examples in documents. More details available here.</p></body></html>`,
        { status: 200, headers: { "content-type": "text/html" } }
      ),
  });

  let capturedPrompt = "";
  const reply = await generateUltronChatReply({
    message: "Open https://example.com and summarize",
    history: [],
    memories: [],
    webContext,
    capabilities: disconnectedCaps,
    taskRunner: (async (opts: { prompt: string }) => {
      capturedPrompt = opts.prompt;
      return {
        provider: "gemini",
        model: "mock",
        data: {
          reply: "Example Domain is for illustrative examples, Sir.",
          spokenReply: "Example Domain is for illustrative examples, Sir.",
          memoriesToSave: [],
          calendarProposal: null,
          commsProposal: null,
          callProposal: null,
          computerProposal: null,
        },
      };
    }) as never,
  });

  assert.match(capturedPrompt, /CLOUD WEB BROWSER RESULT/);
  assert.match(capturedPrompt, /Example Domain/);
  assert.equal(reply.reply, "Example Domain is for illustrative examples, Sir.");
});

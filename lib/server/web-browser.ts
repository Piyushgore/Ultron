import { callGeminiSearchGrounded } from "@/lib/server/ai/gemini-provider";
import { validateTargetUrlWithDns } from "@/lib/server/computer/policy";

const MAX_HTML_BYTES = 1_500_000; // 1.5 MB
const MAX_EXTRACTED_TEXT = 14_000;
const FETCH_TIMEOUT_MS = 9_000;

export interface WebPageSnapshot {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  description: string;
  text: string;
  links: Array<{ text: string; href: string }>;
}

export interface CloudWebContext {
  mode: "url_fetch" | "web_search";
  queryOrUrl: string;
  page?: WebPageSnapshot;
  searchSummary?: string;
  sources: Array<{ title: string; uri: string }>;
  note?: string;
}

const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"{}|\\^`[\]]+/gi;

const DESKTOP_ONLY_RE =
  /\b(nautilus|file manager|vscode|vs code|libreoffice|open app|launch app|click on|type into|desktop|screenshot)\b/i;

const WEB_BROWSE_INTENT_RE =
  /\b(browse|open\s+(?:the\s+)?(?:site|website|url|link|page)|visit|read\s+(?:this|the)\s+(?:page|site|website|link|article)|summarize\s+https?:|search\s+(?:the\s+)?web|search\s+online|look\s+up\s+online|check\s+(?:the\s+)?website)\b/i;

export function extractFirstPublicUrl(text: string): string | null {
  const matches = text.match(URL_IN_TEXT_RE);
  if (!matches || matches.length === 0) return null;
  return matches[0].replace(/[),.;!?]+$/, "");
}

export function shouldUseCloudWebBrowser(message: string): {
  shouldBrowse: boolean;
  url: string | null;
} {
  if (DESKTOP_ONLY_RE.test(message)) {
    return { shouldBrowse: false, url: null };
  }
  const url = extractFirstPublicUrl(message);
  if (url) {
    return { shouldBrowse: true, url };
  }
  if (WEB_BROWSE_INTENT_RE.test(message)) {
    return { shouldBrowse: true, url: null };
  }
  return { shouldBrowse: false, url: null };
}

function decodeBasicHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

export function extractReadablePageFromHtml(
  html: string,
  baseUrl: string
): Omit<WebPageSnapshot, "url" | "finalUrl" | "status"> {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? decodeBasicHtmlEntities(titleMatch[1].replace(/\s+/g, " ").trim())
    : "";

  const descMatch =
    html.match(
      /<meta[^>]+name=["']description["'][^>]+content=["']([\s\S]*?)["'][^>]*>/i
    ) ||
    html.match(
      /<meta[^>]+content=["']([\s\S]*?)["'][^>]+name=["']description["'][^>]*>/i
    );
  const description = descMatch
    ? decodeBasicHtmlEntities(descMatch[1].replace(/\s+/g, " ").trim())
    : "";

  const links: Array<{ text: string; href: string }> = [];
  const linkRe = /<a\s+[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRe.exec(html)) !== null && links.length < 15) {
    const rawHref = match[1].trim();
    const linkText = decodeBasicHtmlEntities(
      match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()
    );
    if (!linkText || linkText.length < 2) continue;
    try {
      const resolved = new URL(rawHref, baseUrl);
      if (resolved.protocol === "https:" || resolved.protocol === "http:") {
        links.push({
          text: linkText.slice(0, 80),
          href: resolved.toString(),
        });
      }
    } catch {
      // ignore malformed href
    }
  }

  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg[\s\S]*?<\/svg>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|br)>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const text = decodeBasicHtmlEntities(stripped)
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
    .slice(0, MAX_EXTRACTED_TEXT);

  return { title, description, text, links };
}

export async function fetchPublicWebPage(
  rawUrl: string,
  deps?: {
    fetchFn?: typeof fetch;
    validateUrlFn?: typeof validateTargetUrlWithDns;
  }
): Promise<WebPageSnapshot> {
  const validateFn = deps?.validateUrlFn ?? validateTargetUrlWithDns;
  const check = await validateFn(rawUrl);
  if (!check.valid) {
    throw new Error(
      `Blocked URL (${check.reason || "INVALID_URL"}): ${rawUrl}`
    );
  }
  const normalizedUrl = new URL(rawUrl).toString();

  const fetchFn = deps?.fetchFn ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const res = await fetchFn(normalizedUrl, {
      method: "GET",
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": "ULTRON-Cloud-Reader/1.0 (+https://vercel.com)",
        Accept:
          "text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.5",
      },
    });

    const finalUrl = res.url || normalizedUrl;
    const finalCheck = await validateFn(finalUrl);
    if (!finalCheck.valid) {
      throw new Error(
        `Redirect target blocked (${finalCheck.reason || "INVALID_REDIRECT"}).`
      );
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    const rawText = (await res.text()).slice(0, MAX_HTML_BYTES);

    if (
      contentType.includes("application/json") ||
      contentType.includes("text/plain")
    ) {
      return {
        url: normalizedUrl,
        finalUrl,
        status: res.status,
        title: finalUrl,
        description: contentType,
        text: rawText.slice(0, MAX_EXTRACTED_TEXT),
        links: [],
      };
    }

    const parsed = extractReadablePageFromHtml(rawText, finalUrl);
    return {
      url: normalizedUrl,
      finalUrl,
      status: res.status,
      ...parsed,
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function browsePublicWebForChat(params: {
  message: string;
  url?: string | null;
  fetchFn?: typeof fetch;
  validateUrlFn?: typeof validateTargetUrlWithDns;
  searchFn?: typeof callGeminiSearchGrounded;
}): Promise<CloudWebContext | null> {
  const targetUrl = params.url ?? extractFirstPublicUrl(params.message);

  if (targetUrl) {
    try {
      const page = await fetchPublicWebPage(targetUrl, {
        fetchFn: params.fetchFn,
        validateUrlFn: params.validateUrlFn,
      });
      if (page.text.trim().length >= 40) {
        return {
          mode: "url_fetch",
          queryOrUrl: targetUrl,
          page,
          sources: [{ title: page.title || page.finalUrl, uri: page.finalUrl }],
        };
      }
      // JS-heavy or empty body: try Gemini search grounding if available
      const searchFn = params.searchFn ?? callGeminiSearchGrounded;
      try {
        const grounded = await searchFn({
          searchPrompt: `Summarize what is on ${targetUrl} and answer: ${params.message}`,
          fallbackPrompt: params.message,
          systemInstruction:
            "Provide factual information from live web search results with source URLs.",
        });
        return {
          mode: "web_search",
          queryOrUrl: targetUrl,
          page,
          searchSummary: grounded.text,
          sources: grounded.groundingSources,
          note: "Page returned minimal static HTML (likely client-rendered JS); supplemented with Google Search grounding.",
        };
      } catch {
        return {
          mode: "url_fetch",
          queryOrUrl: targetUrl,
          page,
          sources: [{ title: page.title || page.finalUrl, uri: page.finalUrl }],
          note: "Page returned minimal static HTML (likely client-rendered JS).",
        };
      }
    } catch (err) {
      return {
        mode: "url_fetch",
        queryOrUrl: targetUrl,
        sources: [],
        note:
          err instanceof Error
            ? err.message
            : "Failed to fetch target public URL.",
      };
    }
  }

  // No explicit URL: use Google Search grounding on Vercel
  const searchFn = params.searchFn ?? callGeminiSearchGrounded;
  try {
    const grounded = await searchFn({
      searchPrompt: params.message,
      fallbackPrompt: params.message,
      systemInstruction:
        "Provide accurate, concise, up-to-date information from live Google Search results.",
    });
    return {
      mode: "web_search",
      queryOrUrl: params.message,
      searchSummary: grounded.text,
      sources: grounded.groundingSources,
    };
  } catch (err) {
    return {
      mode: "web_search",
      queryOrUrl: params.message,
      sources: [],
      note:
        err instanceof Error ? err.message : "Cloud web search unavailable.",
    };
  }
}

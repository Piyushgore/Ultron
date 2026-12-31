import type {
  CalendarEventItem,
  CommsItem,
  YouTubeChannelStats,
  YouTubeCommentItem,
  YouTubeDashboardData,
  YouTubeVideoItem,
} from "@/lib/types";

function getIstDayBounds(): { timeMin: string; timeMax: string } {
  const now = new Date();
  const istString = now.toLocaleDateString("en-CA", {
    timeZone: "Asia/Kolkata",
  });
  const start = new Date(`${istString}T00:00:00+05:30`);
  const end = new Date(`${istString}T23:59:59+05:30`);
  return {
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
  };
}

export async function fetchTodayCalendarEvents(
  accessToken: string
): Promise<CalendarEventItem[]> {
  const { timeMin, timeMax } = getIstDayBounds();
  const url = new URL(
    "https://www.googleapis.com/calendar/v3/calendars/primary/events"
  );
  url.searchParams.set("timeMin", timeMin);
  url.searchParams.set("timeMax", timeMax);
  url.searchParams.set("singleEvents", "true");
  url.searchParams.set("orderBy", "startTime");
  url.searchParams.set("timeZone", "Asia/Kolkata");
  url.searchParams.set("maxResults", "25");

  const res = await fetch(url.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err?.error?.message || `Google Calendar API error (${res.status})`
    );
  }
  const data = await res.json();
  const items = Array.isArray(data.items) ? data.items : [];
  return items.map((item: Record<string, unknown>) => {
    const startObj = (item.start || {}) as Record<string, string>;
    const endObj = (item.end || {}) as Record<string, string>;
    const allDay = Boolean(startObj.date && !startObj.dateTime);
    return {
      id: String(item.id || ""),
      summary: String(item.summary || "Untitled Event"),
      start: startObj.dateTime || startObj.date || "",
      end: endObj.dateTime || endObj.date || "",
      location: item.location ? String(item.location) : undefined,
      htmlLink: item.htmlLink ? String(item.htmlLink) : undefined,
      allDay,
    };
  });
}

export async function createCalendarEvent(
  accessToken: string,
  input: {
    summary: string;
    startIso: string;
    endIso: string;
    description?: string;
    location?: string;
  }
): Promise<{ id: string; htmlLink?: string; summary: string }> {
  const res = await fetch(
    "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        summary: input.summary,
        description: input.description || "Scheduled via ULTRON AI",
        location: input.location,
        start: {
          dateTime: input.startIso,
          timeZone: "Asia/Kolkata",
        },
        end: {
          dateTime: input.endIso,
          timeZone: "Asia/Kolkata",
        },
      }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      data?.error?.message || `Calendar create failed (${res.status})`
    );
  }
  return {
    id: String(data.id || ""),
    htmlLink: data.htmlLink ? String(data.htmlLink) : undefined,
    summary: String(data.summary || input.summary),
  };
}

export async function fetchYouTubeDashboard(
  accessToken: string
): Promise<YouTubeDashboardData> {
  const channelUrl = new URL("https://www.googleapis.com/youtube/v3/channels");
  channelUrl.searchParams.set("part", "snippet,statistics,contentDetails");
  channelUrl.searchParams.set("mine", "true");

  const channelRes = await fetch(channelUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!channelRes.ok) {
    const err = await channelRes.json().catch(() => ({}));
    throw new Error(
      err?.error?.message || `YouTube API error (${channelRes.status})`
    );
  }
  const channelData = await channelRes.json();
  const channelItem = channelData.items?.[0];
  if (!channelItem) {
    return { channel: null, latestVideos: [], topComments: [] };
  }

  const channel: YouTubeChannelStats = {
    id: String(channelItem.id),
    title: String(channelItem.snippet?.title || "My Channel"),
    subscribers: String(channelItem.statistics?.subscriberCount || "0"),
    views: String(channelItem.statistics?.viewCount || "0"),
    videos: String(channelItem.statistics?.videoCount || "0"),
    thumbnail: channelItem.snippet?.thumbnails?.default?.url,
  };

  const uploadsPlaylistId =
    channelItem.contentDetails?.relatedPlaylists?.uploads;
  let latestVideos: YouTubeVideoItem[] = [];

  if (uploadsPlaylistId) {
    const playlistUrl = new URL(
      "https://www.googleapis.com/youtube/v3/playlistItems"
    );
    playlistUrl.searchParams.set("part", "snippet,contentDetails");
    playlistUrl.searchParams.set("playlistId", uploadsPlaylistId);
    playlistUrl.searchParams.set("maxResults", "6");

    const playlistRes = await fetch(playlistUrl.toString(), {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (playlistRes.ok) {
      const playlistJson = await playlistRes.json();
      const videoIds = (playlistJson.items || [])
        .map(
          (v: { contentDetails?: { videoId?: string } }) =>
            v.contentDetails?.videoId
        )
        .filter(Boolean) as string[];

      if (videoIds.length > 0) {
        const videosUrl = new URL(
          "https://www.googleapis.com/youtube/v3/videos"
        );
        videosUrl.searchParams.set("part", "snippet,statistics");
        videosUrl.searchParams.set("id", videoIds.join(","));

        const videosRes = await fetch(videosUrl.toString(), {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (videosRes.ok) {
          const videosJson = await videosRes.json();
          latestVideos = (videosJson.items || []).map(
            (v: {
              id: string;
              snippet?: {
                title?: string;
                publishedAt?: string;
                thumbnails?: { medium?: { url?: string } };
              };
              statistics?: {
                viewCount?: string;
                likeCount?: string;
                commentCount?: string;
              };
            }) => ({
              id: v.id,
              title: v.snippet?.title || "Untitled Video",
              publishedAt: v.snippet?.publishedAt || "",
              views: v.statistics?.viewCount || "0",
              likes: v.statistics?.likeCount || "0",
              comments: v.statistics?.commentCount || "0",
              thumbnail: v.snippet?.thumbnails?.medium?.url,
            })
          );
        }
      }
    }
  }

  let topComments: YouTubeCommentItem[] = [];
  const videoTitleMap = new Map(latestVideos.map((v) => [v.id, v.title]));

  const threadsUrl = new URL(
    "https://www.googleapis.com/youtube/v3/commentThreads"
  );
  threadsUrl.searchParams.set("part", "snippet");
  threadsUrl.searchParams.set("allThreadsRelatedToChannelId", channel.id);
  threadsUrl.searchParams.set("maxResults", "10");
  threadsUrl.searchParams.set("order", "relevance");
  threadsUrl.searchParams.set("textFormat", "plainText");

  const threadsRes = await fetch(threadsUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (threadsRes.ok) {
    const threadsJson = await threadsRes.json();
    topComments = (threadsJson.items || []).map(
      (t: {
        id: string;
        snippet?: {
          videoId?: string;
          topLevelComment?: {
            snippet?: {
              authorDisplayName?: string;
              textDisplay?: string;
              likeCount?: number;
              publishedAt?: string;
            };
          };
        };
      }) => {
        const c = t.snippet?.topLevelComment?.snippet;
        const vid = t.snippet?.videoId || "";
        return {
          id: t.id,
          videoId: vid,
          videoTitle: videoTitleMap.get(vid) || "Channel Video",
          author: c?.authorDisplayName || "Viewer",
          text: c?.textDisplay || "",
          likes: Number(c?.likeCount || 0),
          publishedAt: c?.publishedAt || "",
        };
      }
    );
  }

  return { channel, latestVideos, topComments };
}

const EMAIL_CANDIDATE_RE =
  /([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)/g;
const STRICT_EMAIL_RE =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

/**
 * Extracts and validates clean RFC-5322 email addresses from raw header values
 * (handles quoted/unquoted display names with commas, angle brackets, and multi-recipient lists).
 */
export function extractValidEmailAddresses(raw: string): string[] {
  if (/[\r\n]/.test(String(raw || ""))) return [];
  const cleaned = String(raw || "").trim();
  if (!cleaned) return [];

  const results: string[] = [];
  const seen = new Set<string>();
  const addIfValid = (candidate: string) => {
    const email = candidate.trim().replace(/^<+|>+$/g, "").toLowerCase();
    if (!email || !STRICT_EMAIL_RE.test(email)) return;
    if (!seen.has(email)) {
      seen.add(email);
      results.push(email);
    }
  };

  // Split by commas outside quotes so "Doe, John" <j@x.com> stays together,
  // and if unquoted commas appear inside display names (Acme, Inc. <a@b.com>),
  // angle-bracketed matches are still extracted cleanly per segment or globally.
  const angleMatches = cleaned.match(/<[^<>]+>/g);
  if (angleMatches && angleMatches.length > 0) {
    for (const bracketed of angleMatches) {
      addIfValid(bracketed);
    }
    // Also catch any bare email outside angle brackets in mixed lists
    const withoutAngles = cleaned.replace(/<[^<>]+>/g, " ");
    for (const m of withoutAngles.match(EMAIL_CANDIDATE_RE) || []) {
      addIfValid(m);
    }
    return results;
  }

  for (const part of cleaned.split(",")) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (STRICT_EMAIL_RE.test(trimmed)) {
      addIfValid(trimmed);
    } else {
      const embedded = trimmed.match(EMAIL_CANDIDATE_RE);
      if (embedded) {
        for (const e of embedded) addIfValid(e);
      }
    }
  }
  return results;
}

export function normalizeGmailToHeader(raw: string): string {
  const emails = extractValidEmailAddresses(raw);
  return emails.join(", ");
}

function sanitizeHeaderValue(value: string): string {
  return String(value || "").replace(/[\r\n]+/g, " ").trim();
}

export async function fetchRecentGmailMessages(
  accessToken: string,
  maxResults = 8
): Promise<CommsItem[]> {
  const listUrl = new URL(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages"
  );
  listUrl.searchParams.set("maxResults", String(maxResults));
  listUrl.searchParams.set("q", "in:inbox -category:promotions -category:social");

  const listRes = await fetch(listUrl.toString(), {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!listRes.ok) {
    const err = await listRes.json().catch(() => ({}));
    throw new Error(err?.error?.message || `Gmail API error (${listRes.status})`);
  }
  const listJson = await listRes.json();
  const msgRefs = Array.isArray(listJson.messages) ? listJson.messages : [];

  const details = await Promise.all(
    msgRefs.slice(0, maxResults).map(async (ref: { id: string }) => {
      const msgRes = await fetch(
        `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Reply-To&metadataHeaders=Subject&metadataHeaders=Date&metadataHeaders=Message-ID&metadataHeaders=References`,
        { headers: { Authorization: `Bearer ${accessToken}` } }
      );
      if (!msgRes.ok) return null;
      return msgRes.json();
    })
  );

  const items: CommsItem[] = [];
  for (const msg of details) {
    if (!msg || !msg.id) continue;
    const headers: Array<{ name?: string; value?: string }> =
      msg.payload?.headers || [];
    const getHeader = (n: string) =>
      headers.find((h) => h.name?.toLowerCase() === n.toLowerCase())?.value ||
      "";
    const internalMs = Number(msg.internalDate || Date.now());
    const labelIds: string[] = Array.isArray(msg.labelIds) ? msg.labelIds : [];
    const rawFrom = getHeader("From");
    const rawReplyTo = getHeader("Reply-To");
    const replyAddress =
      normalizeGmailToHeader(rawReplyTo) || normalizeGmailToHeader(rawFrom);
    const messageId = sanitizeHeaderValue(getHeader("Message-ID"));
    const refs = sanitizeHeaderValue(getHeader("References"));
    const combinedRefs = [refs, messageId].filter(Boolean).join(" ").trim();

    items.push({
      id: `gmail-${msg.id}`,
      externalId: msg.id,
      threadId: msg.threadId,
      ...(messageId ? { inReplyTo: messageId } : {}),
      ...(combinedRefs ? { references: combinedRefs } : {}),
      channel: "gmail",
      direction: "inbound",
      from: replyAddress || rawFrom || "Unknown Sender",
      subject: getHeader("Subject") || "(No Subject)",
      body: String(msg.snippet || ""),
      timestamp: new Date(internalMs).toISOString(),
      status: labelIds.includes("UNREAD") ? "unread" : "logged",
    });
  }
  return items;
}

export async function sendGmailReply(
  accessToken: string,
  input: {
    to: string;
    subject?: string;
    body: string;
    threadId?: string;
    inReplyTo?: string;
    references?: string;
    fetchImpl?: typeof fetch;
  }
): Promise<{ id: string; to?: string }> {
  const safeTo = normalizeGmailToHeader(input.to);
  if (!safeTo) {
    throw new Error(
      "Invalid or missing recipient email address for Gmail reply."
    );
  }

  let safeSubject = sanitizeHeaderValue(input.subject || "Reply from ULTRON");
  if ((input.threadId || input.inReplyTo) && !/^re:/i.test(safeSubject)) {
    safeSubject = `Re: ${safeSubject}`;
  }

  const safeInReplyTo = sanitizeHeaderValue(input.inReplyTo || "");
  const safeRefs = sanitizeHeaderValue(input.references || safeInReplyTo);

  const mimeLines = [
    `To: ${safeTo}`,
    `Subject: ${safeSubject}`,
    ...(safeInReplyTo ? [`In-Reply-To: ${safeInReplyTo}`] : []),
    ...(safeRefs ? [`References: ${safeRefs}`] : []),
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    input.body,
  ];
  const raw = Buffer.from(mimeLines.join("\r\n"), "utf8").toString("base64url");

  const fetchFn = input.fetchImpl ?? fetch;
  const res = await fetchFn(
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        raw,
        ...(input.threadId ? { threadId: input.threadId } : {}),
      }),
    }
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error?.message || `Gmail send failed (${res.status})`);
  }
  return { id: String(data.id || ""), to: safeTo };
}

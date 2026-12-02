export type MemoryCategory =
  | "rules"
  | "identity"
  | "projects"
  | "fitness"
  | "tasks"
  | "academic"
  | "empowerlife4u"
  | "goal"
  | "person"
  | "reminder"
  | "meeting"
  | "watchlist"
  | "other";

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  content: string;
  source: "chat" | "meeting" | "manual" | "import" | "seed";
  createdAt: string;
  updatedAt: string;
  pinned?: boolean;
}

export interface CalendarProposal {
  summary: string;
  startIso: string;
  endIso: string;
  description?: string;
  location?: string;
  status: "pending" | "created" | "cancelled" | "needs_write_scope";
  eventLink?: string;
}

export type CommsChannel =
  | "gmail"
  | "whatsapp"
  | "telegram"
  | "sms"
  | "facebook"
  | "instagram"
  | "voice_call";

export type CommsItemStatus = "unread" | "drafted" | "replied" | "logged";

export interface CommsItem {
  id: string;
  channel: CommsChannel;
  direction: "inbound" | "outbound";
  from: string;
  to?: string;
  subject?: string;
  body: string;
  timestamp: string;
  status: CommsItemStatus;
  threadId?: string;
  externalId?: string;
  draftReply?: string;
  callDurationSec?: number;
}

export interface CommsReplyProposal {
  channel: Exclude<CommsChannel, "voice_call">;
  to: string;
  subject?: string;
  body: string;
  threadId?: string;
  commsItemId?: string;
  status: "pending" | "sent" | "cancelled";
}

export interface CallProposal {
  toName: string;
  toPhone: string;
  objective: string;
  language: string;
  status: "pending" | "calling" | "cancelled";
  callSid?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestamp: string;
  memoriesSaved?: string[];
  calendarProposal?: CalendarProposal | null;
  commsProposal?: CommsReplyProposal | null;
  callProposal?: CallProposal | null;
}

export interface GoogleStatus {
  connected: boolean;
  configured: boolean;
  email?: string;
  name?: string;
  picture?: string;
  scopes: string[];
  hasCalendarWrite: boolean;
  hasGmailAccess?: boolean;
}

export interface CalendarEventItem {
  id: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  htmlLink?: string;
  allDay: boolean;
}

export interface YouTubeChannelStats {
  id: string;
  title: string;
  subscribers: string;
  views: string;
  videos: string;
  thumbnail?: string;
}

export interface YouTubeVideoItem {
  id: string;
  title: string;
  publishedAt: string;
  views: string;
  likes: string;
  comments: string;
  thumbnail?: string;
}

export interface YouTubeCommentItem {
  id: string;
  videoId: string;
  videoTitle: string;
  author: string;
  text: string;
  likes: number;
  publishedAt: string;
}

export interface YouTubeDashboardData {
  channel: YouTubeChannelStats | null;
  latestVideos: YouTubeVideoItem[];
  topComments: YouTubeCommentItem[];
}

export interface MorningBriefResult {
  generatedAt: string;
  disclaimer: string;
  briefMarkdown: string;
  spokenSummary: string;
  watchlist: string[];
  calendarEvents: CalendarEventItem[];
  youtubeChannel: YouTubeChannelStats | null;
  groundingSources: Array<{ title: string; uri: string }>;
  googleConnected: boolean;
}

export interface MeetingSummaryResult {
  title: string;
  summary: string;
  actionItems: string[];
  keyDecisions: string[];
  memoriesExtracted: Array<{
    category: MemoryCategory;
    content: string;
  }>;
}

export type VoiceLangMode = "auto" | "en-IN" | "mr-IN" | "hi-IN";

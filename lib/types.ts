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
  inReplyTo?: string;
  references?: string;
  draftReply?: string;
  callDurationSec?: number;
}

export interface CommsReplyProposal {
  channel: Exclude<CommsChannel, "voice_call">;
  to: string;
  subject?: string;
  body: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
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

export interface ComputerProposalStep {
  index: number;
  kind:
    | "browser.launch"
    | "browser.navigate"
    | "browser.click"
    | "browser.type"
    | "browser.scroll"
    | "browser.press"
    | "browser.wait"
    | "browser.extract"
    | "browser.extract_summary"
    | "browser.screenshot"
    | "browser.back"
    | "browser.forward"
    | "browser.close"
    | "desktop.launch_app"
    | "desktop.launch_allowed_app"
    | "desktop.focus_window"
    | "desktop.list_windows"
    | "desktop.get_active_window"
    | "desktop.click"
    | "desktop.double_click"
    | "desktop.type"
    | "desktop.type_text"
    | "desktop.hotkey"
    | "desktop.scroll"
    | "desktop.wait"
    | "desktop.screenshot";
  targetUrl?: string;
  windowTitle?: string;
  recipient?: string;
  selector?: string;
  text?: string;
  keyCombo?: string;
  x?: number;
  y?: number;
  scrollAmount?: number;
  scrollDirection?: "up" | "down";
  waitMs?: number;
  appId?: string;
  includeWindowTitle?: boolean;
  postcondition?: {
    type:
      | "urlMatches"
      | "selectorVisible"
      | "textContains"
      | "activeWindowMatches"
      | "screenChanged";
    value: string;
  };
}

export interface ComputerProposal {
  target: "browser" | "desktop";
  riskTier: "low" | "medium" | "high";
  sensitivity: "public" | "authenticated" | "restricted";
  summary: string;
  steps: ComputerProposalStep[];
  status:
    | "pending_approval"
    | "queued"
    | "running"
    | "completed"
    | "failed"
    | "aborted"
    | "expired"
    | "outcome_unknown"
    | "cancelled";
  taskId?: string;
  abortCode?: string;
  proposalToken?: string;
  proposalExpiresAt?: number;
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
  computerProposal?: ComputerProposal | null;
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

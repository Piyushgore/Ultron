"use client";

import {
  CalendarPlus,
  CheckCircle2,
  ExternalLink,
  PhoneCall,
  Send,
  Sparkles,
} from "lucide-react";
import { useState } from "react";
import { CodeBlock } from "@/components/CodeBlock";
import type {
  CalendarProposal,
  CallProposal,
  ChatMessage,
  CommsReplyProposal,
} from "@/lib/types";

interface ContentSegment {
  type: "text" | "code";
  content: string;
  language?: string;
}

function parseMarkdownSegments(text: string): ContentSegment[] {
  const segments: ContentSegment[] = [];
  const regex = /```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push({
        type: "text",
        content: text.slice(lastIndex, match.index),
      });
    }
    segments.push({
      type: "code",
      language: match[1] || "text",
      content: match[2].replace(/\n$/, ""),
    });
    lastIndex = regex.lastIndex;
  }

  if (lastIndex < text.length) {
    segments.push({
      type: "text",
      content: text.slice(lastIndex),
    });
  }

  return segments;
}

function renderInlineFormatting(line: string) {
  const parts = line.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return (
        <code
          key={idx}
          className="rounded bg-[#00e5ff]/10 px-1.5 py-0.5 font-mono text-[0.88em] text-[#00e5ff] border border-[#00e5ff]/20"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function MessageRenderer(props: {
  message: ChatMessage;
  onApproveCalendar?: (messageId: string, proposal: CalendarProposal) => void;
  onDismissCalendar?: (messageId: string) => void;
  onApproveComms?: (messageId: string, proposal: CommsReplyProposal) => void;
  onDismissComms?: (messageId: string) => void;
  onApproveCall?: (messageId: string, proposal: CallProposal) => void;
  onDismissCall?: (messageId: string) => void;
}) {
  const { message } = props;
  const [phoneInput, setPhoneInput] = useState(
    message.callProposal?.toPhone || ""
  );
  const [langInput, setLangInput] = useState(
    message.callProposal?.language || "Marathi"
  );
  const isUser = message.role === "user";
  const segments = parseMarkdownSegments(message.content);

  return (
    <div
      className={`flex flex-col ${isUser ? "items-end" : "items-start"} gap-1.5`}
    >
      <div className="flex items-center gap-2 px-1 text-[10px] font-mono uppercase tracking-widest text-zinc-500">
        <span className={isUser ? "text-[#00e5ff]" : "text-[#ff3046]"}>
          {isUser ? "BOSS // PIYUSH" : "ULTRON CORE"}
        </span>
        <span suppressHydrationWarning>
          {new Date(message.timestamp).toLocaleTimeString("en-IN", {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
      </div>

      <div
        className={`max-w-[92%] sm:max-w-[82%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
          isUser
            ? "border border-[#00e5ff]/35 bg-[#06131a]/80 text-zinc-100 shadow-[0_0_20px_rgba(0,229,255,0.08)]"
            : "border border-[#ff3046]/25 bg-[#0b0910]/90 text-zinc-200 shadow-[0_0_24px_rgba(255,48,70,0.08)]"
        }`}
      >
        {segments.map((seg, idx) =>
          seg.type === "code" ? (
            <CodeBlock key={idx} code={seg.content} language={seg.language} />
          ) : (
            <div key={idx} className="space-y-1.5 whitespace-pre-wrap">
              {seg.content.split("\n").map((line, lineIdx) => (
                <p key={lineIdx} className={line.trim() === "" ? "h-1" : ""}>
                  {renderInlineFormatting(line)}
                </p>
              ))}
            </div>
          )
        )}

        {message.memoriesSaved && message.memoriesSaved.length > 0 && (
          <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-white/10 pt-2">
            {message.memoriesSaved.map((mem, i) => (
              <span
                key={i}
                className="inline-flex items-center gap-1 rounded-full border border-[#00e5ff]/30 bg-[#00e5ff]/10 px-2.5 py-0.5 text-[11px] font-mono text-[#00e5ff]"
              >
                <Sparkles className="h-3 w-3" />
                Saved: {mem}
              </span>
            ))}
          </div>
        )}

        {message.calendarProposal &&
          message.calendarProposal.status !== "cancelled" && (
            <div className="mt-3 rounded-xl border border-[#ff3046]/35 bg-black/50 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono uppercase tracking-wider text-[#ff3046]">
                  <CalendarPlus className="h-4 w-4" />
                  <span>Calendar Event Proposal</span>
                </div>
                {message.calendarProposal.status === "created" && (
                  <span className="inline-flex items-center gap-1 text-emerald-400 font-mono">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Added
                  </span>
                )}
              </div>

              <div className="mt-2 space-y-1 text-zinc-300">
                <p className="font-semibold text-white">
                  {message.calendarProposal.summary}
                </p>
                <p className="font-mono text-[11px] text-zinc-400">
                  {new Date(message.calendarProposal.startIso).toLocaleString(
                    "en-IN",
                    { timeZone: "Asia/Kolkata" }
                  )}{" "}
                  &rarr;{" "}
                  {new Date(message.calendarProposal.endIso).toLocaleTimeString(
                    "en-IN",
                    {
                      timeZone: "Asia/Kolkata",
                      hour: "2-digit",
                      minute: "2-digit",
                    }
                  )}
                </p>
              </div>

              {message.calendarProposal.status === "pending" &&
                props.onApproveCalendar && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        props.onApproveCalendar?.(
                          message.id,
                          message.calendarProposal!
                        )
                      }
                      className="rounded-lg bg-[#ff3046] px-3 py-1.5 font-medium text-white hover:bg-[#ff475b] cursor-pointer"
                    >
                      Confirm & Create Event
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onDismissCalendar?.(message.id)}
                      className="rounded-lg border border-white/15 px-3 py-1.5 text-zinc-300 hover:bg-white/5 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}

              {message.calendarProposal.status === "needs_write_scope" && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <a
                    href="/api/auth/google?write=1&next=/"
                    className="rounded-lg border border-[#00e5ff]/50 bg-[#00e5ff]/15 px-3 py-1.5 font-medium text-[#00e5ff] hover:bg-[#00e5ff]/25"
                  >
                    Grant Calendar Write Access
                  </a>
                  <button
                    type="button"
                    onClick={() => props.onDismissCalendar?.(message.id)}
                    className="rounded-lg border border-white/15 px-3 py-1.5 text-zinc-400 hover:bg-white/5 cursor-pointer"
                  >
                    Dismiss
                  </button>
                </div>
              )}

              {message.calendarProposal.status === "created" &&
                message.calendarProposal.eventLink && (
                  <a
                    href={message.calendarProposal.eventLink}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 inline-flex items-center gap-1 text-[#00e5ff] hover:underline"
                  >
                    <span>Open in Google Calendar</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
            </div>
          )}

        {message.commsProposal &&
          message.commsProposal.status !== "cancelled" && (
            <div className="mt-3 rounded-xl border border-[#00e5ff]/35 bg-black/50 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono uppercase tracking-wider text-[#00e5ff]">
                  <Send className="h-3.5 w-3.5" />
                  <span>{message.commsProposal.channel} Reply Draft</span>
                </div>
                {message.commsProposal.status === "sent" && (
                  <span className="inline-flex items-center gap-1 text-emerald-400 font-mono">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Sent
                  </span>
                )}
              </div>

              <div className="mt-2 space-y-1 text-zinc-300">
                <p className="font-mono text-[11px] text-zinc-400">
                  To: <span className="text-white">{message.commsProposal.to}</span>
                </p>
                {message.commsProposal.subject && (
                  <p className="font-mono text-[11px] text-zinc-400">
                    Subject:{" "}
                    <span className="text-white">
                      {message.commsProposal.subject}
                    </span>
                  </p>
                )}
                <p className="rounded-lg border border-white/10 bg-black/60 p-2.5 text-zinc-200 whitespace-pre-wrap">
                  {message.commsProposal.body}
                </p>
              </div>

              {message.commsProposal.status === "pending" &&
                props.onApproveComms && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        props.onApproveComms?.(
                          message.id,
                          message.commsProposal!
                        )
                      }
                      className="rounded-lg bg-[#00e5ff] px-3 py-1.5 font-semibold text-black hover:bg-[#33ebff] cursor-pointer"
                    >
                      Approve &amp; Send
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onDismissComms?.(message.id)}
                      className="rounded-lg border border-white/15 px-3 py-1.5 text-zinc-300 hover:bg-white/5 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
            </div>
          )}

        {message.callProposal &&
          message.callProposal.status !== "cancelled" && (
            <div className="mt-3 rounded-xl border border-[#ff3046]/40 bg-black/55 p-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-mono uppercase tracking-wider text-[#ff3046]">
                  <PhoneCall className="h-3.5 w-3.5" />
                  <span>Outbound AI Call</span>
                </div>
                {message.callProposal.status === "calling" && (
                  <span className="inline-flex items-center gap-1 text-emerald-400 font-mono">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Call Placed
                  </span>
                )}
              </div>

              <div className="mt-2 space-y-2 text-zinc-300">
                <p className="font-semibold text-white">
                  To: {message.callProposal.toName}
                </p>
                <p className="rounded-lg border border-white/10 bg-black/60 p-2 text-zinc-200">
                  {message.callProposal.objective}
                </p>

                {message.callProposal.status === "pending" && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input
                      type="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="Phone (+91...)"
                      className="rounded-lg border border-white/15 bg-black px-2.5 py-1.5 font-mono text-xs text-white placeholder:text-zinc-600 focus:border-[#00e5ff]/60 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={langInput}
                      onChange={(e) => setLangInput(e.target.value)}
                      placeholder="Language (default: Marathi)"
                      className="rounded-lg border border-white/15 bg-black px-2.5 py-1.5 font-mono text-xs text-[#00e5ff] placeholder:text-zinc-600 focus:border-[#00e5ff]/60 focus:outline-none"
                    />
                  </div>
                )}
              </div>

              {message.callProposal.status === "pending" &&
                props.onApproveCall && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={!phoneInput.trim()}
                      onClick={() =>
                        props.onApproveCall?.(message.id, {
                          ...message.callProposal!,
                          toPhone: phoneInput.trim(),
                          language: langInput.trim() || "Marathi",
                        })
                      }
                      className="rounded-lg bg-[#ff3046] px-3 py-1.5 font-semibold text-white hover:bg-[#ff475b] disabled:opacity-40 cursor-pointer"
                    >
                      Approve &amp; Place AI Call
                    </button>
                    <button
                      type="button"
                      onClick={() => props.onDismissCall?.(message.id)}
                      className="rounded-lg border border-white/15 px-3 py-1.5 text-zinc-300 hover:bg-white/5 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
            </div>
          )}
      </div>
    </div>
  );
}

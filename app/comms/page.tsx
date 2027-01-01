"use client";

import {
  CheckCircle2,
  Loader2,
  Mail,
  MessageCircle,
  PhoneCall,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PwaRegistrar } from "@/components/PwaRegistrar";
import { UltronNav } from "@/components/UltronNav";
import type { CommsChannel, CommsItem, GoogleStatus } from "@/lib/types";

type ChannelStatusMap = Record<CommsChannel, boolean>;

const CHANNEL_LABELS: Record<CommsChannel, string> = {
  gmail: "Gmail",
  whatsapp: "WhatsApp",
  telegram: "Telegram",
  sms: "SMS",
  facebook: "Facebook",
  instagram: "Instagram",
  voice_call: "AI Voice Calls",
};

export default function CommsPage() {
  const [items, setItems] = useState<CommsItem[]>([]);
  const [channels, setChannels] = useState<ChannelStatusMap | null>(null);
  const [googleStatus, setGoogleStatus] = useState<GoogleStatus | null>(null);
  const [filter, setFilter] = useState<CommsChannel | "all">("all");
  const [loading, setLoading] = useState(true);
  const [draftingId, setDraftingId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [draftEdits, setDraftEdits] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [composeChannel, setComposeChannel] = useState<
    Exclude<CommsChannel, "voice_call">
  >("gmail");
  const [composeTo, setComposeTo] = useState("");
  const [composeSubject, setComposeSubject] = useState("");
  const [composeBody, setComposeBody] = useState("");
  const [composing, setComposing] = useState(false);

  const loadComms = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [commsRes, googleRes] = await Promise.all([
        fetch("/api/comms", { cache: "no-store" }),
        fetch("/api/auth/google/status", { cache: "no-store" }),
      ]);
      const commsData = await commsRes.json();
      if (!commsRes.ok) {
        throw new Error(commsData.error || "Failed to load communications.");
      }
      setItems(Array.isArray(commsData.items) ? commsData.items : []);
      setChannels(commsData.channels || null);
      if (commsData.gmailError) {
        setError(`Gmail sync note: ${commsData.gmailError}`);
      }
      if (googleRes.ok) {
        setGoogleStatus(await googleRes.json());
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load communications."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void loadComms();
    }, 0);
    return () => clearTimeout(id);
  }, [loadComms]);

  const filteredItems = useMemo(() => {
    return items.filter((item) =>
      filter === "all" ? true : item.channel === filter
    );
  }, [items, filter]);

  const handleDraftReply = async (item: CommsItem) => {
    setDraftingId(item.id);
    setError(null);
    try {
      const res = await fetch("/api/comms/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: item.id }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to draft reply.");
      }
      setDraftEdits((prev) => ({ ...prev, [item.id]: data.draft || "" }));
      await loadComms();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Draft generation failed.");
    } finally {
      setDraftingId(null);
    }
  };

  const handleSendReply = async (item: CommsItem) => {
    if (item.channel === "voice_call" || sendingId === item.id) return;
    const text = (draftEdits[item.id] ?? item.draftReply ?? "").trim();
    if (!text) return;

    const recipient =
      item.channel === "gmail"
        ? (item.from || "").trim()
        : (item.threadId || item.from || "").trim();

    if (
      !recipient ||
      (item.channel === "gmail" && !/@/.test(recipient))
    ) {
      setError(
        "Cannot send Gmail reply: original sender email address is missing or invalid."
      );
      return;
    }

    setSendingId(item.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/comms/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: item.channel,
          to: recipient,
          subject: item.subject
            ? /^re:/i.test(item.subject)
              ? item.subject
              : `Re: ${item.subject}`
            : undefined,
          body: text,
          threadId: item.threadId,
          inReplyTo: item.inReplyTo,
          references: item.references,
          commsItemId: item.id,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Send failed.");
      }
      setNotice(`Reply sent via ${CHANNEL_LABELS[item.channel]} to ${recipient}.`);
      await loadComms();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send reply.");
    } finally {
      setSendingId(null);
    }
  };

  const handleComposeSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!composeTo.trim() || !composeBody.trim()) return;
    setComposing(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/comms/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: composeChannel,
          to: composeTo.trim(),
          subject: composeSubject.trim() || undefined,
          body: composeBody.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Send failed.");
      }
      setNotice(`Sent via ${CHANNEL_LABELS[composeChannel]} to ${composeTo}.`);
      setComposeTo("");
      setComposeSubject("");
      setComposeBody("");
      await loadComms();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send message.");
    } finally {
      setComposing(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-col">
      <PwaRegistrar />
      <UltronNav googleStatus={googleStatus} />

      <main className="mx-auto w-full max-w-5xl flex-1 space-y-5 px-3 py-6 sm:px-6">
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#ff3046]/30 bg-[#070810]/95 p-5">
          <div>
            <div className="flex items-center gap-2">
              <MessageCircle className="h-5 w-5 text-[#00e5ff]" />
              <h1 className="font-[family-name:var(--font-orbitron)] text-lg font-bold tracking-wider text-white">
                OMNICHANNEL COMMS &amp; CALLS
              </h1>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              Encrypted cross-device inbox &amp; call logs. Ultron drafts replies for your explicit approval before dispatching.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {googleStatus?.connected && !googleStatus.hasGmailAccess && (
              <a
                href="/api/auth/google?gmail=1&write=1&next=/comms"
                className="rounded-xl border border-[#ff3046]/50 bg-[#ff3046]/15 px-3 py-2 text-xs font-mono text-[#ff6b7d] hover:bg-[#ff3046]/25"
              >
                Connect Gmail Scope
              </a>
            )}
            <button
              type="button"
              onClick={loadComms}
              disabled={loading}
              className="flex items-center gap-1.5 rounded-xl border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-3 py-2 text-xs font-mono text-[#00e5ff] hover:bg-[#00e5ff]/20 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
              />
              <span>Sync Inbox</span>
            </button>
          </div>
        </section>

        {channels && (
          <section className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-7">
            {(Object.keys(CHANNEL_LABELS) as CommsChannel[]).map((ch) => {
              const active = channels[ch];
              return (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setFilter(filter === ch ? "all" : ch)}
                  className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs font-mono transition cursor-pointer ${
                    filter === ch
                      ? "border-[#00e5ff] bg-[#00e5ff]/15 text-white"
                      : "border-white/10 bg-[#070810] text-zinc-300 hover:border-white/25"
                  }`}
                >
                  <span className="truncate">{CHANNEL_LABELS[ch]}</span>
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${
                      active
                        ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                        : "bg-zinc-600"
                    }`}
                  />
                </button>
              );
            })}
          </section>
        )}

        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-300">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs font-mono text-emerald-300">
            {notice}
          </div>
        )}

        <section className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="space-y-3 lg:col-span-2">
            <div className="flex items-center justify-between">
              <h2 className="font-[family-name:var(--font-orbitron)] text-xs font-bold uppercase tracking-wider text-zinc-300">
                Inbound Feed ({filteredItems.length})
              </h2>
              {filter !== "all" && (
                <button
                  type="button"
                  onClick={() => setFilter("all")}
                  className="text-xs font-mono text-[#00e5ff] hover:underline cursor-pointer"
                >
                  Show All Channels
                </button>
              )}
            </div>

            {loading && items.length === 0 ? (
              <div className="flex items-center justify-center rounded-2xl border border-white/10 bg-[#070810] p-10 text-xs font-mono text-zinc-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin text-[#ff3046]" />
                Decrypting vault comms...
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-[#070810] p-6 text-xs text-zinc-400 space-y-2">
                <p className="font-semibold text-white">No messages or calls logged yet.</p>
                <p>
                  Connect Gmail in Google Hub or point your Telegram, Meta (WhatsApp/IG/FB), and Twilio SMS/Voice webhooks to{" "}
                  <code className="text-[#00e5ff]">/api/webhooks/*</code>.
                </p>
              </div>
            ) : (
              filteredItems.map((item) => {
                const draftVal = draftEdits[item.id] ?? item.draftReply ?? "";
                return (
                  <div
                    key={item.id}
                    className="space-y-3 rounded-2xl border border-white/10 bg-[#080912]/95 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="inline-flex items-center gap-1 rounded-full border border-[#00e5ff]/40 bg-[#00e5ff]/10 px-2.5 py-0.5 text-[10px] font-mono uppercase text-[#00e5ff]">
                          {item.channel === "voice_call" ? (
                            <PhoneCall className="h-3 w-3" />
                          ) : (
                            <Mail className="h-3 w-3" />
                          )}
                          {CHANNEL_LABELS[item.channel]}
                        </span>
                        <span className="text-xs font-semibold text-white">
                          {item.direction === "outbound"
                            ? `To: ${item.to || item.from}`
                            : item.from}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 text-[10px] font-mono text-zinc-500">
                        {item.status === "replied" && (
                          <span className="inline-flex items-center gap-1 text-emerald-400">
                            <CheckCircle2 className="h-3 w-3" />
                            REPLIED
                          </span>
                        )}
                        <span suppressHydrationWarning>
                          {new Date(item.timestamp).toLocaleString("en-IN", {
                            timeZone: "Asia/Kolkata",
                          })}
                        </span>
                      </div>
                    </div>

                    {item.subject && (
                      <p className="text-xs font-medium text-zinc-300">
                        {item.subject}
                      </p>
                    )}

                    <p className="whitespace-pre-wrap text-sm text-zinc-200 leading-relaxed">
                      {item.body}
                    </p>

                    {item.direction === "inbound" &&
                      item.channel !== "voice_call" && (
                        <div className="space-y-2 border-t border-white/10 pt-3">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={draftingId === item.id}
                              onClick={() => handleDraftReply(item)}
                              className="flex items-center gap-1.5 rounded-lg border border-[#ff3046]/50 bg-[#ff3046]/15 px-3 py-1.5 text-xs font-mono text-white hover:bg-[#ff3046]/30 disabled:opacity-50 cursor-pointer"
                            >
                              {draftingId === item.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Sparkles className="h-3.5 w-3.5 text-[#ff3046]" />
                              )}
                              <span>Draft AI Reply</span>
                            </button>
                          </div>

                          {(draftVal || draftingId === item.id) && (
                            <div className="space-y-2">
                              <textarea
                                value={draftVal}
                                onChange={(e) =>
                                  setDraftEdits((prev) => ({
                                    ...prev,
                                    [item.id]: e.target.value,
                                  }))
                                }
                                rows={3}
                                placeholder="Edit Ultron's reply before approving..."
                                className="w-full rounded-xl border border-white/15 bg-black/75 p-2.5 text-xs text-zinc-100 focus:border-[#00e5ff]/60 focus:outline-none"
                              />
                              <button
                                type="button"
                                disabled={
                                  !draftVal.trim() || sendingId === item.id
                                }
                                onClick={() => handleSendReply(item)}
                                className="flex items-center gap-1.5 rounded-lg bg-[#00e5ff] px-3.5 py-1.5 text-xs font-semibold text-black hover:bg-[#33ebff] disabled:opacity-45 cursor-pointer"
                              >
                                {sendingId === item.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Send className="h-3.5 w-3.5" />
                                )}
                                <span>Approve &amp; Send</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                  </div>
                );
              })
            )}
          </div>

          <div className="space-y-4">
            <form
              onSubmit={handleComposeSend}
              className="space-y-3 rounded-2xl border border-[#00e5ff]/25 bg-[#070810] p-4"
            >
              <div className="flex items-center gap-2">
                <Send className="h-4 w-4 text-[#00e5ff]" />
                <h2 className="font-[family-name:var(--font-orbitron)] text-xs font-bold uppercase tracking-wider text-white">
                  Direct Dispatch
                </h2>
              </div>

              <select
                value={composeChannel}
                onChange={(e) =>
                  setComposeChannel(
                    e.target.value as Exclude<CommsChannel, "voice_call">
                  )
                }
                className="w-full rounded-xl border border-white/15 bg-black px-3 py-2 text-xs font-mono text-[#00e5ff] focus:outline-none"
              >
                <option value="gmail">Gmail</option>
                <option value="whatsapp">WhatsApp Cloud</option>
                <option value="telegram">Telegram</option>
                <option value="sms">Twilio SMS</option>
                <option value="instagram">Instagram DM</option>
                <option value="facebook">Facebook Messenger</option>
              </select>

              <input
                type="text"
                value={composeTo}
                onChange={(e) => setComposeTo(e.target.value)}
                placeholder={
                  composeChannel === "gmail"
                    ? "Recipient email..."
                    : composeChannel === "sms" || composeChannel === "whatsapp"
                      ? "Phone number (+91...)"
                      : "Chat / Recipient ID..."
                }
                className="w-full rounded-xl border border-white/15 bg-black/75 px-3 py-2 text-xs text-white placeholder:text-zinc-600 focus:outline-none"
              />

              {composeChannel === "gmail" && (
                <input
                  type="text"
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                  placeholder="Email subject..."
                  className="w-full rounded-xl border border-white/15 bg-black/75 px-3 py-2 text-xs text-white placeholder:text-zinc-600 focus:outline-none"
                />
              )}

              <textarea
                value={composeBody}
                onChange={(e) => setComposeBody(e.target.value)}
                rows={4}
                placeholder="Message to send..."
                className="w-full rounded-xl border border-white/15 bg-black/75 p-3 text-xs text-white placeholder:text-zinc-600 focus:outline-none"
              />

              <button
                type="submit"
                disabled={composing || !composeTo.trim() || !composeBody.trim()}
                className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#ff3046] py-2 text-xs font-semibold text-white hover:bg-[#ff475b] disabled:opacity-45 cursor-pointer"
              >
                {composing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>Send Approved Message</span>
              </button>
            </form>

            <div className="space-y-2 rounded-2xl border border-white/10 bg-[#070810] p-4 text-[11px] font-mono text-zinc-400">
              <div className="flex items-center gap-1.5 text-emerald-300">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>SIGNED WEBHOOK ENDPOINTS</span>
              </div>
              <p className="text-zinc-500">
                Set these on your Vercel HTTPS domain:
              </p>
              <ul className="space-y-1 text-zinc-300">
                <li>&bull; Telegram: <code>/api/webhooks/telegram</code></li>
                <li>&bull; Meta (WA/IG/FB): <code>/api/webhooks/meta</code></li>
                <li>&bull; Twilio SMS: <code>/api/webhooks/twilio-sms</code></li>
                <li>&bull; Twilio Voice: <code>/api/webhooks/twilio-voice</code></li>
              </ul>
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}

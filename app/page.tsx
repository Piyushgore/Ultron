"use client";

import {
  Languages,
  Radio,
  Send,
  Sparkles,
  Trash2,
  TrendingUp,
  Users,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AgentStatusCard } from "@/components/AgentStatusCard";
import { BootSequenceOverlay } from "@/components/BootSequenceOverlay";
import { MeetingModeModal } from "@/components/MeetingModeModal";
import { MessageRenderer } from "@/components/MessageRenderer";
import { MorningBriefModal } from "@/components/MorningBriefModal";
import { PwaRegistrar } from "@/components/PwaRegistrar";
import { type CoreState, UltronCore } from "@/components/UltronCore";
import { UltronNav } from "@/components/UltronNav";
import {
  type BootReadinessReport,
  createCheckingBootReport,
  markBootSequenceCompleted,
  prefersReducedMotion,
  runBootReadinessChecks,
  shouldRunBootSequence,
} from "@/lib/client/boot-readiness";
import {
  type ComputerProposalUiState,
  fetchComputerTaskStatus,
  isComputerProposalExpired,
  submitComputerProposalApproval,
} from "@/lib/client/computer-proposal-client";
import {
  mergeMemories,
  persistMemories,
  readClientMemories,
  syncLoadMemories,
} from "@/lib/client/memory-client";
import { useAudioCore } from "@/lib/client/use-audio-core";
import { useUltronSpeech } from "@/lib/client/use-speech";
import type {
  CalendarProposal,
  CallProposal,
  ChatMessage,
  CommsReplyProposal,
  ComputerProposal,
  GoogleStatus,
  MeetingSummaryResult,
  MemoryItem,
  VoiceLangMode,
} from "@/lib/types";

const CHAT_STORAGE_KEY = "ultron_chat_history_v1";
const MUTE_STORAGE_KEY = "ultron_muted_v1";

const WELCOME_MESSAGE: ChatMessage = {
  id: "ultron-welcome",
  role: "assistant",
  content: "Systems online, Sir",
  timestamp: "2026-01-01T00:00:00.000Z",
};

export default function HomePage() {
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_MESSAGE]);
  const [inputText, setInputText] = useState("");
  const [isThinking, setIsThinking] = useState(false);
  const [muted, setMuted] = useState(false);
  const [wakeWordEnabled, setWakeWordEnabled] = useState(false);
  const [langMode, setLangMode] = useState<VoiceLangMode>("auto");
  const [meetingOpen, setMeetingOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState(false);
  const [googleStatus, setGoogleStatus] = useState<GoogleStatus | null>(null);
  const [apiBanner, setApiBanner] = useState<string | null>(null);
  const [computerUiByMsgId, setComputerUiByMsgId] = useState<
    Record<string, ComputerProposalUiState>
  >({});
  const [bootVisible, setBootVisible] = useState(false);
  const [bootReport, setBootReport] = useState<BootReadinessReport>(() =>
    createCheckingBootReport(0)
  );
  const [reducedMotion, setReducedMotion] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const memoriesRef = useRef<MemoryItem[]>(memories);
  const messagesRef = useRef<ChatMessage[]>(messages);
  const mutedRef = useRef<boolean>(muted);
  const isThinkingRef = useRef<boolean>(isThinking);
  const chatHydratedRef = useRef<boolean>(false);
  const inFlightComputerRef = useRef<Set<string>>(new Set());
  const bootInitStartedRef = useRef<boolean>(false);
  const bootTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    memoriesRef.current = memories;
  }, [memories]);

  useEffect(() => {
    isThinkingRef.current = isThinking;
  }, [isThinking]);

  useEffect(() => {
    messagesRef.current = messages;
    try {
      const toStore = messages.slice(-40);
      window.localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(toStore));
    } catch {
      return;
    }
    if (chatHydratedRef.current) {
      const syncable = messages.filter((m) => m.id !== "ultron-welcome").slice(-60);
      fetch("/api/chat-history", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: syncable }),
      }).catch(() => undefined);
    }
  }, [messages]);

  useEffect(() => {
    mutedRef.current = muted;
    try {
      window.localStorage.setItem(MUTE_STORAGE_KEY, muted ? "1" : "0");
    } catch {
      return;
    }
  }, [muted]);

  const {
    isSpeaking,
    audioLevel,
    ttsError,
    speakText,
    stopSpeaking,
    unlockAudio,
  } = useAudioCore();

  useEffect(() => {
    let active = true;
    Promise.resolve().then(() => {
      if (!active) {
        return;
      }
      setMemories(readClientMemories());
      try {
        const savedMute = window.localStorage.getItem(MUTE_STORAGE_KEY);
        if (savedMute === "1") {
          setMuted(true);
        }
        const savedChat = window.localStorage.getItem(CHAT_STORAGE_KEY);
        if (savedChat) {
          const parsed = JSON.parse(savedChat);
          if (Array.isArray(parsed) && parsed.length > 0) {
            setMessages(parsed);
          }
        }
      } catch {
        return;
      }
    });

    syncLoadMemories().then((loaded) => {
      if (active) {
        setMemories(loaded);
      }
    });

    fetch("/api/chat-history", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((res) => {
        if (!active) return;
        if (res && Array.isArray(res.messages) && res.messages.length > 0) {
          setMessages([WELCOME_MESSAGE, ...res.messages]);
        }
        chatHydratedRef.current = true;
      })
      .catch(() => {
        chatHydratedRef.current = true;
      });

    const shouldBoot = shouldRunBootSequence();
    const isReduced = prefersReducedMotion();
    if (shouldBoot && !bootInitStartedRef.current) {
      Promise.resolve().then(() => {
        if (!active) return;
        setReducedMotion(isReduced);
        setBootReport(createCheckingBootReport());
        setBootVisible(true);
      });
    }

    if (!bootInitStartedRef.current) {
      bootInitStartedRef.current = true;
      runBootReadinessChecks()
        .then(({ report, healthPayload, googlePayload }) => {
          if (!active) return;
          if (googlePayload) {
            setGoogleStatus(googlePayload);
          }
          if (
            healthPayload &&
            !healthPayload.aiConfigured &&
            !healthPayload.geminiConfigured
          ) {
            setApiBanner(
              "GROQ_API_KEY and GEMINI_API_KEY are missing in .env.local. Add at least one to activate Ultron's brain."
            );
          }
          setBootReport(report);
          if (shouldBoot) {
            markBootSequenceCompleted();
            const delayMs = isReduced
              ? 150
              : report.overallState === "ONLINE"
                ? 550
                : 1_400;
            bootTimerRef.current = setTimeout(() => {
              if (active) {
                setBootVisible(false);
              }
            }, delayMs);
          }
        })
        .catch(() => {
          if (active && shouldBoot) {
            markBootSequenceCompleted();
            setBootVisible(false);
          }
        });
    }

    return () => {
      active = false;
      if (bootTimerRef.current) {
        clearTimeout(bootTimerRef.current);
        bootTimerRef.current = null;
      }
    };
  }, []);

  const handleDismissBoot = useCallback(() => {
    if (bootTimerRef.current) {
      clearTimeout(bootTimerRef.current);
      bootTimerRef.current = null;
    }
    markBootSequenceCompleted();
    setBootVisible(false);
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isThinking]);

  useEffect(() => {
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    const now = Date.now();
    for (const msg of messages) {
      const prop = msg.computerProposal;
      if (
        prop &&
        prop.status === "pending_approval" &&
        typeof prop.proposalExpiresAt === "number"
      ) {
        const remaining = prop.proposalExpiresAt - now;
        if (remaining <= 0) {
          const id = msg.id;
          timers.push(
            setTimeout(() => {
              setComputerUiByMsgId((prev) =>
                prev[id]?.expired
                  ? prev
                  : { ...prev, [id]: { ...prev[id], expired: true } }
              );
            }, 0)
          );
        } else {
          const id = msg.id;
          timers.push(
            setTimeout(() => {
              setComputerUiByMsgId((prev) => ({
                ...prev,
                [id]: { ...prev[id], expired: true },
              }));
            }, remaining + 50)
          );
        }
      }
    }
    return () => {
      for (const t of timers) {
        clearTimeout(t);
      }
    };
  }, [messages]);

  const sendMessage = useCallback(
    async (rawText: string) => {
      const trimmed = rawText.trim();
      if (!trimmed || isThinkingRef.current) {
        return;
      }

      unlockAudio();
      stopSpeaking();
      const priorMessages = messagesRef.current.filter(
        (m) => m.id !== "ultron-welcome"
      );
      const userMsg: ChatMessage = {
        id: `user-${Date.now()}`,
        role: "user",
        content: trimmed,
        timestamp: new Date().toISOString(),
      };

      const nextHistory = [...messagesRef.current, userMsg];
      setMessages(nextHistory);
      setInputText("");
      isThinkingRef.current = true;
      setIsThinking(true);

      try {
        const res = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: trimmed,
            history: priorMessages.slice(-10).map((m) => ({
              role: m.role,
              content: m.content,
            })),
            memories: memoriesRef.current,
          }),
        });

        const rawBody = await res.text();
        let data: Record<string, unknown> = {};
        try {
          data = rawBody ? JSON.parse(rawBody) : {};
        } catch {
          data = { error: rawBody || "Invalid response from Ultron core." };
        }
        if (!res.ok) {
          throw new Error(
            (typeof data.error === "string" && data.error) ||
              "Ultron core failed to respond."
          );
        }

        const newMemories: MemoryItem[] = Array.isArray(data.newMemories)
          ? (data.newMemories as MemoryItem[])
          : [];
        if (newMemories.length > 0) {
          const updated = mergeMemories(memoriesRef.current, newMemories);
          setMemories(updated);
          persistMemories(updated);
        }

        const replyText =
          typeof data.reply === "string" && data.reply.trim()
            ? data.reply
            : "Systems online, Boss.";
        const spokenText =
          typeof data.spokenReply === "string" ? data.spokenReply : replyText;

        const assistantMsg: ChatMessage = {
          id: `ultron-${Date.now()}`,
          role: "assistant",
          content: replyText,
          timestamp: new Date().toISOString(),
          memoriesSaved: newMemories.map((m) => m.content),
          calendarProposal:
            (data.calendarProposal as CalendarProposal | null) || null,
          commsProposal:
            (data.commsProposal as CommsReplyProposal | null) || null,
          callProposal: (data.callProposal as CallProposal | null) || null,
          computerProposal:
            (data.computerProposal as ComputerProposal | null) || null,
        };

        setMessages((prev) => [...prev, assistantMsg]);

        if (!mutedRef.current && spokenText) {
          speakText(spokenText);
        }
      } catch (err) {
        const errorText =
          err instanceof Error ? err.message : "Connection to Gemini failed.";
        setMessages((prev) => [
          ...prev,
          {
            id: `err-${Date.now()}`,
            role: "assistant",
            content: `System fault, Boss: ${errorText}`,
            timestamp: new Date().toISOString(),
          },
        ]);
      } finally {
        isThinkingRef.current = false;
        setIsThinking(false);
      }
    },
    [speakText, stopSpeaking, unlockAudio]
  );

  const handleWakeTriggered = useCallback(async () => {
    unlockAudio();
    if (!mutedRef.current) {
      void speakText("At your service, Sir");
      await new Promise((r) => setTimeout(r, 1150));
      stopSpeaking();
    }
  }, [speakText, stopSpeaking, unlockAudio]);

  const speech = useUltronSpeech({
    langMode,
    wakeWordEnabled: wakeWordEnabled && !meetingOpen,
    isBusy: isThinking || isSpeaking,
    onCommandFinal: sendMessage,
    onWakeTriggered: handleWakeTriggered,
  });

  useEffect(() => {
    if (!wakeWordEnabled || typeof navigator === "undefined" || !("wakeLock" in navigator)) {
      return;
    }
    let sentinel: { release: () => Promise<void> } | null = null;
    let active = true;

    const acquire = async () => {
      try {
        const nav = navigator as unknown as {
          wakeLock: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
        };
        if (active && document.visibilityState === "visible") {
          sentinel = await nav.wakeLock.request("screen");
        }
      } catch {
        return;
      }
    };

    void acquire();
    const onVis = () => {
      if (document.visibilityState === "visible") {
        void acquire();
      }
    };
    document.addEventListener("visibilitychange", onVis);

    return () => {
      active = false;
      document.removeEventListener("visibilitychange", onVis);
      if (sentinel) {
        sentinel.release().catch(() => undefined);
      }
    };
  }, [wakeWordEnabled]);

  const handleMicToggle = () => {
    unlockAudio();
    if (isSpeaking) {
      stopSpeaking();
    }
    if (speech.isListeningCommand) {
      speech.stopCommandListening();
    } else {
      speech.startCommandListening();
    }
  };

  const handleToggleMute = () => {
    if (!muted) {
      stopSpeaking();
    }
    setMuted((prev) => !prev);
  };

  const handleApproveCalendar = async (
    messageId: string,
    proposal: CalendarProposal
  ) => {
    try {
      const res = await fetch("/api/google/calendar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(proposal),
      });
      const data = await res.json();
      if (res.status === 403 && data.needsWriteScope) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId && m.calendarProposal
              ? {
                  ...m,
                  calendarProposal: {
                    ...m.calendarProposal,
                    status: "needs_write_scope",
                  },
                }
              : m
          )
        );
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || "Failed to add event.");
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId && m.calendarProposal
            ? {
                ...m,
                calendarProposal: {
                  ...m.calendarProposal,
                  status: "created",
                  eventLink: data.event?.htmlLink,
                },
              }
            : m
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Calendar error";
      setMessages((prev) => [
        ...prev,
        {
          id: `cal-err-${Date.now()}`,
          role: "assistant",
          content: `Calendar sync blocked, Boss: ${msg}`,
          timestamp: new Date().toISOString(),
        },
      ]);
    }
  };

  const handleDismissCalendar = (messageId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.calendarProposal
          ? {
              ...m,
              calendarProposal: { ...m.calendarProposal, status: "cancelled" },
            }
          : m
      )
    );
  };

  const handleApproveComms = async (
    messageId: string,
    proposal: CommsReplyProposal
  ) => {
    try {
      const res = await fetch("/api/comms/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(proposal),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to send message.");
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId && m.commsProposal
            ? {
                ...m,
                commsProposal: { ...m.commsProposal, status: "sent" },
              }
            : m
        )
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Comms send error";
      setMessages((prev) => [
        ...prev,
        {
          id: `comms-err-${Date.now()}`,
          role: "assistant",
          content: `Comms dispatch blocked, Boss: ${msg}`,
          timestamp: new Date().toISOString(),
        },
      ]);
    }
  };

  const handleDismissComms = (messageId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.commsProposal
          ? {
              ...m,
              commsProposal: { ...m.commsProposal, status: "cancelled" },
            }
          : m
      )
    );
  };

  const handleApproveCall = async (
    messageId: string,
    proposal: CallProposal
  ) => {
    try {
      const res = await fetch("/api/comms/call", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(proposal),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Failed to place AI call.");
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId && m.callProposal
            ? {
                ...m,
                callProposal: {
                  ...proposal,
                  status: "calling",
                  callSid: data.callSid,
                },
              }
            : m
        )
      );
      syncLoadMemories().then(setMemories).catch(() => undefined);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "AI call failed";
      setMessages((prev) => [
        ...prev,
        {
          id: `call-err-${Date.now()}`,
          role: "assistant",
          content: `Call blocked, Sir: ${msg}`,
          timestamp: new Date().toISOString(),
        },
      ]);
    }
  };

  const handleDismissCall = (messageId: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.callProposal
          ? {
              ...m,
              callProposal: { ...m.callProposal, status: "cancelled" },
            }
          : m
      )
    );
  };

  const handleToggleComputerHighRisk = (
    messageId: string,
    checked: boolean
  ) => {
    setComputerUiByMsgId((prev) => ({
      ...prev,
      [messageId]: { ...prev[messageId], highRiskAck: checked, error: null },
    }));
  };

  const handleApproveComputer = async (
    messageId: string,
    proposal: ComputerProposal
  ) => {
    const existingUi = computerUiByMsgId[messageId];
    if (existingUi?.submitting || inFlightComputerRef.current.has(messageId)) {
      return;
    }

    if (isComputerProposalExpired(proposal)) {
      setComputerUiByMsgId((prev) => ({
        ...prev,
        [messageId]: {
          ...prev[messageId],
          expired: true,
          error: "This proposal has expired. Ask ULTRON for a fresh one.",
        },
      }));
      return;
    }

    setComputerUiByMsgId((prev) => ({
      ...prev,
      [messageId]: { ...prev[messageId], submitting: true, error: null },
    }));

    const outcome = await submitComputerProposalApproval({
      messageId,
      proposal,
      uiState: existingUi,
      inFlightIds: inFlightComputerRef.current,
    });

    if (!outcome.ok) {
      if (outcome.duplicateBlocked) {
        return;
      }
      setComputerUiByMsgId((prev) => ({
        ...prev,
        [messageId]: {
          ...prev[messageId],
          submitting: false,
          expired: Boolean(outcome.markExpired || prev[messageId]?.expired),
          error: outcome.error,
        },
      }));
      if (outcome.clearToken) {
        setMessages((prev) =>
          prev.map((m) =>
            m.id === messageId && m.computerProposal
              ? {
                  ...m,
                  computerProposal: {
                    ...m.computerProposal,
                    proposalToken: undefined,
                  },
                }
              : m
          )
        );
      }
      return;
    }

    setComputerUiByMsgId((prev) => ({
      ...prev,
      [messageId]: { ...prev[messageId], submitting: false, error: null },
    }));
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.computerProposal
          ? {
              ...m,
              computerProposal: {
                ...m.computerProposal,
                status: "queued",
                taskId: outcome.taskId,
              },
            }
          : m
      )
    );
  };

  const handleRejectComputer = (messageId: string) => {
    if (inFlightComputerRef.current.has(messageId)) {
      return;
    }
    setComputerUiByMsgId((prev) => ({
      ...prev,
      [messageId]: { ...prev[messageId], rejected: true, error: null },
    }));
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId && m.computerProposal
          ? {
              ...m,
              computerProposal: {
                ...m.computerProposal,
                status: "cancelled",
                proposalToken: undefined,
              },
            }
          : m
      )
    );
  };

  const activeComputerTaskKey = messages
    .filter(
      (m) =>
        m.computerProposal?.taskId &&
        (m.computerProposal.status === "queued" ||
          m.computerProposal.status === "running")
    )
    .map((m) => `${m.id}:${m.computerProposal!.taskId!}`)
    .join("|");

  useEffect(() => {
    if (!activeComputerTaskKey) return;

    const activeTasks = activeComputerTaskKey.split("|").map((entry) => {
      const sep = entry.indexOf(":");
      return {
        messageId: entry.slice(0, sep),
        taskId: entry.slice(sep + 1),
      };
    });

    let cancelled = false;
    let inFlight = false;
    let pollCount = 0;
    const maxPolls = 60;

    const pollOnce = async () => {
      if (cancelled || inFlight || pollCount >= maxPolls) return;
      inFlight = true;
      pollCount += 1;
      try {
        for (const item of activeTasks) {
          if (cancelled) return;
          const live = await fetchComputerTaskStatus({ taskId: item.taskId });
          if (cancelled || !live) continue;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== item.messageId || !m.computerProposal) return m;
              if (
                m.computerProposal.status === live.status &&
                m.computerProposal.abortCode === live.abortCode
              ) {
                return m;
              }
              return {
                ...m,
                computerProposal: {
                  ...m.computerProposal,
                  status: live.status,
                  abortCode: live.abortCode,
                },
              };
            })
          );
        }
      } finally {
        inFlight = false;
      }
    };

    void pollOnce();
    const timer = setInterval(() => {
      if (pollCount >= maxPolls) {
        clearInterval(timer);
        return;
      }
      void pollOnce();
    }, 4_000);

    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeComputerTaskKey]);

  const handleMeetingSaved = (
    newMemories: MemoryItem[],
    summary: MeetingSummaryResult
  ) => {
    const updated = mergeMemories(memoriesRef.current, newMemories);
    setMemories(updated);
    persistMemories(updated);

    setMessages((prev) => [
      ...prev,
      {
        id: `mtg-${Date.now()}`,
        role: "assistant",
        content: `**Meeting Summary — ${summary.title}**\n\n${summary.summary}${
          summary.actionItems.length > 0
            ? `\n\n**Action Items:**\n${summary.actionItems
                .map((a) => `- ${a}`)
                .join("\n")}`
            : ""
        }`,
        timestamp: new Date().toISOString(),
        memoriesSaved: newMemories.map((m) => m.content),
      },
    ]);
  };

  const handleUpdateWatchlistMemory = (tickers: string[]) => {
    const now = new Date().toISOString();
    const withoutOld = memoriesRef.current.filter(
      (m) => m.category !== "watchlist"
    );
    const updated: MemoryItem[] = [
      ...withoutOld,
      {
        id: "watchlist-active",
        category: "watchlist",
        content: `Stock watchlist: ${tickers.join(", ")}`,
        source: "manual",
        createdAt: now,
        updatedAt: now,
      },
    ];
    setMemories(updated);
    persistMemories(updated);
  };

  const coreState: CoreState = meetingOpen
    ? "meeting"
    : speech.isListeningCommand
      ? "listening"
      : isThinking || speech.isTranscribing
        ? "thinking"
        : isSpeaking
          ? "speaking"
          : speech.isWakeActive
            ? "wake_standby"
            : "idle";

  const activeAudioLevel = isSpeaking
    ? audioLevel
    : speech.isListeningCommand
      ? speech.micLevel
      : 0;

  return (
    <div className="flex min-h-screen flex-col">
      {bootVisible && (
        <BootSequenceOverlay
          report={bootReport}
          reducedMotion={reducedMotion}
          onDismiss={handleDismissBoot}
        />
      )}
      <PwaRegistrar />
      <UltronNav
        muted={muted}
        onToggleMute={handleToggleMute}
        googleStatus={googleStatus}
      />

      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col px-3 pb-6 pt-2 sm:px-6">
        {apiBanner && (
          <div className="mb-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2 text-xs font-mono text-amber-200">
            {apiBanner}
          </div>
        )}

        <section className="relative rounded-3xl border border-[#ff3046]/25 bg-[#06060b]/80 px-4 py-4 shadow-[0_0_60px_rgba(255,48,70,0.08)] backdrop-blur-md">
          <UltronCore
            state={coreState}
            audioLevel={activeAudioLevel}
            interimTranscript={speech.interimTranscript}
            speechSupported={speech.supported}
            onMicToggle={handleMicToggle}
            onStopSpeaking={stopSpeaking}
          />

          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <button
              type="button"
              onClick={handleToggleMute}
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-mono transition cursor-pointer ${
                muted
                  ? "border-amber-400/50 bg-amber-400/15 text-amber-200"
                  : "border-[#00e5ff]/35 bg-[#00e5ff]/10 text-[#00e5ff]"
              }`}
            >
              {muted ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              <span>{muted ? "Muted (Text-Only)" : "Voice Active"}</span>
            </button>

            <button
              type="button"
              onClick={() => setWakeWordEnabled((v) => !v)}
              disabled={!speech.webSpeechSupported}
              title={
                speech.webSpeechSupported
                  ? 'Toggle hands-free "Hey Ultron" wake listener'
                  : "Continuous wake-word requires browser Web Speech API; use Mic button instead"
              }
              className={`flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-mono transition cursor-pointer disabled:opacity-40 ${
                wakeWordEnabled
                  ? "border-[#ff3046]/60 bg-[#ff3046]/20 text-white shadow-[0_0_16px_rgba(255,48,70,0.3)]"
                  : "border-white/15 bg-black/50 text-zinc-400 hover:text-white"
              }`}
            >
              <Radio className="h-3.5 w-3.5" />
              <span>&ldquo;Hey Ultron&rdquo; {wakeWordEnabled ? "ON" : "OFF"}</span>
            </button>

            <div className="flex items-center gap-1 rounded-full border border-white/15 bg-black/50 px-2 py-1 text-xs font-mono">
              <Languages className="h-3.5 w-3.5 text-[#00e5ff]" />
              <select
                value={langMode}
                onChange={(e) => setLangMode(e.target.value as VoiceLangMode)}
                aria-label="Speech Recognition Language"
                className="bg-transparent text-xs text-zinc-200 focus:outline-none cursor-pointer"
              >
                <option value="auto" className="bg-[#090910]">
                  EN / Hinglish
                </option>
                <option value="mr-IN" className="bg-[#090910]">
                  मराठी (Marathi)
                </option>
                <option value="hi-IN" className="bg-[#090910]">
                  हिन्दी (Hindi)
                </option>
              </select>
            </div>

            <button
              type="button"
              onClick={() => setMeetingOpen(true)}
              className="flex items-center gap-1.5 rounded-full border border-[#ff3046]/45 bg-[#ff3046]/15 px-3.5 py-1.5 text-xs font-mono text-white hover:bg-[#ff3046]/25 cursor-pointer"
            >
              <Users className="h-3.5 w-3.5 text-[#ff3046]" />
              <span>Meeting Mode</span>
            </button>

            <button
              type="button"
              onClick={() => setBriefOpen(true)}
              className="flex items-center gap-1.5 rounded-full border border-[#00e5ff]/45 bg-[#00e5ff]/15 px-3.5 py-1.5 text-xs font-mono text-[#00e5ff] hover:bg-[#00e5ff]/25 cursor-pointer"
            >
              <TrendingUp className="h-3.5 w-3.5" />
              <span>Morning Brief</span>
            </button>
          </div>

          {(speech.speechError || ttsError) && (
            <p className="mt-2 text-center text-xs font-mono text-amber-300">
              {speech.speechError || ttsError}
            </p>
          )}
        </section>

        <AgentStatusCard />

        <section className="mt-4 flex flex-1 flex-col rounded-3xl border border-white/10 bg-[#05050a]/90 p-3 sm:p-5">
          <div className="mb-3 flex items-center justify-between border-b border-white/10 pb-2.5">
            <div className="flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-zinc-400">
              <Sparkles className="h-3.5 w-3.5 text-[#ff3046]" />
              <span>Neural Transcript &bull; {memories.length} Memories Active</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setMessages([WELCOME_MESSAGE]);
                fetch("/api/chat-history", { method: "DELETE" }).catch(
                  () => undefined
                );
              }}
              className="flex items-center gap-1 text-[11px] font-mono text-zinc-500 hover:text-[#ff3046] cursor-pointer"
            >
              <Trash2 className="h-3 w-3" />
              <span>Clear Chat</span>
            </button>
          </div>

          <div className="flex-1 space-y-4 overflow-y-auto pr-1 max-h-[420px] min-h-[220px]">
            {messages.map((msg) => (
              <MessageRenderer
                key={msg.id}
                message={msg}
                computerUiState={computerUiByMsgId[msg.id]}
                onApproveCalendar={handleApproveCalendar}
                onDismissCalendar={handleDismissCalendar}
                onApproveComms={handleApproveComms}
                onDismissComms={handleDismissComms}
                onApproveCall={handleApproveCall}
                onDismissCall={handleDismissCall}
                onToggleComputerHighRisk={handleToggleComputerHighRisk}
                onApproveComputer={handleApproveComputer}
                onRejectComputer={handleRejectComputer}
              />
            ))}
            {isThinking && (
              <div className="flex items-center gap-2 px-2 text-xs font-mono text-[#00e5ff]">
                <span className="h-2 w-2 rounded-full bg-[#ff3046] animate-ping" />
                <span>ULTRON is computing response...</span>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(inputText);
            }}
            className="mt-4 flex items-center gap-2 rounded-2xl border border-white/15 bg-black/75 p-2 focus-within:border-[#ff3046]/60"
          >
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder='Type or speak: "meeting kal 4 baje set karo" / "EMPOWERLIFE4U reel idea"...'
              className="flex-1 bg-transparent px-2.5 py-1.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!inputText.trim() || isThinking}
              className="flex items-center gap-1.5 rounded-xl bg-[#ff3046] px-4 py-2 text-xs font-semibold text-white hover:bg-[#ff475b] disabled:opacity-40 cursor-pointer"
            >
              <Send className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Send</span>
            </button>
          </form>
        </section>
      </main>

      <MeetingModeModal
        open={meetingOpen}
        langMode={langMode}
        memories={memories}
        onClose={() => setMeetingOpen(false)}
        onSavedToMemory={handleMeetingSaved}
      />

      <MorningBriefModal
        open={briefOpen}
        memories={memories}
        muted={muted}
        onClose={() => setBriefOpen(false)}
        onSpeak={(text) => {
          if (!muted) {
            speakText(text);
          }
        }}
        onUpdateWatchlistMemory={handleUpdateWatchlistMemory}
      />
    </div>
  );
}

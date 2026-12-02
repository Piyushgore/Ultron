"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Brain,
  Cpu,
  Download,
  Globe,
  Lock,
  MessageSquare,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useState } from "react";
import type { GoogleStatus } from "@/lib/types";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function UltronNav(props: {
  muted?: boolean;
  onToggleMute?: () => void;
  googleStatus?: GoogleStatus | null;
}) {
  const pathname = usePathname();
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    const handler = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const handleInstall = async () => {
    if (!installPrompt) {
      return;
    }
    await installPrompt.prompt();
    await installPrompt.userChoice;
    setInstallPrompt(null);
  };

  const handleLock = async () => {
    await fetch("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    window.location.reload();
  };

  const navItems = [
    { href: "/", label: "Core", icon: Cpu },
    { href: "/comms", label: "Comms", icon: MessageSquare },
    { href: "/memory", label: "Memory", icon: Brain },
    { href: "/hub", label: "Google Hub", icon: Globe },
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-[#ff3046]/20 bg-[#040409]/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-5xl items-center justify-between gap-2 px-3 py-2.5 sm:px-6">
        <Link href="/" className="flex items-center gap-2.5 group">
          <span className="relative flex h-8 w-8 items-center justify-center rounded-full border border-[#ff3046]/60 bg-[#ff3046]/15 shadow-[0_0_16px_rgba(255,48,70,0.45)]">
            <span className="h-3 w-3 rounded-full bg-[#ff3046] shadow-[0_0_10px_#ff3046]" />
            <span className="absolute inset-0 rounded-full border border-[#00e5ff]/40 animate-ultron-spin" />
          </span>
          <div className="flex flex-col">
            <span className="font-[family-name:var(--font-orbitron)] text-sm font-bold tracking-[0.22em] text-white sm:text-base">
              ULTRON
            </span>
            <span className="text-[10px] font-mono uppercase tracking-widest text-[#00e5ff]/80">
              Piyush // SYBSc CS
            </span>
          </div>
        </Link>

        <nav className="flex items-center gap-1 rounded-full border border-white/10 bg-black/60 p-1">
          {navItems.map((item) => {
            const active = pathname === item.href;
            const Icon = item.icon;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? "bg-[#ff3046]/20 text-white border border-[#ff3046]/50 shadow-[0_0_12px_rgba(255,48,70,0.3)]"
                    : "text-zinc-400 hover:text-white hover:bg-white/5"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="flex items-center gap-2">
          {typeof props.muted === "boolean" && props.onToggleMute && (
            <button
              type="button"
              onClick={props.onToggleMute}
              title={
                props.muted
                  ? "Text-Only Mode (ElevenLabs muted)"
                  : "Voice Output Active (Click to mute)"
              }
              className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-mono transition-all cursor-pointer ${
                props.muted
                  ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                  : "border-[#00e5ff]/40 bg-[#00e5ff]/10 text-[#00e5ff] shadow-[0_0_12px_rgba(0,229,255,0.2)]"
              }`}
            >
              {props.muted ? (
                <VolumeX className="h-3.5 w-3.5" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">
                {props.muted ? "TEXT ONLY" : "VOICE ON"}
              </span>
            </button>
          )}

          {installPrompt && (
            <button
              type="button"
              onClick={handleInstall}
              className="flex items-center gap-1 rounded-full border border-[#00e5ff]/50 bg-[#00e5ff]/15 px-2.5 py-1.5 text-xs font-medium text-[#00e5ff] hover:bg-[#00e5ff]/25 cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Install</span>
            </button>
          )}

          {props.googleStatus && (
            <Link
              href="/hub"
              className={`hidden sm:flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-xs font-mono transition-all ${
                props.googleStatus.connected
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-white/15 bg-white/5 text-zinc-400 hover:border-[#00e5ff]/40 hover:text-white"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  props.googleStatus.connected
                    ? "bg-emerald-400 shadow-[0_0_8px_#34d399]"
                    : "bg-zinc-500"
                }`}
              />
              <span>
                {props.googleStatus.connected ? "GOOGLE LINKED" : "CONNECT GOOGLE"}
              </span>
            </Link>
          )}

          <button
            type="button"
            onClick={handleLock}
            title="Lock Ultron Vault"
            className="flex items-center gap-1 rounded-full border border-[#ff3046]/35 bg-[#ff3046]/10 px-2.5 py-1.5 text-xs font-mono text-[#ff6b7d] hover:bg-[#ff3046]/25 hover:text-white cursor-pointer"
          >
            <Lock className="h-3.5 w-3.5" />
            <span className="hidden lg:inline">LOCK</span>
          </button>
        </div>
      </div>
    </header>
  );
}

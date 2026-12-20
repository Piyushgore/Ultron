"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Brain,
  Cpu,
  Download,
  Film,
  Globe,
  Lock,
  Menu,
  MessageSquare,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ULTRON_NAV_ITEMS, isNavItemActive } from "@/lib/navigation";
import type { GoogleStatus } from "@/lib/types";

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const NAV_ICONS: Record<string, typeof Cpu> = {
  "/": Cpu,
  "/comms": MessageSquare,
  "/memory": Brain,
  "/hub": Globe,
  "/studio": Film,
};

export function UltronNav(props: {
  muted?: boolean;
  onToggleMute?: () => void;
  googleStatus?: GoogleStatus | null;
}) {
  const pathname = usePathname() || "/";
  const router = useRouter();
  const navTimerRef = useRef<number | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [installPrompt, setInstallPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);

  useEffect(() => {
    return () => {
      if (navTimerRef.current !== null) {
        window.clearTimeout(navTimerRef.current);
        navTimerRef.current = null;
      }
    };
  }, [pathname]);

  const handleNavClick = useCallback(
    (e: React.MouseEvent<HTMLAnchorElement>, href: string) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.button !== 0
      ) {
        return;
      }
      setMobileMenuOpen(false);
      if (href === pathname) {
        return;
      }
      e.preventDefault();
      router.push(href);
      if (navTimerRef.current !== null) {
        window.clearTimeout(navTimerRef.current);
      }
      navTimerRef.current = window.setTimeout(() => {
        if (window.location.pathname !== href) {
          window.location.assign(href);
        }
      }, 400);
    },
    [pathname, router]
  );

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

  return (
    <header className="sticky top-0 z-50 border-b border-[#ff3046]/25 bg-[#040409]/92 backdrop-blur-xl">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-2 px-3 py-2.5 sm:px-6">
        <Link
          href="/"
          onClick={(e) => handleNavClick(e, "/")}
          className="flex items-center gap-3 group shrink-0"
        >
          <span className="relative flex h-9 w-9 items-center justify-center rounded-xl border border-[#ff3046]/60 bg-gradient-to-br from-[#160810] via-[#090a14] to-[#05141d] shadow-[0_0_18px_rgba(255,48,70,0.45),inset_0_0_10px_rgba(0,229,255,0.2)] transition-transform duration-300 group-hover:scale-105">
            <svg
              viewBox="0 0 36 36"
              className="h-6 w-6"
              fill="none"
              aria-hidden="true"
            >
              <polygon
                points="18,2 31,9.5 31,26.5 18,34 5,26.5 5,9.5"
                stroke="#00e5ff"
                strokeOpacity="0.65"
                strokeWidth="1.4"
                fill="rgba(0,229,255,0.06)"
              />
              <path
                d="M10 14.5 L16 17.5 L14 21.5 L9.5 19 Z"
                fill="#ff3046"
              />
              <path
                d="M26 14.5 L20 17.5 L22 21.5 L26.5 19 Z"
                fill="#ff3046"
              />
              <path
                d="M13 25.5 L18 28 L23 25.5"
                stroke="#00e5ff"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle cx="18" cy="11.5" r="2.1" fill="#00e5ff" />
            </svg>
          </span>
          <div className="flex flex-col">
            <span className="font-[family-name:var(--font-orbitron)] text-sm font-extrabold tracking-[0.26em] text-white sm:text-base drop-shadow-[0_0_8px_rgba(255,48,70,0.35)]">
              U.L.T.R.O.N
            </span>
            <span className="text-[10px] font-mono uppercase tracking-[0.18em] text-[#00e5ff]/85">
              STARK PROTOCOL // PEACEKEEPER AI
            </span>
          </div>
        </Link>

        {/* Persistent Desktop Navigation */}
        <nav
          aria-label="Primary Navigation"
          className="hidden md:flex items-center gap-1 rounded-full border border-white/10 bg-black/60 p-1"
        >
          {ULTRON_NAV_ITEMS.map((item) => {
            const active = isNavItemActive(pathname, item.href);
            const Icon = NAV_ICONS[item.href] || Cpu;
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={(e) => handleNavClick(e, item.href)}
                aria-current={active ? "page" : undefined}
                className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-all ${
                  active
                    ? "bg-[#ff3046]/20 text-white border border-[#ff3046]/50 shadow-[0_0_12px_rgba(255,48,70,0.3)]"
                    : "text-zinc-400 hover:text-white hover:bg-white/5"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{item.label}</span>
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
                  ? "Text-Only Mode (Muted)"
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
              <span className="hidden lg:inline">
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

          {/* Responsive Mobile Menu Toggle */}
          <button
            type="button"
            aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
            aria-expanded={mobileMenuOpen}
            aria-controls="ultron-mobile-nav"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
            className="flex md:hidden items-center justify-center rounded-full border border-white/15 bg-black/60 p-2 text-zinc-200 hover:text-white cursor-pointer"
          >
            {mobileMenuOpen ? (
              <X className="h-4 w-4" />
            ) : (
              <Menu className="h-4 w-4" />
            )}
          </button>
        </div>
      </div>

      {/* Responsive Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <nav
          id="ultron-mobile-nav"
          aria-label="Mobile Navigation"
          className="md:hidden border-t border-white/10 bg-[#05050b]/95 px-3 py-3 space-y-1.5"
        >
          {ULTRON_NAV_ITEMS.map((item) => {
            const active = isNavItemActive(pathname, item.href);
            const Icon = NAV_ICONS[item.href] || Cpu;
            return (
              <Link
                key={`mob-${item.href}`}
                href={item.href}
                aria-current={active ? "page" : undefined}
                onClick={(e) => handleNavClick(e, item.href)}
                className={`flex items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-all ${
                  active
                    ? "bg-[#ff3046]/20 text-white border border-[#ff3046]/50"
                    : "text-zinc-300 hover:text-white hover:bg-white/5 border border-transparent"
                }`}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4 text-[#00e5ff]" />
                  <span>{item.label}</span>
                </span>
                <span className="text-[10px] font-mono text-zinc-400">
                  {item.description}
                </span>
              </Link>
            );
          })}
        </nav>
      )}
    </header>
  );
}

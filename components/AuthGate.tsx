"use client";

import { KeyRound, Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { GlobalVoipCallConsole } from "@/components/GlobalVoipCallConsole";

interface SessionState {
  loading: boolean;
  authenticated: boolean;
  passcodeConfigured: boolean;
  authEnforced: boolean;
}

export function AuthGate({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<SessionState>({
    loading: true,
    authenticated: false,
    passcodeConfigured: false,
    authEnforced: true,
  });
  const [passcode, setPasscode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkSession = useCallback(async () => {
    try {
      const res = await fetch("/api/auth/session", { cache: "no-store" });
      const data = await res.json();
      setSession({
        loading: false,
        authenticated: Boolean(data.authenticated),
        passcodeConfigured: Boolean(data.passcodeConfigured),
        authEnforced: Boolean(data.authEnforced),
      });
    } catch {
      setSession({
        loading: false,
        authenticated: false,
        passcodeConfigured: true,
        authEnforced: true,
      });
    }
  }, []);

  useEffect(() => {
    const id = setTimeout(() => {
      void checkSession();
    }, 0);
    return () => clearTimeout(id);
  }, [checkSession]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcode.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/unlock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passcode }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || "Access denied.");
      }
      setPasscode("");
      setSession((prev) => ({ ...prev, authenticated: true }));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed.");
    } finally {
      setSubmitting(false);
    }
  };

  if (session.loading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#030306] text-xs font-mono tracking-[0.22em] text-[#00e5ff]">
        <Loader2 className="h-7 w-7 animate-spin text-[#ff3046]" />
        <span>VERIFYING NEURAL CLEARANCE...</span>
      </div>
    );
  }

  if (!session.authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#030306] px-4">
        <div className="w-full max-w-md rounded-3xl border border-[#ff3046]/40 bg-[#070810]/95 p-7 shadow-[0_0_70px_rgba(255,48,70,0.2)]">
          <div className="flex flex-col items-center text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full border border-[#ff3046]/60 bg-[#ff3046]/15 shadow-[0_0_30px_rgba(255,48,70,0.4)]">
              <ShieldCheck className="h-8 w-8 text-[#ff3046]" />
            </div>
            <h1 className="font-[family-name:var(--font-orbitron)] text-lg font-bold tracking-[0.22em] text-white">
              ULTRON VAULT LOCKED
            </h1>
            <p className="mt-1.5 text-xs font-mono text-[#00e5ff]/85">
              AES-256-GCM ENCRYPTED CORE // BOSS CLEARANCE REQUIRED
            </p>
          </div>

          {!session.passcodeConfigured ? (
            <div className="mt-6 rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-200 space-y-2">
              <div className="flex items-center gap-2 font-mono font-semibold text-amber-300">
                <ShieldAlert className="h-4 w-4 shrink-0" />
                <span>ULTRON_ACCESS_PASSCODE Not Set</span>
              </div>
              <p className="leading-relaxed">
                Production is fail-closed until you set{" "}
                <code className="text-white">ULTRON_ACCESS_PASSCODE</code> (or{" "}
                <code className="text-white">ULTRON_PASSCODE_HASH</code>) and{" "}
                <code className="text-white">APP_SESSION_SECRET</code> in your
                environment variables.
              </p>
            </div>
          ) : (
            <form onSubmit={handleUnlock} className="mt-6 space-y-4">
              <div>
                <label className="mb-1.5 block text-[11px] font-mono uppercase tracking-wider text-zinc-400">
                  Master Passcode
                </label>
                <div className="relative">
                  <KeyRound className="absolute left-3.5 top-3 h-4 w-4 text-[#ff3046]" />
                  <input
                    type="password"
                    value={passcode}
                    onChange={(e) => setPasscode(e.target.value)}
                    autoFocus
                    placeholder="Enter Boss passcode..."
                    className="w-full rounded-xl border border-white/15 bg-black/80 py-2.5 pl-10 pr-4 text-sm text-white placeholder:text-zinc-600 focus:border-[#ff3046]/70 focus:outline-none"
                  />
                </div>
              </div>

              {error && (
                <p className="rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs font-mono text-red-300">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={!passcode.trim() || submitting}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#ff3046] py-2.5 text-xs font-semibold uppercase tracking-wider text-white shadow-[0_0_24px_rgba(255,48,70,0.45)] hover:bg-[#ff475b] disabled:opacity-45 cursor-pointer"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <ShieldCheck className="h-4 w-4" />
                )}
                <span>{submitting ? "Verifying..." : "Unlock Ultron Core"}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {children}
      <GlobalVoipCallConsole />
    </>
  );
}

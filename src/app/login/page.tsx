"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { createClient } from "@/utils/supabase/client";
import { safeNext } from "@/lib/safe-next";
import { authErrorMessage } from "@/lib/auth-errors";
import { Mail, Lock } from "lucide-react";

type Mode = "signin" | "signup" | "reset";

// Only messages the auth callback sends are shown, so a crafted ?error= link
// cannot put arbitrary text on the sign-in page.
const CALLBACK_ERRORS = new Set([
  "That sign-in link is invalid or has expired. Please try again.",
  "Sign-in could not be completed. Please try again.",
  "Sign-in was cancelled or failed. Please try again.",
]);

function LoginForm() {
  const supabase = createClient();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));

  const [mode, setMode] = useState<Mode>(params.get("mode") === "reset" ? "reset" : "signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const urlError = params.get("error");
  const [error, setError] = useState(urlError ? (CALLBACK_ERRORS.has(urlError) ? urlError : "Sign-in could not be completed. Please try again.") : "");
  const [message, setMessage] = useState("");

  useEffect(() => {
    // Back/forward cache restores the page with the button stuck on "...".
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) setLoading(false); };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const callback = (dest: string) => `${window.location.origin}/auth/callback?next=${encodeURIComponent(dest)}`;

  const switchMode = (m: Mode) => {
    setMode(m);
    setError("");
    setMessage("");
  };

  const handleGoogle = async () => {
    setLoading(true);
    setError("");
    const { error } = await supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo: callback(next) } });
    if (error) {
      setError(authErrorMessage(error));
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setMessage("");
    // Autofill can bypass the input's minLength.
    if (mode === "signup" && password.length < 8) return setError("Use at least 8 characters for your password.");
    setLoading(true);
    try {
      if (mode === "signin") {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        window.location.href = next;
        return;
      }
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo: callback(next) } });
        if (error) throw error;
        if (data.session) {
          window.location.href = next;
          return;
        }
        setMessage("Check your email to confirm your account.");
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: callback("/reset-password") });
        if (error) throw error;
        // Same message whether or not the address has an account.
        setMessage("If an account exists for that email, a reset link is on its way.");
      }
    } catch (err: any) {
      setError(authErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  const title = mode === "signin" ? "Sign in to Fin" : mode === "signup" ? "Create your account" : "Reset your password";

  return (
    <main className="min-h-screen bg-black text-white font-sans flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-zinc-950 border border-zinc-800 rounded-3xl p-6 sm:p-8 relative overflow-hidden">
        <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[80%] h-32 bg-emerald-500/20 blur-[100px] pointer-events-none" />
        <div className="relative z-10">
          <h1 className="text-3xl font-black tracking-tight mb-2 text-center">{title}</h1>
          <p className="text-zinc-500 text-sm font-mono text-center uppercase tracking-widest mb-8">
            {mode === "reset" ? "We will email you a reset link" : "Paper portfolio, predictions and more"}
          </p>

          {error && <div role="alert" className="mb-4 p-3 bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs rounded-xl text-center">{error}</div>}
          {message && <div role="status" className="mb-4 p-3 bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs rounded-xl text-center">{message}</div>}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="email" className="block text-xs text-zinc-400 mb-1.5 uppercase tracking-wider">Email</label>
              <div className="relative">
                <Mail className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-xl py-3 pl-10 pr-4 text-sm text-white focus:outline-none focus:border-emerald-500/50"
                  placeholder="you@example.com"
                />
              </div>
            </div>
            {mode !== "reset" && (
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="password" className="block text-xs text-zinc-400 uppercase tracking-wider">Password</label>
                  {mode === "signin" && (
                    <button type="button" onClick={() => switchMode("reset")} className="text-xs text-zinc-400 hover:text-emerald-400">
                      Forgot password?
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                  <input
                    id="password"
                    type="password"
                    autoComplete={mode === "signup" ? "new-password" : "current-password"}
                    minLength={mode === "signup" ? 8 : undefined}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    className="w-full bg-zinc-900 border border-zinc-800 rounded-xl py-3 pl-10 pr-4 text-sm text-white focus:outline-none focus:border-emerald-500/50"
                    placeholder={mode === "signup" ? "At least 8 characters" : "Your password"}
                  />
                </div>
              </div>
            )}
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-emerald-500 hover:bg-emerald-400 text-black font-bold py-3 rounded-xl transition-colors mt-6 disabled:opacity-50"
            >
              {loading ? "Please wait..." : mode === "signin" ? "Sign In" : mode === "signup" ? "Sign Up" : "Send reset link"}
            </button>
          </form>

          <div className="text-center mt-4 space-y-2">
            {mode === "reset" ? (
              <button type="button" onClick={() => switchMode("signin")} className="text-xs text-zinc-400 hover:text-emerald-400">
                Back to sign in
              </button>
            ) : (
              <button
                type="button"
                onClick={() => switchMode(mode === "signin" ? "signup" : "signin")}
                className="text-xs text-zinc-400 hover:text-emerald-400 transition-colors"
              >
                {mode === "signin" ? "Don't have an account? Sign up" : "Already have an account? Sign in"}
              </button>
            )}
          </div>

          {mode !== "reset" && (
            <>
              <div className="relative my-6">
                <div className="absolute inset-0 flex items-center"><div className="w-full border-t border-zinc-800" /></div>
                <div className="relative flex justify-center text-xs">
                  <span className="bg-zinc-950 px-2 text-zinc-400 uppercase tracking-widest">Or continue with</span>
                </div>
              </div>
              <button
                type="button"
                onClick={handleGoogle}
                disabled={loading}
                className="w-full bg-white hover:bg-zinc-200 text-black font-bold py-3 rounded-xl transition-colors flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
                  <path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
                  <path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
                  <path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
                </svg>
                Google
              </button>
            </>
          )}
        </div>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<main className="min-h-screen bg-black" />}>
      <LoginForm />
    </Suspense>
  );
}

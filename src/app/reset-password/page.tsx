"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { createClient } from "@/utils/supabase/client";
import { Lock } from "lucide-react";
import { authErrorMessage } from "@/lib/auth-errors";

/**
 * Reached from the reset email: /auth/callback exchanges the link's code for a
 * session, then redirects here, where the signed-in user sets a new password.
 */
export default function ResetPasswordPage() {
  const supabase = createClient();
  const [ready, setReady] = useState<"checking" | "ok" | "expired" | "offline">("checking");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    supabase.auth.getUser()
      .then(({ data, error }) => setReady(data.user ? "ok" : error?.name === "AuthRetryableFetchError" ? "offline" : "expired"))
      .catch(() => setReady("offline"));
  }, [supabase]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== confirm) return setError("The two passwords do not match.");
    setLoading(true);
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw error;
      setDone(true);
    } catch (err) {
      setError(authErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="min-h-screen bg-black text-white flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-zinc-950 border border-zinc-800 rounded-3xl p-8">
        <h1 className="text-2xl font-black mb-6 text-center">Set a new password</h1>
        {ready === "checking" && <p className="text-sm text-zinc-500 text-center">Checking your reset link...</p>}
        {ready === "offline" && (
          <p role="alert" className="text-sm text-zinc-400 text-center">
            Could not reach the sign-in service.{" "}
            <button type="button" onClick={() => window.location.reload()} className="text-emerald-400 hover:underline">Try again</button>
          </p>
        )}
        {ready === "expired" && (
          <p className="text-sm text-zinc-400 text-center">
            This reset link has expired or was already used.{" "}
            <Link href="/login?mode=reset" className="text-emerald-400 hover:underline">Request a new one</Link>.
          </p>
        )}
        {ready === "ok" && done && (
          <p className="text-sm text-emerald-400 text-center">
            Password updated. <Link href="/portfolio" className="underline">Go to your portfolio</Link>.
          </p>
        )}
        {ready === "ok" && !done && (
          <form onSubmit={submit} className="space-y-4">
            {error && <div role="alert" className="p-3 bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs rounded-xl text-center">{error}</div>}
            {[["New password", password, setPassword, "new"], ["Confirm password", confirm, setConfirm, "confirm"]].map(([label, value, set, id]) => (
              <div key={id as string}>
                <label htmlFor={id as string} className="block text-xs text-zinc-400 mb-1.5 uppercase tracking-wider">{label as string}</label>
                <div className="relative">
                  <Lock className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
                  <input
                    id={id as string}
                    type="password"
                    autoComplete="new-password"
                    required
                    minLength={8}
                    value={value as string}
                    onChange={(e) => (set as (v: string) => void)(e.target.value)}
                    className="w-full bg-zinc-900 border border-zinc-800 rounded-xl py-3 pl-10 pr-4 text-sm focus:outline-none focus:border-emerald-500/50"
                  />
                </div>
              </div>
            ))}
            <button type="submit" disabled={loading} className="w-full bg-emerald-500 hover:bg-emerald-400 text-black font-bold py-3 rounded-xl disabled:opacity-50">
              {loading ? "Saving..." : "Update password"}
            </button>
          </form>
        )}
      </div>
    </main>
  );
}

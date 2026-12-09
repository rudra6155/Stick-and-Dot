"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { UserCog } from "lucide-react";
import { createClient } from "@/utils/supabase/client";

/**
 * The signed-in user's leaderboard identity: a display name (the email is
 * never shown) and whether other investors may open their list of picks.
 */
export function ProfileSettings({ initialName, initialPublic }: { initialName: string; initialPublic: boolean }) {
  const router = useRouter();
  const [name, setName] = useState(initialName);
  const [isPublic, setIsPublic] = useState(initialPublic);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const valid = name === "" || /^[A-Za-z0-9_.-]{3,24}$/.test(name);
  const dirty = name !== initialName || isPublic !== initialPublic;

  const save = async () => {
    if (!valid || saving) return;
    setSaving(true);
    setMessage(null);
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) {
      setSaving(false);
      setMessage({ ok: false, text: "Your session has expired. Sign in again." });
      return;
    }
    const { error } = await supabase.from("profiles").upsert(
      { user_id: user.id, display_name: name || null, is_public: isPublic, updated_at: new Date().toISOString() },
      { onConflict: "user_id" }
    );
    setSaving(false);
    if (error) {
      setMessage({
        ok: false,
        text: error.code === "23505" ? "That name is taken. Try another." : "Could not save. Please try again.",
      });
      return;
    }
    setMessage({ ok: true, text: "Saved." });
    router.refresh();
  };

  return (
    <section className="rounded-2xl border border-zinc-800 bg-zinc-950/60 p-5 flex flex-col lg:flex-row lg:items-end gap-4">
      <div className="flex items-center gap-3 lg:w-64 shrink-0">
        <UserCog className="w-5 h-5 text-emerald-400 shrink-0" />
        <div>
          <p className="text-sm font-bold text-white">Your leaderboard profile</p>
          <p className="text-xs text-zinc-500">Others see this name, never your email.</p>
        </div>
      </div>
      <div className="flex-1 grid sm:grid-cols-2 gap-3">
        <label className="space-y-1">
          <span className="text-[11px] uppercase tracking-widest text-zinc-500 font-bold">Display name</span>
          <input
            value={name}
            onChange={(e) => setName(e.target.value.trim())}
            maxLength={24}
            placeholder="3-24 letters, numbers, . _ -"
            aria-invalid={!valid}
            className={`w-full bg-zinc-900 border rounded-lg px-3 py-2 text-sm text-white focus:outline-none ${valid ? "border-zinc-800 focus:border-emerald-500/50" : "border-rose-500/60"}`}
          />
        </label>
        <label className="flex items-center gap-3 sm:pt-5 cursor-pointer">
          <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} className="w-4 h-4 accent-emerald-500" />
          <span className="text-sm text-zinc-300">Let other investors see my picks</span>
        </label>
      </div>
      <div className="flex items-center gap-3">
        {message && <span className={`text-xs ${message.ok ? "text-emerald-400" : "text-rose-400"}`}>{message.text}</span>}
        <button
          onClick={save}
          disabled={!dirty || !valid || saving}
          className="px-4 py-2 rounded-lg bg-emerald-500 text-black text-sm font-bold disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {saving ? "Saving..." : "Save"}
        </button>
      </div>
    </section>
  );
}

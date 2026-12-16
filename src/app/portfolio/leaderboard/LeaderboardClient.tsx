"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Lock, TrendingDown, TrendingUp, Trophy, UserCog } from "lucide-react";
import { createClient } from "@/utils/supabase/client";
import { MIN_PICKS, WINDOWS, type Board, type BoardRow, type WindowId } from "@/lib/leaderboard-windows";

const MEDALS = ["bg-yellow-500 text-black", "bg-zinc-300 text-black", "bg-amber-700 text-white"];
const GRID = "grid grid-cols-[2.25rem_minmax(0,1fr)_auto] sm:grid-cols-[3.5rem_minmax(0,1fr)_4rem_5.5rem_8rem] gap-3 sm:gap-4 px-4 md:px-8 items-center";

/** The ranking. All periods arrive with the page, so switching is instant. */
export function LeaderboardTable({ boards, initial }: { boards: Record<WindowId, Board>; initial: WindowId }) {
  const [active, setActive] = useState<WindowId>(initial);
  const rows = boards[active];
  const ranked = rows.filter((u) => u.picks >= MIN_PICKS);
  const unranked = rows.filter((u) => u.picks < MIN_PICKS);

  const select = (id: WindowId) => {
    setActive(id);
    window.history.replaceState(null, "", id === "all" ? "/portfolio/leaderboard" : `/portfolio/leaderboard?window=${id}`);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Period" className="flex items-center gap-1 p-1 bg-zinc-950/50 border border-zinc-800 rounded-full">
          {WINDOWS.map((w) => (
            <button
              key={w.id}
              type="button"
              aria-pressed={active === w.id}
              onClick={() => select(w.id)}
              className={`px-3 sm:px-4 py-2 rounded-full font-medium transition-colors text-xs sm:text-sm whitespace-nowrap ${
                active === w.id ? "bg-emerald-500 text-black" : "text-zinc-400 hover:text-white hover:bg-zinc-800"
              }`}
            >
              {w.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-zinc-500">
          {active === "all" ? "Return since each pick was made." : "Return over the period, or since the pick if it is newer."}
        </p>
      </div>

      <div className="bg-zinc-950 border border-zinc-800 rounded-3xl overflow-hidden shadow-2xl">
        <div className={`${GRID} py-4 border-b border-zinc-800 bg-zinc-900/20 text-[10px] sm:text-xs font-mono text-zinc-500 uppercase tracking-widest`}>
          <div>Rank</div>
          <div>Investor</div>
          <div className="text-right hidden sm:block">Picks</div>
          <div className="text-right hidden sm:block">In profit</div>
          <div className="text-right">Avg return</div>
        </div>
        {rows.length === 0 ? (
          <div className="p-16 text-center text-zinc-500 flex flex-col items-center">
            <Trophy className="w-12 h-12 text-zinc-800 mb-4" />
            <p>No picks yet. Pick an asset in Explore Markets to appear here.</p>
          </div>
        ) : (
          <>
            <div className="divide-y divide-zinc-800/50">
              {ranked.map((u, i) => <InvestorRow key={u.userId} u={u} rank={i + 1} />)}
              {ranked.length === 0 && <p className="px-4 md:px-8 py-6 text-sm text-zinc-500">Nobody has {MIN_PICKS} picks yet.</p>}
            </div>
            {unranked.length > 0 && (
              <>
                <p className="px-4 md:px-8 py-3 border-y border-zinc-800 bg-zinc-900/20 text-xs text-zinc-500">
                  Not ranked yet: {MIN_PICKS} picks are needed for a rank.
                </p>
                <div className="divide-y divide-zinc-800/50">
                  {unranked.map((u) => <InvestorRow key={u.userId} u={u} rank={null} />)}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

function InvestorRow({ u, rank }: { u: BoardRow; rank: number | null }) {
  // A return that rounds to zero is shown without a direction.
  const flat = Math.abs(u.roi) < 0.005;
  const color = flat ? "text-zinc-400" : u.roi > 0 ? "text-emerald-400" : "text-rose-400";
  const Icon = u.roi > 0 ? TrendingUp : TrendingDown;
  return (
    <div className={`${GRID} py-4 sm:py-5 hover:bg-zinc-900/30 ${u.isYou ? "bg-emerald-500/5" : ""}`}>
      <div className="font-mono text-base sm:text-xl font-black text-zinc-500">{rank ? `#${rank}` : "-"}</div>
      <div className="font-medium flex items-center gap-3 min-w-0">
        <div className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center font-bold text-sm ${(rank && MEDALS[rank - 1]) || "bg-zinc-800 text-zinc-400"}`}>
          {u.name.charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0">
          {u.canOpen ? (
            <Link href={`/portfolio/leaderboard/profile/${u.userId}`} className="block truncate hover:text-emerald-400 transition-colors">
              {u.name}{u.isYou ? " (you)" : ""}
            </Link>
          ) : (
            <span className="flex items-center gap-2 text-zinc-300" title="This investor keeps their picks private">
              <span className="truncate">{u.name}</span>
              <Lock className="w-3 h-3 text-zinc-600 shrink-0" aria-label="Private" />
            </span>
          )}
          <span className="sm:hidden text-[11px] text-zinc-500">
            {u.picks} pick{u.picks === 1 ? "" : "s"}, {u.up} in profit
          </span>
        </div>
      </div>
      <div className="text-right text-sm text-zinc-400 hidden sm:block">{u.picks}</div>
      <div className="text-right text-sm text-zinc-400 hidden sm:block">{Math.round((u.up / u.picks) * 100)}%</div>
      <div className={`text-right font-mono font-bold flex items-center justify-end gap-2 ${color}`}>
        {!flat && <Icon className="w-4 h-4" />}
        {u.roi > 0 && !flat ? "+" : ""}{flat ? "0.00" : u.roi.toFixed(2)}%
      </div>
    </div>
  );
}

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

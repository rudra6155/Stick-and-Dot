import Link from "next/link";
import { redirect } from "next/navigation";
import { Trophy, TrendingUp, TrendingDown, Lock } from "lucide-react";
import { createClient } from "@/utils/supabase/server";
import { loadLeaderboard, MIN_CLASSES, MIN_PICKS } from "@/lib/leaderboard";
import { ProfileSettings } from "./LeaderboardClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "Leaderboard" };

const WINDOWS: Record<string, { label: string; days: number | null }> = {
  all: { label: "All picks", days: null },
  monthly: { label: "Opened in 30 days", days: 30 },
  weekly: { label: "Opened in 7 days", days: 7 },
  daily: { label: "Opened in 24 hours", days: 1 },
};

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ window?: string }> }) {
  const { window: rawWindow = "all" } = await searchParams;
  const window = rawWindow in WINDOWS ? rawWindow : "all";
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/portfolio/leaderboard`);

  const { data: myProfile } = await supabase.from("profiles").select("display_name, is_public").eq("user_id", user.id).maybeSingle();

  let error: string | null = null;
  let ranked: Awaited<ReturnType<typeof loadLeaderboard>>["ranked"] = [];
  let notEligible = 0;
  try {
    ({ ranked, notEligible } = await loadLeaderboard(WINDOWS[window].days));
  } catch (e: any) {
    console.error("leaderboard:", e?.message || e);
    error = "The leaderboard could not be loaded.";
  }

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700 min-w-0">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-zinc-800 pb-8">
        <div>
          <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2 flex items-center gap-3">
            <Trophy className="w-8 h-8 text-yellow-500 shrink-0" />
            Top Investors
          </h1>
          <p className="text-zinc-500 text-sm max-w-2xl">
            Ranked by the average return of each pick since it was made, at live prices. To be ranked an investor needs at
            least {MIN_PICKS} picks across {MIN_CLASSES} or more asset classes. Paper portfolios only.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-zinc-950/50 border border-zinc-800 rounded-2xl sm:rounded-full self-start lg:self-auto">
          {Object.entries(WINDOWS).map(([id, w]) => (
            <Link
              key={id}
              href={`/portfolio/leaderboard?window=${id}`}
              className={`px-4 py-1.5 rounded-full font-medium transition-all text-xs sm:text-sm whitespace-nowrap ${
                window === id ? "bg-emerald-500 text-black" : "bg-zinc-900/80 text-zinc-400 hover:text-white hover:bg-zinc-800"
              }`}
            >
              {w.label}
            </Link>
          ))}
        </div>
      </div>

      <ProfileSettings initialName={myProfile?.display_name ?? ""} initialPublic={Boolean(myProfile?.is_public)} />

      <div className="bg-zinc-950 border border-zinc-800 rounded-3xl overflow-hidden shadow-2xl">
        {error ? (
          <div className="flex flex-col items-center justify-center p-8 text-center space-y-4">
            <div className="text-red-400 font-mono text-sm">{error}</div>
            <a href={`/portfolio/leaderboard?window=${window}`} className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-md text-sm text-white">
              Try again
            </a>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="grid grid-cols-12 gap-4 px-4 md:px-8 py-4 border-b border-zinc-800 bg-zinc-900/20 text-xs font-mono text-zinc-500 uppercase tracking-widest">
              <div className="col-span-2 sm:col-span-1">Rank</div>
              <div className="col-span-5 sm:col-span-7">Investor</div>
              <div className="col-span-2 text-right hidden sm:block">Picks</div>
              <div className="col-span-5 sm:col-span-2 text-right">Avg return</div>
            </div>
            <div className="divide-y divide-zinc-800/50">
              {ranked.length === 0 ? (
                <div className="p-16 text-center text-zinc-500 flex flex-col items-center">
                  <Trophy className="w-12 h-12 text-zinc-800 mb-4" />
                  <p>No investor meets the ranking rule in this window yet.</p>
                </div>
              ) : (
                ranked.map((u, idx) => {
                  const positive = u.avgRoi >= 0;
                  const canOpen = u.isPublic || u.userId === user.id;
                  const nameEl = <span className="truncate">{u.name}{u.userId === user.id ? " (you)" : ""}</span>;
                  return (
                    <div key={u.userId} className={`grid grid-cols-12 gap-4 px-4 md:px-8 py-6 items-center hover:bg-zinc-900/30 ${idx === 0 ? "bg-emerald-500/5" : ""}`}>
                      <div className="col-span-2 sm:col-span-1 font-mono text-xl font-black text-zinc-500">#{idx + 1}</div>
                      <div className="col-span-5 sm:col-span-7 font-medium flex items-center gap-3 min-w-0">
                        <div className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center font-bold text-sm ${
                          idx === 0 ? "bg-yellow-500 text-black" : idx === 1 ? "bg-zinc-300 text-black" : idx === 2 ? "bg-amber-700 text-white" : "bg-zinc-800 text-zinc-400"
                        }`}>
                          {u.name.charAt(0).toUpperCase()}
                        </div>
                        {canOpen ? (
                          <Link href={`/portfolio/leaderboard/profile/${u.userId}`} className="min-w-0 truncate hover:text-emerald-400 transition-colors">
                            {nameEl}
                          </Link>
                        ) : (
                          <span className="min-w-0 flex items-center gap-2 text-zinc-300" title="This investor keeps their picks private">
                            {nameEl}
                            <Lock className="w-3 h-3 text-zinc-600 shrink-0" />
                          </span>
                        )}
                      </div>
                      <div className="col-span-2 text-right text-sm text-zinc-400 hidden sm:block">{u.picks}</div>
                      <div className={`col-span-5 sm:col-span-2 text-right font-mono font-bold flex items-center justify-end gap-2 ${positive ? "text-emerald-400" : "text-rose-400"}`}>
                        {positive ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
                        {positive ? "+" : ""}
                        {u.avgRoi.toFixed(2)}%
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            {notEligible > 0 && (
              <p className="px-4 md:px-8 py-4 text-xs text-zinc-500 border-t border-zinc-800">
                {notEligible} investor{notEligible === 1 ? " has" : "s have"} picks in this window but not yet {MIN_PICKS} picks across {MIN_CLASSES} asset classes.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

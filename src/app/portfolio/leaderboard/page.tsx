import { createClient } from "@/utils/supabase/server";
import { createClient as createAdminClient } from "@supabase/supabase-js";
import { getSupabaseUrl, getSupabaseServiceKey } from "@/lib/supabase-config";
import { toLeaderboardClass, pickCanonicalAssetRow } from "@/lib/asset-utils";
import Link from "next/link";
import { Trophy, TrendingUp, TrendingDown } from "lucide-react";
import { LeaderboardClient } from "./LeaderboardClient";

export const revalidate = 0; // Dynamic rendering for latest data

export default async function LeaderboardPage({
  searchParams,
}: {
  searchParams: Promise<{ window?: string }>;
}) {
  const { window: rawWindow = "all" } = await searchParams;
  const window = ["daily", "weekly", "monthly", "all"].includes(rawWindow) ? rawWindow : "all";
  const supabase = await createClient();
  let error: string | null = null;

  // Get current user to check if they qualify to view the leaderboard
  const { data: { user } } = await supabase.auth.getUser();
  
  let hasAllAssetClasses = false;
  let missingClasses: string[] = [];

  const requiredClasses = ["Stocks", "Crypto", "ETF", "Commodity"];

  if (user) {
    const { data: userPicks } = await supabase
      .from('user_picks')
      .select('asset_class')
      .eq('user_id', user.id);
      
    if (userPicks) {
      const pickedClasses = new Set(userPicks.map(p => toLeaderboardClass(p.asset_class)));
      missingClasses = requiredClasses.filter(c => !pickedClasses.has(c));
      hasAllAssetClasses = missingClasses.length === 0;
    } else {
      missingClasses = requiredClasses;
    }
  }

  // Determine time threshold
  const now = new Date();
  let thresholdIso: string | null = null;

  if (window === "daily") {
    const t = new Date(now);
    t.setDate(t.getDate() - 1);
    thresholdIso = t.toISOString();
  } else if (window === "weekly") {
    const t = new Date(now);
    t.setDate(t.getDate() - 7);
    thresholdIso = t.toISOString();
  } else if (window === "monthly") {
    const t = new Date(now);
    t.setDate(t.getDate() - 30);
    thresholdIso = t.toISOString();
  }

  const adminClient = createAdminClient(getSupabaseUrl(), getSupabaseServiceKey());

  // 1. Fetch picks from leaderboard_picks view (includes safe username + picked_at_price)
  let picksQuery = adminClient
    .from('leaderboard_picks')
    .select('pick_id, user_id, username, ticker, picked_at_price, created_at');

  if (thresholdIso) {
    picksQuery = picksQuery.gte('created_at', thresholdIso);
  }

  const { data: picks, error: picksError } = await picksQuery;

  if (picksError) {
    console.error("Error fetching leaderboard picks:", picksError);
    error = picksError.message || 'Something went wrong';
  }

  const validPicks = picks || [];

  // 2. Extract unique tickers to fetch current prices deterministically
  const tickers = Array.from(new Set(validPicks.map(p => p.ticker)));
  const currentPrices: Record<string, number> = {};

  if (tickers.length > 0) {
    const { data: assets, error: assetsError } = await adminClient
      .from('asset_snapshots')
      .select('ticker, asset_class, market_cap:market_cap_usd, price')
      .in('ticker', tickers);
      
    if (assetsError) {
      console.error("Error fetching assets:", assetsError);
      error = assetsError.message || 'Something went wrong';
    } else if (assets) {
      const grouped = new Map<string, any[]>();
      assets.forEach(a => {
        if (!grouped.has(a.ticker)) grouped.set(a.ticker, [a]);
        else grouped.get(a.ticker)!.push(a);
      });
      for (const [t, rows] of grouped.entries()) {
        const canonical = pickCanonicalAssetRow(rows);
        if (canonical && typeof canonical.price === 'number') {
          currentPrices[t] = canonical.price;
        }
      }
    }
  }

  // 3. Compute ROI per user
  const userStats: Record<string, { userId: string, username: string, totalRoi: number, scoredCount: number, picksCount: number }> = {};

  validPicks.forEach(pick => {
    const cleanName = pick.username ? String(pick.username).split('@')[0] : `Investor-${String(pick.user_id).slice(0, 6)}`;
    if (!userStats[pick.user_id]) {
      userStats[pick.user_id] = { userId: pick.user_id, username: cleanName, totalRoi: 0, scoredCount: 0, picksCount: 0 };
    }
    userStats[pick.user_id].picksCount += 1;

    const currentPrice = currentPrices[pick.ticker];
    const pickedPrice = Number(pick.picked_at_price);
    if (
      currentPrice !== undefined &&
      Number.isFinite(currentPrice) &&
      currentPrice > 0 &&
      Number.isFinite(pickedPrice) &&
      pickedPrice > 0
    ) {
      const roi = ((currentPrice - pickedPrice) / pickedPrice) * 100;
      if (Number.isFinite(roi)) {
        userStats[pick.user_id].totalRoi += roi;
        userStats[pick.user_id].scoredCount += 1;
      }
    }
  });

  // 4. Rank users
  const rankedUsers = Object.values(userStats)
    .filter(stat => stat.scoredCount > 0)
    .map(stat => ({
      userId: stat.userId,
      username: stat.username,
      picksCount: stat.picksCount,
      avgRoi: Number.isFinite(stat.totalRoi / stat.scoredCount) ? stat.totalRoi / stat.scoredCount : 0
    }))
    .sort((a, b) => b.avgRoi - a.avgRoi);

  // Helper for tabs
  const TabLink = ({ id, label }: { id: string, label: string }) => {
    const isActive = window === id;
    return (
      <Link
        href={`/portfolio/leaderboard?window=${id}`}
        className={`px-4 py-1.5 rounded-full font-medium transition-all text-xs sm:text-sm whitespace-nowrap ${
          isActive 
            ? "bg-emerald-500 text-black shadow-[0_0_15px_rgba(16,185,129,0.3)]" 
            : "bg-zinc-900/80 text-zinc-400 hover:text-white hover:bg-zinc-800"
        }`}
      >
        {label}
      </Link>
    );
  };

  return (
    <>
      <LeaderboardClient hasAllAssetClasses={hasAllAssetClasses} missingClasses={missingClasses} />
      <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-700 min-w-0">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-zinc-800 pb-8">
        <div>
          <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2 flex items-center gap-3">
            <Trophy className="w-8 h-8 text-yellow-500 shrink-0" />
            Top Investors
          </h1>
          <p className="text-zinc-500 font-mono text-sm">
            Ranked by average ROI percentage across all active picks.
          </p>
        </div>
        
        {/* Tabs */}
        <div className="flex flex-wrap items-center gap-1.5 p-1 bg-zinc-950/50 border border-zinc-800 rounded-2xl sm:rounded-full self-start lg:self-auto">
          <TabLink id="all" label="All Time" />
          <TabLink id="monthly" label="Monthly" />
          <TabLink id="weekly" label="Weekly" />
          <TabLink id="daily" label="Daily" />
        </div>
      </div>

      <div className="bg-zinc-950 border border-zinc-800 rounded-3xl overflow-hidden shadow-2xl">
        {error ? (
          <div className="flex flex-col items-center justify-center p-8 text-center space-y-4">
            <div className="text-red-400 font-mono text-sm">{error || "Something went wrong loading this."}</div>
            <a href={`/portfolio/leaderboard?window=${window}`} className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-md text-sm text-white">Try again</a>
          </div>
        ) : (
        <div className="overflow-x-auto">
          <div className="w-full">
            <div className="grid grid-cols-12 gap-4 px-4 md:px-8 py-4 border-b border-zinc-800 bg-zinc-900/20 text-xs font-mono text-zinc-500 uppercase tracking-widest">
          <div className="col-span-2 sm:col-span-1">Rank</div>
          <div className="col-span-5 sm:col-span-7">Investor</div>
          <div className="col-span-2 text-right hidden sm:block">Picks</div>
          <div className="col-span-5 sm:col-span-2 text-right">Avg ROI</div>
        </div>

        <div className="divide-y divide-zinc-800/50">
          {rankedUsers.length === 0 ? (
            <div className="p-16 text-center text-zinc-500 flex flex-col items-center">
              <Trophy className="w-12 h-12 text-zinc-800 mb-4" />
              <p>No active picks in this time window.</p>
            </div>
          ) : (
            rankedUsers.map((user, idx) => {
              const isPositive = user.avgRoi >= 0;
              return (
                <div 
                  key={user.userId + idx} 
                  className={`grid grid-cols-12 gap-4 px-4 md:px-8 py-6 items-center transition-colors hover:bg-zinc-900/30 ${
                    idx === 0 ? "bg-emerald-500/5" : ""
                  }`}
                >
                  <div className="col-span-2 sm:col-span-1 font-mono text-xl font-black text-zinc-500">
                    #{idx + 1}
                  </div>
                  <div className="col-span-5 sm:col-span-7 font-medium flex items-center gap-3 min-w-0">
                    <Link href={`/portfolio/leaderboard/profile/${user.userId}`} title={user.username} className="flex items-center gap-3 min-w-0 hover:text-emerald-400 transition-colors">
                      <div className={`w-8 h-8 shrink-0 rounded-full flex items-center justify-center font-bold text-sm ${
                        idx === 0 ? 'bg-yellow-500 text-black' :
                        idx === 1 ? 'bg-zinc-300 text-black' :
                        idx === 2 ? 'bg-amber-700 text-white' :
                        'bg-zinc-800 text-zinc-400'
                      }`}>
                        {user.username.charAt(0).toUpperCase()}
                      </div>
                      <span className="truncate">{user.username}</span>
                    </Link>
                  </div>
                  <div className="col-span-2 text-right text-sm text-zinc-400 hidden sm:block">
                    {user.picksCount}
                  </div>
                  <div className={`col-span-5 sm:col-span-2 text-right font-mono font-bold flex items-center justify-end gap-2 ${
                    isPositive ? "text-emerald-400" : "text-rose-400"
                  }`}>
                    {isPositive ? <TrendingUp className="w-4 h-4" /> : <TrendingDown className="w-4 h-4" />}
                    {isPositive ? '+' : ''}{user.avgRoi.toFixed(2)}%
                  </div>
                </div>
              );
            })
          )}
            </div>
          </div>
          </div>
        )}
      </div>
    </div>
    </>
  );
}

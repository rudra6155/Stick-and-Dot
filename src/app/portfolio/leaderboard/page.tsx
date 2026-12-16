import Link from "next/link";
import { redirect } from "next/navigation";
import { Trophy } from "lucide-react";
import { createClient } from "@/utils/supabase/server";
import { loadLeaderboard } from "@/lib/leaderboard";
import { MIN_PICKS, WINDOWS } from "@/lib/leaderboard-windows";
import { LeaderboardTable, ProfileSettings } from "./LeaderboardClient";

export const metadata = { title: "Leaderboard" };
export const maxDuration = 60;

export default async function LeaderboardPage({ searchParams }: { searchParams: Promise<{ window?: string }> }) {
  const [{ window: wanted }, supabase] = await Promise.all([searchParams, createClient()]);
  const initial = WINDOWS.find((w) => w.id === wanted)?.id ?? "all";
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/portfolio/leaderboard");

  const [{ data: myProfile }, boards] = await Promise.all([
    supabase.from("profiles").select("display_name, is_public").eq("user_id", user.id).maybeSingle(),
    loadLeaderboard(user.id).catch((e) => {
      console.error("leaderboard:", e?.message || e);
      return null;
    }),
  ]);

  return (
    <div className="space-y-8 min-w-0">
      <div className="border-b border-zinc-800 pb-8">
        <h1 className="text-3xl md:text-4xl font-black tracking-tight mb-2 flex items-center gap-3">
          <Trophy className="w-8 h-8 text-yellow-500 shrink-0" />
          Top Investors
        </h1>
        <p className="text-zinc-500 text-sm max-w-2xl">
          Ranked by the average return of their picks at live prices. {MIN_PICKS} picks earn a rank. Paper portfolios only.
        </p>
      </div>

      {boards ? (
        <LeaderboardTable boards={boards} initial={initial} />
      ) : (
        <div className="rounded-3xl border border-zinc-800 bg-zinc-950 p-10 text-center space-y-4">
          <p className="text-sm text-rose-400">The leaderboard could not be loaded.</p>
          <Link href="/portfolio/leaderboard" prefetch={false} className="inline-block px-4 py-2 bg-white/10 hover:bg-white/20 rounded-lg text-sm text-white">
            Try again
          </Link>
        </div>
      )}

      <ProfileSettings initialName={myProfile?.display_name ?? ""} initialPublic={Boolean(myProfile?.is_public)} />
    </div>
  );
}

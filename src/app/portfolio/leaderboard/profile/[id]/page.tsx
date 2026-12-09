import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, User as UserIcon, Lock, TrendingUp } from "lucide-react";
import { createClient } from "@/utils/supabase/server";
import { loadProfile } from "@/lib/leaderboard";

export const dynamic = "force-dynamic";
export const metadata = { title: "Investor profile" };

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_REGEX.test(id)) notFound();

  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/portfolio/leaderboard/profile/${id}`);

  const profile = await loadProfile(id);
  const isSelf = user.id === id;
  if (profile.picks.length === 0) notFound();

  const back = (
    <Link href="/portfolio/leaderboard" className="text-zinc-500 hover:text-white flex items-center gap-2 mb-6 font-mono text-sm transition-colors">
      <ArrowLeft className="w-4 h-4" /> Back to Leaderboard
    </Link>
  );

  if (!profile.isPublic && !isSelf) {
    return (
      <div className="pb-16">
        {back}
        <div className="rounded-3xl border border-zinc-800 bg-zinc-950 p-10 text-center">
          <Lock className="w-8 h-8 text-zinc-600 mx-auto mb-3" />
          <h1 className="text-xl font-bold text-white">{profile.name}</h1>
          <p className="text-sm text-zinc-500 mt-2">This investor keeps their picks private.</p>
        </div>
      </div>
    );
  }

  const scored = profile.picks.filter((p) => p.roi !== null);
  const avg = scored.length ? scored.reduce((s, p) => s + (p.roi as number), 0) / scored.length : null;

  return (
    <div className="pb-16">
      {back}
      <div className="bg-zinc-950 border border-zinc-800 rounded-3xl p-6 sm:p-8 mb-8 flex flex-col lg:flex-row items-center gap-6">
        <div className="w-20 h-20 rounded-full bg-zinc-800 flex shrink-0 items-center justify-center border border-zinc-700">
          <UserIcon className="w-9 h-9 text-zinc-500" />
        </div>
        <div className="flex-1 min-w-0 text-center lg:text-left">
          <h1 className="text-2xl sm:text-3xl font-black text-white break-words">{profile.name}</h1>
          <p className="text-zinc-500 text-sm mt-1.5">
            {isSelf && !profile.isPublic ? "Only you can see this page. Your picks are private." : "Paper portfolio, returns at live prices."}
          </p>
        </div>
        <div className="flex gap-4 shrink-0">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-5 py-3 text-center">
            <div className="text-zinc-500 font-mono text-xs uppercase mb-1">Picks</div>
            <div className="text-2xl font-bold text-white">{profile.picks.length}</div>
          </div>
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-5 py-3 text-center">
            <div className="text-zinc-500 font-mono text-xs uppercase mb-1">Avg return</div>
            <div className={`text-2xl font-bold ${avg !== null && avg < 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {avg === null ? "-" : `${avg >= 0 ? "+" : ""}${avg.toFixed(2)}%`}
            </div>
          </div>
        </div>
      </div>

      <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
        <TrendingUp className="w-6 h-6 text-emerald-400" /> Picks
      </h2>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {profile.picks.map((p, i) => (
          <Link
            key={`${p.ticker}-${i}`}
            href={`/portfolio/explore/${encodeURIComponent(p.assetClass)}/${encodeURIComponent(p.ticker)}`}
            className="bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 rounded-xl p-4 transition-colors block"
          >
            <div className="font-bold text-white text-lg">{p.ticker}</div>
            <div className="text-xs text-zinc-500 font-mono">{p.assetClass}</div>
            <div className={`mt-2 text-sm font-mono font-bold ${p.roi !== null && p.roi < 0 ? "text-rose-400" : "text-emerald-400"}`}>
              {p.roi === null ? "No price" : `${p.roi >= 0 ? "+" : ""}${p.roi.toFixed(2)}%`}
            </div>
            <div className="text-[10px] text-zinc-600 font-mono">
              since {new Date(p.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
              {p.currentPrice !== null && !p.live ? " · last stored price" : ""}
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}

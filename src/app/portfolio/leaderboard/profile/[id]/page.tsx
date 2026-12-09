import { createClient as createAdminClient } from "@supabase/supabase-js";
import { getSupabaseUrl, getSupabaseServiceKey } from "@/lib/supabase-config";
import { normalizeAssetClass } from "@/lib/asset-utils";
import { ArrowLeft, User as UserIcon, Brain, TrendingUp } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function ProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID_REGEX.test(id)) {
    return notFound();
  }

  const adminClient = createAdminClient(getSupabaseUrl(), getSupabaseServiceKey());

  // Verify the user is actually on the public leaderboard to prevent IDOR leaks of private users
  const { data: lbUser, error: lbError } = await adminClient
    .from('leaderboard_picks')
    .select('username')
    .eq('user_id', id)
    .limit(1);

  if (lbError || !lbUser || lbUser.length === 0) {
    return notFound();
  }

  // Fetch only public holdings up to 100 max
  const { data: picks, error } = await adminClient
    .from('user_picks')
    .select('ticker, asset_class, created_at')
    .eq('user_id', id)
    .order('created_at', { ascending: false })
    .limit(100);

  if (error || !picks || picks.length === 0) {
    return notFound();
  }

  const rawUsername = lbUser[0]?.username;
  const username = rawUsername ? String(rawUsername).split('@')[0] : `Investor-${id.slice(0, 6)}`;

  // Safe Groq investment summary cached for 1 hour to prevent SSR rate-limiting and cost spikes
  const groqApiKey = process.env.GROQ_API_KEY;
  // Factual fallback built from the holdings themselves, so the card never
  // claims "diversified" for someone who only holds one asset class.
  const classCounts: Record<string, number> = {};
  picks.forEach(p => {
    const cls = normalizeAssetClass(p.asset_class) || 'Other';
    classCounts[cls] = (classCounts[cls] || 0) + 1;
  });
  const classMix = Object.entries(classCounts).sort((a, b) => b[1] - a[1]);
  let strategyAnalysis = classMix.length === 1
    ? `All ${picks.length} holdings are in ${classMix[0][0]}.`
    : `${picks.length} holdings across ${classMix.length} asset classes: ${classMix.map(([c, n]) => `${c} (${n})`).join(', ')}.`;

  if (groqApiKey) {
    // Sanitize tickers: only allow valid ticker characters
    const cleanTickers = picks
      .map(p => (p.ticker || '').replace(/[^a-zA-Z0-9.\-=^]/g, '').slice(0, 15))
      .filter(Boolean)
      .slice(0, 20);

    const prompt = `Summarise this investor's strategy in at most 3 plain sentences. Describe only what the holdings show; do not give advice or predictions. Asset class mix: ${classMix.map(([c, n]) => `${c} ${n}`).join(', ')}. Holdings: ${cleanTickers.join(", ")}`;
    // llama-3.3-70b-versatile was retired by Groq; use the same models as the scenarios sync.
    for (const model of ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]) {
      try {
        const groqRes = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${groqApiKey}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: prompt }],
            temperature: 0.5,
            // gpt-oss models reason before answering; leave room for both.
            max_tokens: 1024,
            reasoning_effort: "low"
          }),
          next: { revalidate: 3600 }
        });
        if (!groqRes.ok) {
          console.error(`Groq ${model} returned ${groqRes.status}`);
          continue;
        }
        const groqData = await groqRes.json();
        const text = groqData.choices?.[0]?.message?.content?.trim();
        if (text) {
          strategyAnalysis = text;
          break;
        }
      } catch (e) {
        console.error(`Groq ${model} error:`, e);
      }
    }
  }

  return (
    <div className="pb-16">
      <Link href="/portfolio/leaderboard" className="text-zinc-500 hover:text-white flex items-center gap-2 mb-6 font-mono text-sm transition-colors">
        <ArrowLeft className="w-4 h-4" /> Back to Leaderboard
      </Link>

      <div className="bg-zinc-950 border border-zinc-800 rounded-3xl p-6 sm:p-8 mb-8 flex flex-col lg:flex-row items-center gap-6 shadow-2xl relative overflow-hidden">
        <div className="absolute inset-0 bg-gradient-to-br from-emerald-500/10 to-transparent pointer-events-none"></div>
        <div className="w-20 h-20 sm:w-24 sm:h-24 rounded-full bg-zinc-800 flex flex-shrink-0 items-center justify-center border border-zinc-700">
          <UserIcon className="w-9 h-9 text-zinc-500" />
        </div>
        <div className="flex-1 min-w-0 text-center lg:text-left z-10 w-full">
          <h1 className="text-2xl sm:text-3xl font-black text-white break-words">{username}</h1>
          <p className="text-emerald-400 font-mono mt-1.5 text-sm">Elite Investor Profile</p>
        </div>
        <div className="z-10 flex gap-4 shrink-0">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-5 py-3 text-center whitespace-nowrap">
            <div className="text-zinc-500 font-mono text-xs uppercase mb-1">Total Picks</div>
            <div className="text-2xl font-bold text-white">{picks.length}</div>
          </div>
        </div>
      </div>

      <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
        <Brain className="w-6 h-6 text-purple-400" /> AI Strategy Analysis
      </h2>
      <div className="bg-zinc-900/50 border border-zinc-800 rounded-2xl p-6 mb-12 shadow-inner">
        <p className="text-zinc-300 leading-relaxed font-mono">
          {strategyAnalysis}
        </p>
      </div>

      <h2 className="text-2xl font-bold text-white mb-6 flex items-center gap-3">
        <TrendingUp className="w-6 h-6 text-emerald-400" /> Current Holdings
      </h2>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {picks.map((pick, i) => {
          const navClass = normalizeAssetClass(pick.asset_class);
          return (
            <Link
              key={`${pick.ticker}-${i}`}
              href={`/portfolio/explore/${encodeURIComponent(navClass)}/${encodeURIComponent(pick.ticker)}`}
              className="bg-zinc-950 border border-zinc-800 hover:border-emerald-500/40 rounded-xl p-4 transition-colors block"
            >
              <div className="font-bold text-white text-lg">{pick.ticker}</div>
              <div className="text-xs text-zinc-500 font-mono">{navClass}</div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

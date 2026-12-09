"use client";
import { useState, useEffect } from "react";
import Link from "next/link";
import { formatAssetClassBadge, formatAssetPrice, getCurrencySymbol, normalizeAssetClass } from "@/lib/asset-utils";

const TYPE_FILTERS = [
  { id: "all", label: "All Opportunities" },
  { id: "dip_buy", label: "📉 Dip Buys" },
  { id: "momentum", label: "🚀 Momentum" },
  { id: "income", label: "💵 Income" },
  { id: "undervalued", label: "🔍 Undervalued" },
  { id: "analyst_upside", label: "🎯 Analyst Picks" },
];

const COLOR_MAP: Record<string, string> = {
  emerald: "bg-emerald-500/10 border-emerald-500/30 text-emerald-400",
  blue: "bg-blue-500/10 border-blue-500/30 text-blue-400",
  amber: "bg-amber-500/10 border-amber-500/30 text-amber-400",
  violet: "bg-violet-500/10 border-violet-500/30 text-violet-400",
  cyan: "bg-cyan-500/10 border-cyan-500/30 text-cyan-400",
};

export default function OpportunitiesPage() {
  const [opportunities, setOpportunities] = useState<any[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState("all");
  const [search, setSearch] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    const fetchData = async () => {
      try {
        setError(null);
        const res = await fetch('/api/opportunities', { signal: controller.signal });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || ("Failed to fetch opportunities (" + res.status + ")"));
        }
        const data = await res.json();
        setOpportunities(data.opportunities || []);
        setTotalMatches(data.total ?? (data.opportunities?.length || 0));
      } catch (err: any) {
        if (err.name !== 'AbortError') {
          console.error('Failed to fetch opportunities:', err);
          setError(err.message || 'Something went wrong');
        }
      } finally {
        setLoading(false);
      }
    };
    fetchData();
    return () => controller.abort();
  }, []);

  const filtered = opportunities.filter(o => {
    const matchesType = activeFilter === "all" || o.type === activeFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch = q === "" ||
      o.ticker.toLowerCase().includes(q) ||
      (o.short_name || "").toLowerCase().includes(q) ||
      (o.sector || "").toLowerCase().includes(q);
    return matchesType && matchesSearch;
  });

  return (
    <div className="w-full min-w-0 overflow-x-hidden font-sans animate-fade-in space-y-10">
      <div>
        <p className="text-emerald-400 mt-2 font-mono text-xs sm:text-sm uppercase tracking-widest">
          Real-time quantitative signals across global equities — dips, momentum, income, value &amp; analyst targets
        </p>
      </div>

      {/* Interactive Stats bar */}
      {!loading && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          {TYPE_FILTERS.slice(1).map(f => {
            const count = opportunities.filter(o => o.type === f.id).length;
            const isSelected = activeFilter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setActiveFilter(isSelected ? "all" : f.id)}
                className={`rounded-xl p-4 text-center transition-all border cursor-pointer ${
                  isSelected
                    ? "bg-emerald-500/10 border-emerald-500/50 text-emerald-300"
                    : "bg-zinc-950 border-zinc-800 hover:border-zinc-700 text-white"
                }`}
              >
                <p className="text-2xl font-black font-mono">{count}</p>
                <p className="text-xs text-zinc-400 mt-1">{f.label}</p>
              </button>
            );
          })}
        </div>
      )}

      {/* Filters + Search */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="flex gap-2 flex-wrap">
          {TYPE_FILTERS.map(f => (
            <button
              key={f.id}
              onClick={() => setActiveFilter(f.id)}
              className={`px-4 py-2 rounded-xl text-sm font-medium transition-colors border cursor-pointer ${
                activeFilter === f.id
                  ? "bg-emerald-500/10 border-emerald-500/50 text-emerald-400"
                  : "bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-600"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <input
          type="text"
          placeholder="Search ticker, name, or sector..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="w-full sm:max-w-xs xl:w-64 shrink-0 bg-zinc-950 border border-zinc-800 rounded-xl px-4 py-2 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/50 font-mono"
        />
      </div>

      {/* Results count */}
      <p className="font-mono text-xs text-zinc-500 uppercase tracking-widest">
        {loading
          ? "Scanning all tracked assets..."
          : `${filtered.length} opportunities shown${totalMatches > opportunities.length ? ` (${totalMatches.toLocaleString('en-US')} total signals scanned)` : ""}`}
      </p>

      {/* Cards grid */}
      {error ? (
        <div className="flex flex-col items-center justify-center p-8 text-center space-y-4">
          <div className="text-red-400 font-mono text-sm">{error || "Something went wrong loading this."}</div>
          <button onClick={() => window.location.reload()} className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-md text-sm text-white cursor-pointer">Try again</button>
        </div>
      ) : loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-4">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 animate-pulse h-40" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 2xl:grid-cols-3 gap-5">
          {filtered.map((o, i) => {
            const sym = getCurrencySymbol(o.ticker, o.asset_class);
            const normClass = normalizeAssetClass(o.asset_class);
            const capVal = o.usd_cap || o.market_cap;
            return (
              <Link
                key={`${o.ticker}-${o.type}-${i}`}
                href={`/portfolio/explore/${encodeURIComponent(normClass)}/${encodeURIComponent(o.ticker)}`}
                className="block min-w-0 bg-zinc-950 border border-zinc-800 rounded-2xl p-5 hover:border-emerald-500/40 transition-colors"
              >
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="min-w-0 flex-1">
                    <span className={`inline-block px-2 py-1 rounded-lg text-xs font-mono border mb-2 ${COLOR_MAP[o.color]}`}>
                      {o.label}
                    </span>
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-black text-lg font-mono text-emerald-400">{o.ticker}</span>
                      <span className="text-xs text-zinc-500 whitespace-nowrap">{formatAssetClassBadge(o.asset_class, o.ticker, o.sub_class)}</span>
                    </div>
                    <p className="text-xs text-zinc-500 truncate">{o.short_name}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="font-mono font-bold text-white">{formatAssetPrice(o.price, sym, o.ticker, normClass)}</p>
                    <p className="text-xs text-zinc-500 truncate max-w-[120px]">{o.sector || "—"}</p>
                  </div>
                </div>
                <p className="text-xs text-zinc-400 mb-4 leading-relaxed">{o.desc}</p>
                <div className="grid grid-cols-3 gap-2 pt-3 border-t border-zinc-800">
                  <div>
                    <p className="text-[10px] text-zinc-600 uppercase font-mono">Rev Growth</p>
                    <p className="text-xs font-mono text-emerald-400 font-medium leading-relaxed">
                      {o.revenue_growth != null
                        ? o.revenue_growth > 5
                          ? ">500%"
                          : `${(o.revenue_growth * 100).toFixed(1)}%`
                        : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-zinc-600 uppercase font-mono">Div Yield</p>
                    <p className="text-xs font-mono text-zinc-300 font-medium leading-relaxed">
                      {o.dividend_yield != null
                        ? `${Number(o.dividend_yield).toFixed(2)}%`
                        : "—"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] text-zinc-600 uppercase font-mono">Mkt Cap (USD)</p>
                    <p className="text-xs font-mono text-zinc-300 font-medium leading-relaxed">
                      {capVal
                        ? capVal >= 1e12
                          ? `$${(capVal / 1e12).toFixed(1)}T`
                          : capVal >= 1e9
                            ? `$${(capVal / 1e9).toFixed(1)}B`
                            : `$${(capVal / 1e6).toFixed(0)}M`
                        : "—"}
                    </p>
                  </div>
                </div>
              </Link>
            );
          })}
          {filtered.length === 0 && (
            <div className="col-span-full py-20 text-center text-zinc-500">
              No opportunities match this filter right now.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

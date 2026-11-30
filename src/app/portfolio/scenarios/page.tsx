"use client";
import { useState, useRef, useEffect, useMemo } from "react";
import Link from "next/link";
import DynamicScenarioCard, {
  DynamicScenario,
  SCENARIO_CATEGORY_LABELS,
} from "@/components/DynamicScenarioCard";
import { RefreshCw, ShieldCheck, Search } from "lucide-react";
import { formatAssetPrice, getCurrencySymbol, normalizeAssetClass } from "@/lib/asset-utils";
import { createClient } from "@/utils/supabase/client";

const SCENARIOS = [
  { key: "us_china_tension", title: "🇺🇸🇨🇳 US-China Tensions", desc: "Rotate to domestic US, gold, defense" },
  { key: "inflation_high", title: "📈 High Inflation", desc: "Commodities, REITs, dividend stocks" },
  { key: "rate_hike", title: "🏦 Rate Hike Cycle", desc: "Financials gain, growth stocks drop" },
  { key: "recession_fear", title: "📉 Recession Fear", desc: "Defensive sectors, bonds, gold" },
  { key: "ai_boom", title: "🤖 AI Boom", desc: "Semiconductors, cloud, data infrastructure" },
  { key: "india_growth", title: "🇮🇳 India Growth Story", desc: "Indian equities, infrastructure, banking" },
];

const formatVal = (val: any, key: string) => {
  if (val === null || val === undefined || val === 0) return "—";
  if (key === "dividend_yield") return Number(val).toFixed(2) + "%";
  if (["revenue_growth", "earnings_growth", "profit_margins", "return_on_equity"].includes(key)) {
    const n = Number(val);
    if (n > 5) return ">500%";
    if (n < -1) return "<-100%";
    return (n * 100).toFixed(1) + "%";
  }
  if (key === "market_cap") {
    const abs = Math.abs(Number(val));
    if (!Number.isFinite(abs)) return "—";
    if (abs >= 1e12) return `$${(abs / 1e12).toFixed(1)}T`;
    if (abs >= 1e9) return `$${(abs / 1e9).toFixed(1)}B`;
    if (abs >= 1e6) return `$${(abs / 1e6).toFixed(1)}M`;
    return `$${(abs / 1e3).toFixed(1)}K`;
  }
  return typeof val === "number" ? val.toFixed(2) : val;
};

export default function ScenariosPage() {
  const [groups, setGroups] = useState<Array<{ label: string; assets: any[] }>>([]);
  const [alignment, setAlignment] = useState<{
    wellAligned: string[];
    considerAdding: string[];
    considerReducing: string[];
    coveragePct?: number;
  } | null>(null);
  const [userHoldingClasses, setUserHoldingClasses] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeScenario, setActiveScenario] = useState<(typeof SCENARIOS)[0] | null>(null);
  const [logic, setLogic] = useState("");
  const [error, setError] = useState("");

  const [dynamicScenarios, setDynamicScenarios] = useState<DynamicScenario[]>([]);
  const [loadingDynamic, setLoadingDynamic] = useState(true);
  const [dynamicError, setDynamicError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string>("");
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [newsSearch, setNewsSearch] = useState("");

  const autoSyncTriggeredRef = useRef(false);

  const triggerLiveNewsSync = async (isManual = false) => {
    if (isManual) setDynamicError("");
    setRefreshing(true);
    setSyncNotice(isManual ? "Fetching global headlines & building presets..." : "Refreshing stale feed in background...");
    try {
      const res = await fetch("/api/dynamic-scenarios/sync", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (isManual) setSyncNotice(data.error || "Could not refresh news right now.");
        return;
      }
      if (Array.isArray(data.scenarios) && data.scenarios.length > 0) {
        setDynamicScenarios(data.scenarios);
        if (data.scenarios[0]?.created_at) {
          setLastSyncedAt(data.scenarios[0].created_at);
        }
      }
      if (data.synced) {
        setSyncNotice(`Synced ${data.count} live scenarios from ${data.headlines_used || "latest"} headlines.`);
      } else if (data.cooldown) {
        setSyncNotice(
          isManual
            ? `Feed is already up to date (next live AI sync in ~${data.cooldownRemainingMin}m).`
            : ""
        );
      } else {
        setSyncNotice("");
      }
    } catch {
      if (isManual) setSyncNotice("Network error while syncing live news.");
    } finally {
      setRefreshing(false);
    }
  };

  const fetchDynamicScenarios = async () => {
    setDynamicError("");
    setLoadingDynamic(true);
    try {
      const res = await fetch("/api/dynamic-scenarios");
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || "Failed to load dynamic scenarios");
      }
      const data = await res.json();
      if (Array.isArray(data.scenarios)) {
        setDynamicScenarios(data.scenarios);
        setLastSyncedAt(data.lastSyncedAt || data.scenarios[0]?.created_at || null);
        // If DB scenarios are stale (>4h), automatically background-sync today's live news once
        if (data.isStale && !autoSyncTriggeredRef.current) {
          autoSyncTriggeredRef.current = true;
          triggerLiveNewsSync(false);
        }
      } else {
        setDynamicError("Failed to load dynamic scenarios");
      }
    } catch (e: any) {
      setDynamicError(e?.message || "Network error loading dynamic scenarios");
    } finally {
      setLoadingDynamic(false);
    }
  };

  useEffect(() => {
    fetchDynamicScenarios();
    // Pre-fetch signed-in user's Vault holding classes once for Evergreen scenario alignment
    const sb = createClient();
    sb.auth
      .getUser()
      .then(async ({ data: { user } }) => {
        if (!user) return;
        const { data: picks } = await sb
          .from("user_picks")
          .select("asset_class")
          .eq("user_id", user.id);
        if (Array.isArray(picks) && picks.length > 0) {
          const classes = Array.from(
            new Set(picks.map((p: any) => p.asset_class).filter(Boolean))
          ) as string[];
          setUserHoldingClasses(classes);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const availableCategories = useMemo(() => {
    const cats = new Set<string>();
    dynamicScenarios.forEach((s) => {
      if (s.category) cats.add(s.category);
    });
    return Array.from(cats);
  }, [dynamicScenarios]);

  const filteredDynamicScenarios = useMemo(() => {
    const q = newsSearch.trim().toLowerCase();
    return dynamicScenarios.filter((s) => {
      const matchesCat = selectedCategory === "all" || s.category === selectedCategory;
      const matchesQuery =
        !q ||
        s.title?.toLowerCase().includes(q) ||
        s.summary?.toLowerCase().includes(q) ||
        s.news_headline?.toLowerCase().includes(q) ||
        s.preset_portfolio?.some((p) => p.ticker.toLowerCase().includes(q));
      return matchesCat && matchesQuery;
    });
  }, [dynamicScenarios, selectedCategory, newsSearch]);

  const abortControllerRef = useRef<AbortController | null>(null);

  const fetchScenario = async (scenario: (typeof SCENARIOS)[0]) => {
    setLoading(true);
    setError("");
    setActiveScenario(scenario);
    setGroups([]);
    setLogic("");
    setAlignment(null);

    if (abortControllerRef.current) abortControllerRef.current.abort();
    abortControllerRef.current = new AbortController();

    try {
      const payload: Record<string, any> = { scenario_key: scenario.key };
      if (userHoldingClasses.length > 0) payload.user_holdings = userHoldingClasses;

      const res = await fetch("/api/scenario", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: abortControllerRef.current.signal,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `Scenario error (${res.status})`);
      }
      const data = await res.json();
      if (data.error) setError(data.error);
      if (data.groups) setGroups(data.groups);
      if (data.logic) setLogic(data.logic);
      if (data.alignment) setAlignment(data.alignment);
    } catch (e: any) {
      if (e.name !== "AbortError") setError(e?.message || "Failed to fetch scenario analysis");
    } finally {
      setLoading(false);
    }
  };

  const syncTimestampLabel = lastSyncedAt
    ? new Date(lastSyncedAt).toLocaleString("en-US", {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Live";

  return (
    <div className="bg-black text-white font-sans">
      <div className="pt-24 max-w-6xl mx-auto px-4 md:px-8 py-12 space-y-12">
        {/* Header */}
        <div className="text-center">
          <h1 className="text-4xl sm:text-5xl font-black tracking-tight">Scenario Engine</h1>
          <p className="text-emerald-400 mt-2 font-mono text-xs sm:text-sm uppercase tracking-widest">
            Live news-driven trade theses &amp; macro portfolio stress-testing
          </p>
        </div>

        {/* Trending Now (Dynamic) */}
        <div className="space-y-5">
          <div className="flex items-center justify-between flex-wrap gap-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-2xl font-bold tracking-tight">Trending Now</h2>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[10px] font-mono uppercase tracking-wider bg-emerald-500/10 border border-emerald-500/30 text-emerald-400">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                {refreshing ? "Syncing Live Feed..." : `Live Feed · ${syncTimestampLabel}`}
              </span>
            </div>
            <button
              onClick={() => triggerLiveNewsSync(true)}
              disabled={refreshing || loadingDynamic}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-800 bg-zinc-900/80 hover:bg-zinc-800 hover:border-emerald-500/40 text-xs font-mono text-zinc-200 transition-all disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? "animate-spin text-emerald-400" : "text-emerald-400"}`} />
              {refreshing ? "Analyzing Headlines..." : "Sync Latest News"}
            </button>
          </div>

          {syncNotice && (
            <div className="text-xs font-mono text-emerald-400/90 bg-emerald-500/5 border border-emerald-500/20 rounded-xl px-4 py-2.5">
              {syncNotice}
            </div>
          )}

          {/* Filter pills + search */}
          {!loadingDynamic && dynamicScenarios.length > 0 && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => setSelectedCategory("all")}
                  className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors border cursor-pointer ${
                    selectedCategory === "all"
                      ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                      : "bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700"
                  }`}
                >
                  All ({dynamicScenarios.length})
                </button>
                {availableCategories.map((cat) => (
                  <button
                    key={cat}
                    onClick={() => setSelectedCategory(cat)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-mono transition-colors border cursor-pointer capitalize ${
                      selectedCategory === cat
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                        : "bg-zinc-950 border-zinc-800 text-zinc-400 hover:border-zinc-700"
                    }`}
                  >
                    {SCENARIO_CATEGORY_LABELS[cat] || cat.replace(/_/g, " ")}
                  </button>
                ))}
              </div>
              <div className="relative w-full md:w-64 shrink-0">
                <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={newsSearch}
                  onChange={(e) => setNewsSearch(e.target.value)}
                  placeholder="Filter by theme or ticker..."
                  className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-9 pr-3 py-1.5 text-xs font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/50"
                />
              </div>
            </div>
          )}

          {loadingDynamic ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {[...Array(6)].map((_, i) => (
                <div key={i} className="h-52 rounded-2xl bg-zinc-950 border border-zinc-800 animate-pulse p-6" />
              ))}
            </div>
          ) : dynamicError ? (
            <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-6 text-rose-400 font-mono text-sm text-center space-y-3">
              <div>{dynamicError}</div>
              <button
                onClick={fetchDynamicScenarios}
                className="px-4 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : filteredDynamicScenarios.length > 0 ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 items-stretch">
              {filteredDynamicScenarios.map((scenario) => (
                <div key={scenario.id} className="min-w-0">
                  <DynamicScenarioCard scenario={scenario} />
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center text-zinc-500 font-mono py-8 bg-zinc-950 border border-zinc-800 rounded-2xl">
              {dynamicScenarios.length > 0
                ? "No scenarios match the active filter."
                : "No active events right now."}
            </div>
          )}
        </div>

        <div className="flex items-center gap-4">
          <div className="h-px bg-zinc-800 flex-1" />
          <h2 className="text-sm font-mono text-zinc-500 uppercase tracking-widest text-center whitespace-nowrap">
            Evergreen Macro Playbooks
          </h2>
          <div className="h-px bg-zinc-800 flex-1" />
        </div>

        {/* Scenario Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {SCENARIOS.map((s) => (
            <button
              key={s.key}
              onClick={() => fetchScenario(s)}
              className={`p-6 rounded-2xl border text-left transition-all cursor-pointer ${
                activeScenario?.key === s.key
                  ? "bg-emerald-900/20 border-emerald-500/50 shadow-[0_0_40px_-10px_rgba(16,185,129,0.4)]"
                  : "bg-zinc-950 border-zinc-800 hover:border-zinc-600 hover:bg-zinc-900/50"
              }`}
            >
              <h3 className="text-lg font-bold mb-1">{s.title}</h3>
              <p className="text-sm text-zinc-400">{s.desc}</p>
            </button>
          ))}
        </div>

        {/* Error */}
        {error && (
          <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-6 text-rose-400 font-mono text-sm text-center">
            {error}
          </div>
        )}

        {/* Results */}
        {activeScenario && !error && (
          <div className="space-y-8">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className={`${alignment ? "lg:col-span-2" : "lg:col-span-3"} bg-zinc-950 border border-emerald-900/30 rounded-2xl p-6`}>
                <p className="text-xs font-mono text-emerald-500 uppercase tracking-widest mb-2">
                  Why these assets? · {activeScenario.title}
                </p>
                <p className="text-zinc-300 leading-relaxed">{logic || activeScenario.desc}</p>
              </div>

              {alignment && (
                <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-mono text-emerald-400 uppercase tracking-widest">
                      <ShieldCheck className="w-4 h-4" />
                      Your Vault Fit
                    </span>
                    <span className="text-lg font-black font-mono text-white">
                      {alignment.coveragePct ?? 0}%
                    </span>
                  </div>
                  <div className="space-y-1.5 text-xs font-mono">
                    <div className="text-zinc-400">
                      Aligned:{" "}
                      <span className="text-emerald-400">
                        {alignment.wellAligned.length > 0 ? alignment.wellAligned.join(", ") : "None yet"}
                      </span>
                    </div>
                    {alignment.considerAdding.length > 0 && (
                      <div className="text-zinc-400">
                        Add exposure:{" "}
                        <span className="text-amber-400">{alignment.considerAdding.join(", ")}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {loading ? (
              <div className="py-12 text-center text-zinc-500 font-mono animate-pulse">
                Running scenario simulation...
              </div>
            ) : (
              groups.map((group) => (
                <div key={group.label}>
                  <p className="font-mono text-xs text-zinc-500 uppercase tracking-widest mb-4">{group.label}</p>
                  <div className="bg-zinc-950 border border-zinc-800 rounded-2xl overflow-hidden">
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-left">
                        <thead className="bg-zinc-900/50 border-b border-zinc-800">
                          <tr>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase">#</th>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase">Ticker</th>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase">Name</th>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Price</th>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Rev Growth</th>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Div Yield</th>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Market Cap</th>
                            <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Beta</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/50">
                          {group.assets.map((r, i) => {
                            const sym = getCurrencySymbol(r.ticker, r.asset_class);
                            const detailHref = `/portfolio/explore/${encodeURIComponent(normalizeAssetClass(r.asset_class))}/${encodeURIComponent(r.ticker)}`;
                            return (
                              <tr key={r.ticker} className="hover:bg-zinc-900/30 transition-colors">
                                <td className="p-4 text-zinc-600 font-mono">#{i + 1}</td>
                                <td className="p-4 font-bold font-mono">
                                  <Link href={detailHref} className="text-emerald-400 hover:text-emerald-300 hover:underline">
                                    {r.ticker}
                                  </Link>
                                </td>
                                <td className="p-4 text-zinc-300 truncate max-w-[200px]">
                                  <Link href={detailHref} className="hover:text-white transition-colors">
                                    {r.short_name || r.ticker}
                                  </Link>
                                </td>
                                <td className="p-4 text-right font-mono">
                                  {formatAssetPrice(r.price, sym, r.ticker, r.asset_class)}
                                </td>
                                <td
                                  className={`p-4 text-right font-mono ${
                                    r.revenue_growth > 0 ? "text-emerald-400" : r.revenue_growth < 0 ? "text-rose-400" : "text-zinc-400"
                                  }`}
                                >
                                  {formatVal(r.revenue_growth, "revenue_growth")}
                                </td>
                                <td className="p-4 text-right font-mono text-zinc-400">
                                  {formatVal(r.dividend_yield, "dividend_yield")}
                                </td>
                                <td className="p-4 text-right font-mono text-zinc-400">
                                  {formatVal(r.market_cap, "market_cap")}
                                </td>
                                <td
                                  className={`p-4 text-right font-mono ${
                                    r.beta == null
                                      ? "text-zinc-600"
                                      : r.beta < 1
                                      ? "text-emerald-400"
                                      : r.beta < 1.5
                                      ? "text-yellow-400"
                                      : "text-rose-400"
                                  }`}
                                >
                                  {r.beta != null ? r.beta.toFixed(2) : "—"}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}

"use client";
import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { Search, RotateCcw } from "lucide-react";
import { formatAssetClassBadge, formatAssetPrice, getCurrencySymbol, normalizeAssetClass } from "@/lib/asset-utils";

const PRACTICAL_FILTERS = [
  {
    id: "earn_more",
    label: "What can I earn?",
    desc: "High growth assets",
    filters: { sort_by: "revenue_growth", sort_dir: "desc", min_revenue_growth: 0.1 }
  },
  {
    id: "lose_less",
    label: "What can I lose?",
    desc: "Low risk, low volatility",
    filters: { sort_by: "beta", sort_dir: "asc", max_beta: 0.8 }
  },
  {
    id: "easy_exit",
    label: "How easily can I exit?",
    desc: "High liquidity assets",
    filters: { sort_by: "market_cap", sort_dir: "desc" }
  },
  {
    id: "income",
    label: "Passive income",
    desc: "High dividend yield (>2%)",
    filters: { sort_by: "dividend_yield", sort_dir: "desc", min_dividend_yield: 2 }
  },
  {
    id: "undervalued",
    label: "Low P/E, growing",
    desc: "P/E under 20, by earnings growth",
    filters: { sort_by: "earnings_growth", sort_dir: "desc", max_pe: 20 }
  },
  {
    id: "best_fintech",
    label: "Financial services",
    desc: "Financials ranked by revenue growth",
    filters: { asset_class: "Stocks", sector: "Financial Services", sort_by: "revenue_growth", sort_dir: "desc" }
  },
];

const SORT_OPTIONS = [
  { value: "revenue_growth", label: "Revenue Growth" },
  { value: "earnings_growth", label: "Earnings Growth" },
  { value: "pe_ratio", label: "P/E Ratio" },
  { value: "dividend_yield", label: "Dividend Yield" },
  { value: "market_cap", label: "Market Cap" },
  { value: "return_on_equity", label: "ROE" },
  { value: "profit_margins", label: "Profit Margins" },
  { value: "beta", label: "Beta (Risk)" },
  { value: "free_cashflow", label: "Free Cash Flow" },
  { value: "screen_score", label: "Screen Score" },
];

const formatMetric = (val: any, key: string, sym = '$') => {
  if (val === null || val === undefined) return "—";
  if (key === "dividend_yield") {
    return typeof val === "number" ? val.toFixed(2) + "%" : String(val);
  }
  if (["revenue_growth", "earnings_growth", "profit_margins", "return_on_equity"].includes(key)) {
    if (typeof val === "number") {
      if (val > 5) return ">500%";
      if (val < -1) return "<-100%";
      return (val * 100).toFixed(1) + "%";
    }
    return String(val);
  }
  if (key === "market_cap" || key === "free_cashflow") {
    const num = Number(val);
    if (!Number.isFinite(num)) return "—";
    const abs = Math.abs(num);
    const sign = num < 0 ? "-" : "";
    const cur = key === "market_cap" ? "$" : sym;
    if (abs >= 1e12) return `${sign}${cur}${(abs / 1e12).toFixed(1)}T`;
    if (abs >= 1e9) return `${sign}${cur}${(abs / 1e9).toFixed(1)}B`;
    if (abs >= 1e6) return `${sign}${cur}${(abs / 1e6).toFixed(0)}M`;
    if (abs >= 1e3) return `${sign}${cur}${(abs / 1e3).toFixed(0)}K`;
    return `${sign}${cur}${abs.toFixed(0)}`;
  }
  if (typeof val === "number") return val.toFixed(2);
  return val;
};

export default function ScreenerPage() {
  const [searchTerm, setSearchTerm] = useState("");
  const [assetClass, setAssetClass] = useState("All");
  const [subClass, setSubClass] = useState("All");
  const [sector, setSector] = useState("All Sectors");
  const [sortBy, setSortBy] = useState("revenue_growth");
  const [sortDir, setSortDir] = useState("desc");
  const [minMarketCap, setMinMarketCap] = useState("");
  const [maxPe, setMaxPe] = useState("");
  const [minDiv, setMinDiv] = useState("");
  const [minRevGrowth, setMinRevGrowth] = useState("");
  const [maxBeta, setMaxBeta] = useState("");
  const [minRoe, setMinRoe] = useState("");
  const [includeSecondary, setIncludeSecondary] = useState(false);
  const [results, setResults] = useState<any[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const moreAbortRef = useRef<AbortController | null>(null);
  const rawOffsetRef = useRef<number>(0);
  const appliedFiltersRef = useRef<any>(null);

  const buildFilters = () => ({
    search: searchTerm.trim() || undefined,
    asset_class: assetClass !== "All" ? assetClass : undefined,
    sub_class: (assetClass === "Stocks" || assetClass === "Funds") && subClass !== "All" ? subClass : undefined,
    include_secondary: includeSecondary || undefined,
    sector: sector !== "All Sectors" ? sector : undefined,
    sort_by: sortBy,
    sort_dir: sortDir,
    min_market_cap: minMarketCap ? Number(minMarketCap) * 1e9 : undefined,
    max_pe: maxPe ? Number(maxPe) : undefined,
    min_dividend_yield: minDiv ? Number(minDiv) : undefined,
    min_revenue_growth: minRevGrowth ? Number(minRevGrowth) / 100 : undefined,
    max_beta: maxBeta ? Number(maxBeta) : undefined,
    min_roe: minRoe ? Number(minRoe) / 100 : undefined,
  });

  const fetchResults = async (overrideFilters?: any) => {
    setLoading(true);
    setError(null);
    if (abortControllerRef.current) abortControllerRef.current.abort();
    if (moreAbortRef.current) moreAbortRef.current.abort();
    abortControllerRef.current = new AbortController();
    const activeFilters = overrideFilters || buildFilters();
    appliedFiltersRef.current = activeFilters;
    rawOffsetRef.current = 0;
    try {
      const res = await fetch("/api/screener", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 200, offset: 0, ...activeFilters }),
        signal: abortControllerRef.current.signal,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || ("Screener error (" + res.status + ")"));
      }
      const data = await res.json();
      if (data.results) {
        rawOffsetRef.current = data.rawCount ?? data.results.length;
        setResults(data.results);
        setTotalCount(data.total ?? data.results.length);
      }
    } catch (e: any) {
      if (e.name !== 'AbortError') {
        console.error(e);
        setError(e.message || 'Something went wrong');
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchMoreResults = async () => {
    if (loadingMore || loading || (totalCount !== null && rawOffsetRef.current >= totalCount)) return;
    setLoadingMore(true);
    if (moreAbortRef.current) moreAbortRef.current.abort();
    moreAbortRef.current = new AbortController();
    const nextOffset = rawOffsetRef.current || results.length;
    try {
      const res = await fetch("/api/screener", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ limit: 200, offset: nextOffset, ...(appliedFiltersRef.current || buildFilters()) }),
        signal: moreAbortRef.current.signal,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || ("Failed to fetch more (" + res.status + ")"));
      }
      const data = await res.json();
      if (data.results) {
        rawOffsetRef.current = nextOffset + (data.rawCount ?? data.results.length);
        setResults((prev) => {
          const existingTickers = new Set(prev.map(r => r.ticker));
          const newRows = data.results.filter((r: any) => !existingTickers.has(r.ticker));
          return [...prev, ...newRows];
        });
        if (data.total !== undefined) setTotalCount(data.total);
      }
    } catch (e: any) {
      if (e.name !== 'AbortError') {
        console.error(e);
        setError(e.message || 'Something went wrong');
      }
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
    const rawSector = params?.get("sector")?.trim();
    const rawClass = params?.get("class")?.trim();
    const KNOWN_SECTORS = [
      "Technology", "Healthcare", "Financial Services", "Energy", "Industrials",
      "Consumer Cyclical", "Consumer Defensive", "Basic Materials", "Real Estate",
      "Utilities", "Communication Services",
    ];
    const SECTOR_ALIASES: Record<string, string> = {
      defense: "Industrials",
      aerospace: "Industrials",
      tech: "Technology",
      semiconductors: "Technology",
      ai: "Technology",
      fintech: "Financial Services",
      financials: "Financial Services",
      finance: "Financial Services",
      consumer: "Consumer Cyclical",
      materials: "Basic Materials",
    };

    const initialOverrides: Record<string, any> = {};
    if (rawClass) {
      setAssetClass(rawClass);
      initialOverrides.asset_class = rawClass;
    }
    if (rawSector) {
      const matched =
        KNOWN_SECTORS.find((s) => s.toLowerCase() === rawSector.toLowerCase()) ||
        SECTOR_ALIASES[rawSector.toLowerCase()] ||
        null;
      if (matched) {
        setAssetClass("Stocks");
        setSector(matched);
        initialOverrides.asset_class = rawClass || "Stocks";
        initialOverrides.sector = matched;
      }
    }

    fetchResults(Object.keys(initialOverrides).length > 0 ? { sort_by: sortBy, sort_dir: sortDir, ...initialOverrides } : undefined);
    return () => { abortControllerRef.current?.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyPreset = (preset: typeof PRACTICAL_FILTERS[0]) => {
    setActivePreset(preset.id);
    const f = preset.filters as any;
    setSearchTerm("");
    setAssetClass(f.asset_class || "All");
    setSubClass(f.sub_class || "All");
    setSector(f.sector || "All Sectors");
    setSortBy(f.sort_by || "revenue_growth");
    setSortDir(f.sort_dir || "desc");
    setMinMarketCap("");
    setMaxPe(f.max_pe !== undefined ? String(f.max_pe) : "");
    setMinDiv(f.min_dividend_yield !== undefined ? String(f.min_dividend_yield) : "");
    setMinRevGrowth(f.min_revenue_growth !== undefined ? String(f.min_revenue_growth * 100) : "");
    setMaxBeta(f.max_beta !== undefined ? String(f.max_beta) : "");
    setMinRoe(f.min_roe !== undefined ? String(f.min_roe * 100) : "");
    fetchResults(f);
  };

  const resetAll = () => {
    setActivePreset(null);
    setSearchTerm("");
    setAssetClass("All");
    setSubClass("All");
    setSector("All Sectors");
    setSortBy("revenue_growth");
    setSortDir("desc");
    setMinMarketCap("");
    setMaxPe("");
    setMinDiv("");
    setMinRevGrowth("");
    setMaxBeta("");
    setMinRoe("");
    fetchResults({ sort_by: "revenue_growth", sort_dir: "desc" });
  };

  return (
    <div className="w-full min-w-0 font-sans animate-fade-in space-y-8">
      <div>
        <p className="text-emerald-400 mt-1 font-mono text-xs sm:text-sm uppercase tracking-widest">
          Screen 150,000+ listed assets by fundamentals, growth, yield and risk
        </p>
      </div>

      {/* Quick Filters */}
      <div>
        <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-3">Quick filters — what matters to you?</p>
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {PRACTICAL_FILTERS.map(p => (
            <button
              key={p.id}
              onClick={() => applyPreset(p)}
              className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                activePreset === p.id
                  ? "bg-emerald-500/10 border-emerald-500/50 text-emerald-400"
                  : "bg-zinc-950 border-zinc-800 hover:border-zinc-600 text-zinc-300"
              }`}
            >
              <div className="text-sm font-semibold leading-tight mb-1">{p.label}</div>
              <div className="text-xs text-zinc-500">{p.desc}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Advanced Filters */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setActivePreset(null);
                  fetchResults();
                }
              }}
              placeholder="Search ticker or company name (e.g. NVDA, Reliance)..."
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl pl-9 pr-3 py-2 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/50"
            />
          </div>
          <button
            type="button"
            onClick={resetAll}
            className="inline-flex items-center gap-1.5 text-xs font-mono text-zinc-400 hover:text-white px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 cursor-pointer self-start sm:self-auto"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset Filters
          </button>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3.5">
          <div className="space-y-1.5">
            <label htmlFor="assetClass" className="text-xs text-zinc-400">Asset Class</label>
            <select id="assetClass" value={assetClass} onChange={e => {
              const v = e.target.value;
              setAssetClass(v);
              setSubClass("All");
            }}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100">
              {["All","Stocks","Funds","REIT","Crypto","Commodity","Bond","Forex","Index"].map(a => (
                <option key={a} value={a}>{a}</option>
              ))}
            </select>
          </div>
          {assetClass === "Stocks" && (
            <div className="space-y-1.5">
              <label htmlFor="subClass" className="text-xs text-zinc-400">Stock Region</label>
              <select
                id="subClass"
                value={subClass}
                onChange={e => setSubClass(e.target.value)}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100"
              >
                <option value="All">All Stocks</option>
                <option value="US">US</option>
                <option value="Indian">Indian</option>
                <option value="International">International</option>
              </select>
            </div>
          )}
          {assetClass === "Funds" && (
            <div className="space-y-1.5">
              <label htmlFor="fundType" className="text-xs text-zinc-400">Fund Type</label>
              <select
                id="fundType"
                value={subClass}
                onChange={e => setSubClass(e.target.value)}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100"
              >
                <option value="All">All Funds</option>
                <option value="ETF">ETFs</option>
                <option value="Mutual Fund">Mutual Funds</option>
              </select>
            </div>
          )}
          <label className="flex items-center gap-2 text-xs text-zinc-400 self-end pb-2.5 cursor-pointer">
            <input type="checkbox" checked={includeSecondary} onChange={e => setIncludeSecondary(e.target.checked)} className="accent-emerald-500" />
            Include other exchanges&apos; listings
          </label>
          <div className="space-y-1.5">
            <label htmlFor="sector" className="text-xs text-zinc-400">Sector</label>
            <select id="sector" value={sector} onChange={e => setSector(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100">
              {["All Sectors","Technology","Healthcare","Financial Services","Energy","Industrials","Consumer Cyclical","Consumer Defensive","Basic Materials","Real Estate","Utilities","Communication Services"].map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="sortBy" className="text-xs text-zinc-400">Sort By</label>
            <select id="sortBy" value={sortBy} onChange={e => setSortBy(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100">
              {SORT_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="sortDir" className="text-xs text-zinc-400">Direction</label>
            <select id="sortDir" value={sortDir} onChange={e => setSortDir(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100">
              <option value="desc">Best First</option>
              <option value="asc">Lowest First</option>
            </select>
          </div>
          <div className="space-y-1.5">
            <label htmlFor="minMarketCap" className="text-xs text-zinc-400">Min Cap (B)</label>
            <input id="minMarketCap" type="number" value={minMarketCap} onChange={e => setMinMarketCap(e.target.value)}
              placeholder="e.g. 1"
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="maxPe" className="text-xs text-zinc-400">Max P/E</label>
            <input id="maxPe" type="number" value={maxPe} onChange={e => setMaxPe(e.target.value)}
              placeholder="e.g. 25"
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="minDiv" className="text-xs text-zinc-400">Min Div Yield (%)</label>
            <input id="minDiv" type="number" value={minDiv} onChange={e => setMinDiv(e.target.value)}
              placeholder="e.g. 3"
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="minRevGrowth" className="text-xs text-zinc-400">Min Rev Growth (%)</label>
            <input id="minRevGrowth" type="number" value={minRevGrowth} onChange={e => setMinRevGrowth(e.target.value)}
              placeholder="e.g. 10"
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="maxBeta" className="text-xs text-zinc-400">Max Beta (Risk)</label>
            <input id="maxBeta" type="number" value={maxBeta} onChange={e => setMaxBeta(e.target.value)}
              placeholder="e.g. 1.2"
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
          </div>
          <div className="space-y-1.5">
            <label htmlFor="minRoe" className="text-xs text-zinc-400">Min ROE (%)</label>
            <input id="minRoe" type="number" value={minRoe} onChange={e => setMinRoe(e.target.value)}
              placeholder="e.g. 15"
              className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
          </div>
          <div className="space-y-1.5 flex items-end col-span-2 lg:col-span-2">
            <button onClick={() => { setActivePreset(null); fetchResults(); }}
              className="w-full bg-emerald-500 hover:bg-emerald-400 text-black font-bold rounded-xl p-2.5 text-sm transition-colors cursor-pointer">
              {loading ? "Screening..." : "Screen"}
            </button>
          </div>
        </div>
      </div>

      {/* Results count */}
      {totalCount !== null && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 font-mono text-xs text-zinc-500 uppercase tracking-widest">
          <span>
            Showing top {results.length.toLocaleString('en-US')} of {totalCount.toLocaleString('en-US')} matching assets
          </span>
          <span className="text-zinc-600">
            Database: 149,000+ global assets
          </span>
        </div>
      )}

      {/* Results Table */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl overflow-hidden">
        <div className="overflow-x-auto">
        {error ? (
          <div className="flex flex-col items-center justify-center p-8 text-center space-y-4">
            <div className="text-red-400 font-mono text-sm">{error || "Something went wrong loading this."}</div>
            <button onClick={() => fetchResults()} className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-md text-sm text-white cursor-pointer">Try again</button>
          </div>
        ) : (
        <table className="w-full text-left text-xs sm:text-sm">
          <thead className="bg-zinc-900/60 text-zinc-400 border-b border-zinc-800">
            <tr>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider">Rank</th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider">Asset</th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider hidden lg:table-cell">Class / Sector</th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider text-right">Price</th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider text-right whitespace-nowrap">
                {SORT_OPTIONS.find(o => o.value === sortBy)?.label || sortBy}
              </th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider text-right hidden md:table-cell">Rev Growth</th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider text-right hidden 2xl:table-cell">Beta</th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider text-right hidden 2xl:table-cell">Liquidity</th>
              <th className="px-3 py-3 font-mono text-[11px] uppercase tracking-wider text-right" title="Screen score (0-100): revenue growth up to 40, low beta up to 40, size up to 10, P/E under 30 adds 10. Not the same as the asset page risk score.">Screen score</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-zinc-800/50">
            {loading ? (
              <tr>
                <td colSpan={9} className="p-12 text-center text-zinc-500 font-mono animate-pulse">
                  Screening assets...
                </td>
              </tr>
            ) : results.length === 0 ? (
              <tr>
                <td colSpan={9} className="p-12 text-center text-zinc-500">
                  No assets match these criteria. Try relaxing the filters.
                </td>
              </tr>
            ) : (
              results.map((r, i) => {
                const sym = getCurrencySymbol(r.ticker, r.asset_class);
                const detailHref = `/portfolio/explore/${encodeURIComponent(normalizeAssetClass(r.asset_class))}/${encodeURIComponent(r.ticker)}`;
                return (
                <tr key={r.ticker} className="hover:bg-zinc-900/30 transition-colors font-medium">
                  <td className="px-3 py-3 text-zinc-500 font-mono whitespace-nowrap">#{i + 1}</td>
                  <td className="px-3 py-3 max-w-[190px]">
                    <Link href={detailHref} className="block group">
                      <span className="font-bold font-mono text-emerald-400 group-hover:text-emerald-300 group-hover:underline block">
                        {r.ticker}
                      </span>
                      <span className="text-xs text-zinc-400 truncate block">
                        {r.short_name || r.ticker}
                      </span>
                    </Link>
                  </td>
                  <td className="px-3 py-3 text-zinc-500 text-xs hidden lg:table-cell max-w-[190px] truncate">
                    <span className="text-zinc-300">{formatAssetClassBadge(r.asset_class, r.ticker, r.sub_class)}</span>
                    {r.sector && <span className="text-zinc-500"> · {r.sector}</span>}
                  </td>
                  <td className="px-3 py-3 text-right font-mono whitespace-nowrap">
                    {formatAssetPrice(r.price, sym, r.ticker, r.asset_class)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-emerald-400 whitespace-nowrap">
                    {formatMetric(r[sortBy], sortBy, sym)}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-xs text-zinc-400 hidden md:table-cell whitespace-nowrap">
                    {r.revenue_growth != null
                      ? r.revenue_growth > 5
                        ? ">500%"
                        : `${(r.revenue_growth * 100).toFixed(1)}%`
                      : "—"}
                  </td>
                  <td className={`px-3 py-3 text-right font-mono text-xs hidden 2xl:table-cell whitespace-nowrap ${
                    r.beta == null ? 'text-zinc-600' :
                    r.beta < 1 ? 'text-emerald-400' : r.beta < 1.5 ? 'text-yellow-400' : 'text-rose-400'
                  }`}>
                    {r.beta != null ? Number(r.beta).toFixed(2) : "—"}
                  </td>
                  <td className={`px-3 py-3 text-right font-mono text-xs hidden 2xl:table-cell whitespace-nowrap ${
                    r.how_easy_exit === 'Very Easy' ? 'text-emerald-400' :
                    r.how_easy_exit === 'Easy' ? 'text-blue-400' :
                    r.how_easy_exit === 'Moderate' ? 'text-yellow-400' : 'text-zinc-500'
                  }`}>{r.how_easy_exit}</td>
                  <td className="px-3 py-3 text-right whitespace-nowrap">
                    <span className={`px-2 py-1 rounded-lg font-mono text-xs font-bold ${
                      r.investment_score > 60 ? 'bg-emerald-500/20 text-emerald-400' :
                      r.investment_score > 40 ? 'bg-yellow-500/20 text-yellow-400' :
                      'bg-zinc-800 text-zinc-400'
                    }`}>
                      {r.investment_score}
                    </span>
                  </td>
                </tr>
                );
              })
            )}
          </tbody>
        </table>
        )}
        </div>

        {/* Load More Button */}
        {results.length > 0 && totalCount !== null && results.length < totalCount && (
          <div className="flex justify-center p-6 border-t border-zinc-800/80 bg-zinc-950/80">
            <button
              onClick={fetchMoreResults}
              disabled={loadingMore}
              className="px-8 py-3 bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-emerald-400 font-mono text-xs font-bold rounded-xl transition-all disabled:opacity-50 flex items-center gap-2 cursor-pointer"
            >
              {loadingMore ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />
                  <span>Loading next 200 assets…</span>
                </>
              ) : (
                <span>Load More Assets ({results.length.toLocaleString('en-US')} of {totalCount.toLocaleString('en-US')})</span>
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

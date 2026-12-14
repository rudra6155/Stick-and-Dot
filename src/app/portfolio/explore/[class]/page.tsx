"use client";

import { useCallback, useEffect, useRef, useState, use } from "react";
import Link from "next/link";
import { fetchAssetsPaginated, fetchAssetClassCounts } from "@/app/actions";
import { createClient } from "@/utils/supabase/client";
import { useDismiss } from "@/lib/use-dismiss";
import { Search, Filter, ArrowUp, ArrowDown, ArrowLeft, Settings2, Check, ChevronDown } from "lucide-react";
import { AssetCard, AVAILABLE_METRICS } from "@/components/AssetCard";
import { motion, AnimatePresence } from "framer-motion";
import { normalizeAssetClass, inferStockSubClassFilter, inferFundSubClassFilter } from "@/lib/asset-utils";

type SubTab = 'All' | 'US' | 'Indian' | 'International' | 'ETF' | 'Mutual Fund';
const SUB_TABS: Record<string, { id: SubTab; label: string; badge: string; countKey: string }[]> = {
  Stocks: [
    { id: 'All', label: 'All Stocks', badge: '⊕', countKey: 'Stocks' },
    { id: 'US', label: 'US', badge: '', countKey: 'Stocks:US' },
    { id: 'Indian', label: 'Indian', badge: '', countKey: 'Stocks:Indian' },
    { id: 'International', label: 'International', badge: '', countKey: 'Stocks:International' },
  ],
  Funds: [
    { id: 'All', label: 'All Funds', badge: '⊕', countKey: 'Funds' },
    { id: 'ETF', label: 'ETFs', badge: '', countKey: 'Funds:ETF' },
    { id: 'Mutual Fund', label: 'Mutual Funds', badge: '', countKey: 'Funds:Mutual Fund' },
  ],
};

type Asset = any;

const sortOptions = ["Market Cap", "Price", "Revenue Growth", "P/E", "Div Yield", "Near 52W High", "Beta"];

function getDefaultMetrics(cls: string): string[] {
  if (cls === "Index" || cls === "Bond" || cls === "Commodity" || cls === "Forex") {
    return ["high52Week", "low52Week", "ma50Day", "ma200Day"];
  }
  if (cls === "Crypto") {
    return ["marketCap", "volume", "high52Week", "low52Week"];
  }
  if (cls === "Funds") {
    return ["dividendYield", "high52Week", "low52Week", "ma200Day"];
  }
  return ["marketCap", "peRatio", "dividendYield", "beta"];
}

export default function AssetClassPage({
  params,
  searchParams,
}: {
  params: Promise<{ class: string }>;
  searchParams: Promise<{ sub?: string }>;
}) {
  const { class: encodedClass } = use(params);
  const resolvedSearchParams = use(searchParams);
  let rawAssetClass = encodedClass;
  try {
    rawAssetClass = decodeURIComponent(encodedClass);
  } catch {}
  const assetClass = normalizeAssetClass(rawAssetClass);
  const paramSub = inferStockSubClassFilter(resolvedSearchParams?.sub);
  const routeSub = inferStockSubClassFilter(rawAssetClass);
  const fundSub = inferFundSubClassFilter(rawAssetClass, resolvedSearchParams?.sub);
  const [subClass, setSubClass] = useState<SubTab>(
    assetClass === "Stocks" ? (paramSub !== "All" ? paramSub : routeSub) : assetClass === "Funds" ? fundSub : "All"
  );
  const subTabs = SUB_TABS[assetClass];
  
  const [assets, setAssets] = useState<Asset[]>([]);
  const [liveDataMap, setLiveDataMap] = useState<Record<string, any>>({});
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [sortBy, setSortBy] = useState("Market Cap");
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [isSortOpen, setIsSortOpen] = useState(false);
  const [isMetricsOpen, setIsMetricsOpen] = useState(false);
  const menusRef = useRef<HTMLDivElement>(null);
  const closeMenus = useCallback(() => { setIsSortOpen(false); setIsMetricsOpen(false); }, []);
  useDismiss(menusRef, isSortOpen || isMetricsOpen, closeMenus);
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>(() => getDefaultMetrics(assetClass));

  useEffect(() => {
    setSelectedMetrics(getDefaultMetrics(assetClass));
  }, [assetClass]);

  const toggleMetric = (id: string) => {
    setSelectedMetrics(prev =>
      prev.includes(id) ? prev.filter(m => m !== id) : [...prev, id]
    );
  };
  
  const [offset, setOffset] = useState(0);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [liveCount, setLiveCount] = useState<number | null>(null);
  const [classCounts, setClassCounts] = useState<Record<string, number> | null>(null);
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  
  const [requestName, setRequestName] = useState("");
  const [requestNote, setRequestNote] = useState("");
  const [requestStatus, setRequestStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const supabase = createClient();
  
  // We use selectedMetrics from state now

  useEffect(() => {
    if (assetClass === "Funds") {
      setSubClass(inferFundSubClassFilter(rawAssetClass, resolvedSearchParams?.sub));
      return;
    }
    if (assetClass !== "Stocks") {
      setSubClass("All");
      return;
    }
    const nextParamSub = inferStockSubClassFilter(resolvedSearchParams?.sub);
    const nextRouteSub = inferStockSubClassFilter(rawAssetClass);
    setSubClass(nextParamSub !== "All" ? nextParamSub : nextRouteSub);
  }, [assetClass, rawAssetClass, resolvedSearchParams?.sub]);

  useEffect(() => {
    fetchAssetClassCounts().catch(() => ({} as Record<string, number>)).then(counts => {
      setClassCounts((counts as Record<string, number>) || {});
    });
  }, []);

  useEffect(() => {
    if (!classCounts) return;
    const countKey = subTabs && subClass !== "All" ? `${assetClass}:${subClass}` : assetClass;
    setLiveCount(classCounts[countKey] ?? classCounts[rawAssetClass] ?? 0);
  }, [classCounts, assetClass, rawAssetClass, subClass, subTabs]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setAssets([]);
    setOffset(0);
    setTotalCount(null);
  }, [debouncedSearchQuery, sortBy, sortDir, assetClass, subClass]);

  useEffect(() => {
    let active = true;
    const loadAssets = async () => {
      setLoading(true);
      setError(null);
      try {
        const { assets: newAssets, totalCount: newTotal, error: loadError } = await fetchAssetsPaginated({
          limit: 40,
          offset,
          searchQuery: debouncedSearchQuery,
          activeClass: assetClass,
          activeSubClass: subTabs ? subClass : "All",
          activeSector: "All Sectors",
          sortBy,
          sortDir
        });
        if (loadError) throw new Error(loadError);
        if (active) {
          setAssets(prev => {
            const base = offset === 0 ? [] : prev;
            const existing = new Set(base.map((a: any) => a.symbol));
            const distinctNew = newAssets.filter((a: any) => {
              if (!a?.symbol || existing.has(a.symbol)) return false;
              existing.add(a.symbol);
              return true;
            });
            return [...base, ...distinctNew];
          });
          setTotalCount(newTotal);
        }
      } catch (err: any) {
        console.error("Failed to load assets", err);
        if (active) setError(err.message || 'Something went wrong');
      } finally {
        if (active) setLoading(false);
      }
    };
    loadAssets();
    return () => { active = false; };
  }, [offset, debouncedSearchQuery, sortBy, sortDir, assetClass, subClass]);

  // Live prices for every loaded card (200 per request), refreshed each minute while visible.
  useEffect(() => {
    if (!assets || assets.length === 0) return;
    let isMounted = true;

    const fetchLive = async () => {
      if (document.visibilityState === 'hidden') return;
      const visibleTickers = Array.from(new Set(assets.map(a => a.symbol).filter(Boolean)));
      if (visibleTickers.length === 0) return;

      for (let i = 0; i < visibleTickers.length; i += 200) {
        const chunk = visibleTickers.slice(i, i + 200);
        try {
          const res = await fetch('/api/live-prices', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tickers: chunk }),
          });
          if (!res.ok) continue;
          const json = await res.json();
          if (isMounted && json.data) {
            setLiveDataMap(prev => ({ ...prev, ...json.data }));
          }
        } catch (err) {
          console.warn("Failed to fetch live prices in explore:", err);
        }
      }
    };

    fetchLive();
    const interval = setInterval(fetchLive, 60000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, [assets]);

  const toggleSortDir = () => {
    setSortDir(d => d === 'desc' ? 'asc' : 'desc');
    setOffset(0);
  };

  const handleRequestSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requestName.trim()) return;
    
    setRequestStatus('loading');
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        setRequestStatus('error');
        return;
      }
      
      const { error } = await supabase.from('asset_requests').insert({
        user_id: user.id,
        requested_name: requestName.trim(),
        note: requestNote
      });
      
      if (error) throw error;
      setRequestStatus('success');
      setRequestName("");
      setRequestNote("");
      setTimeout(() => setRequestStatus('idle'), 5000);
    } catch (err) {
      console.error(err);
      setRequestStatus('error');
    }
  };

  return (
    <div className="bg-black text-white font-sans pb-16">
      <div className="space-y-6">
        
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <Link href="/portfolio/explore" className="p-2 bg-zinc-900 hover:bg-zinc-800 rounded-full transition-colors text-zinc-400 hover:text-white">
              <ArrowLeft className="w-5 h-5" />
            </Link>
            <div>
              <h1 className="text-3xl md:text-4xl font-black tracking-tight">
                {assetClass}{subTabs && subClass !== "All" ? ` · ${subClass}` : ""}
              </h1>
              <p className="text-sm font-mono text-zinc-500 mt-1 uppercase tracking-widest">
                {liveCount !== null ? liveCount.toLocaleString('en-US') : "..."} Assets
              </p>
              {subTabs && (
                <div className="flex flex-wrap items-center gap-2 mt-4">
                  {subTabs.map(tab => {
                    const activeTab = subClass === tab.id;
                    const tabCount = classCounts?.[tab.countKey];
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setSubClass(tab.id)}
                        className={`px-3.5 py-1.5 rounded-full text-xs font-mono transition-all flex items-center gap-1.5 border ${
                          activeTab
                            ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40 font-semibold"
                            : "bg-zinc-900/70 text-zinc-400 border-zinc-800 hover:text-white hover:border-zinc-700"
                        }`}
                      >
                        <span>{tab.badge}</span>
                        <span>{tab.label}</span>
                        {typeof tabCount === "number" && (
                          <span className={`text-[10px] ${activeTab ? "text-emerald-400/80" : "text-zinc-500"}`}>
                            {tabCount.toLocaleString('en-US')}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Filters Bar */}
        <div className="relative z-40 flex flex-wrap items-center gap-3 bg-zinc-950/50 p-4 border border-zinc-800/50 rounded-2xl backdrop-blur-xl">
          {/* Search */}
          <div className="relative flex-1 min-w-[220px]">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-500" />
            <input 
              type="text" 
              aria-label="Search in this class"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search in this class..." 
              className="w-full bg-zinc-900/50 border border-zinc-800 rounded-xl py-2 pl-10 pr-4 text-sm text-white focus:outline-none focus:border-emerald-500/50 transition-colors"
            />
          </div>

          {/* Controls */}
          <div ref={menusRef} className="flex items-center gap-2 flex-wrap shrink-0">
            {/* Metrics Dropdown */}
            <div className="relative shrink-0">
              <button 
                onClick={() => { setIsMetricsOpen(!isMetricsOpen); setIsSortOpen(false); }}
                aria-expanded={isMetricsOpen}
                aria-label="Toggle metrics menu"
                className="flex items-center gap-2 px-4 py-2 bg-zinc-900/50 border border-zinc-800 rounded-xl text-sm hover:bg-zinc-800 transition-colors"
              >
                <Settings2 className="w-4 h-4 text-zinc-400" />
                <span className="hidden sm:inline text-zinc-400">Metrics</span>
                <ChevronDown className={`w-4 h-4 text-zinc-400 transition-transform ${isMetricsOpen ? "rotate-180" : ""}`} />
              </button>
              <AnimatePresence>
                {isMetricsOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: 10 }}
                    className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 w-[min(20rem,calc(100vw-4rem))] max-h-[min(24rem,60vh)] overflow-y-auto overscroll-contain bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl z-50 p-2 grid grid-cols-2 gap-1"
                  >
                    {AVAILABLE_METRICS.map(metric => {
                      const isSelected = selectedMetrics.includes(metric.id);
                      return (
                        <button
                          key={metric.id}
                          onClick={() => toggleMetric(metric.id)}
                          aria-pressed={isSelected}
                          className={`flex items-center gap-1.5 px-2 py-2 rounded-xl text-[11px] font-medium transition-colors ${isSelected ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-zinc-800 text-zinc-400"}`}
                        >
                          <div className={`w-3 h-3 rounded flex items-center justify-center shrink-0 border transition-colors ${isSelected ? "border-emerald-500 bg-emerald-500/20" : "border-zinc-700"}`}>
                            {isSelected && <Check size={8} className="text-emerald-400" />}
                          </div>
                          {metric.label}
                        </button>
                      );
                    })}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Sort Dropdown */}
            <div className="relative shrink-0">
              <button 
                onClick={() => { setIsSortOpen(!isSortOpen); setIsMetricsOpen(false); }}
                aria-expanded={isSortOpen}
                aria-label={`Toggle sort menu, currently sorted by ${sortBy}`}
                className="flex items-center gap-2 px-4 py-2 bg-zinc-900/50 border border-zinc-800 rounded-xl text-sm hover:bg-zinc-800 transition-colors"
              >
                <Filter className="w-4 h-4 text-zinc-400" />
                <span className="hidden sm:inline text-zinc-400">Sort by:</span>
                <span className="font-medium text-emerald-400">{sortBy}</span>
              </button>
              
              {isSortOpen && (
                <div className="absolute left-0 sm:left-auto sm:right-0 top-full mt-2 w-48 bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl overflow-hidden z-20">
                  {sortOptions.map(opt => (
                    <button
                      key={opt}
                      onClick={() => {
                        setSortBy(opt);
                        setIsSortOpen(false);
                      }}
                      className={`w-full text-left px-4 py-3 text-sm transition-colors ${
                        sortBy === opt ? 'bg-emerald-500/10 text-emerald-400' : 'text-zinc-400 hover:bg-zinc-800 hover:text-white'
                      }`}
                    >
                      {opt}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Asc/Desc Toggle */}
            <button
              onClick={toggleSortDir}
              aria-label={sortDir === 'desc' ? "Sort Ascending" : "Sort Descending"}
              className="flex items-center justify-center p-2 bg-zinc-900/50 border border-zinc-800 rounded-xl hover:bg-zinc-800 transition-colors text-emerald-400 shrink-0"
              title={sortDir === 'desc' ? "Descending" : "Ascending"}
            >
              {sortDir === 'desc' ? <ArrowDown className="w-4 h-4" /> : <ArrowUp className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Results Info */}
        <div className="text-xs font-mono text-zinc-500 uppercase tracking-widest flex items-center gap-4">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
            Showing {assets.length.toLocaleString('en-US')} of {totalCount?.toLocaleString('en-US') ?? "..."}
          </div>
          {debouncedSearchQuery && (
            <div className="px-2 py-1 bg-zinc-900 rounded-md border border-zinc-800">
              Filtered: &ldquo;{debouncedSearchQuery}&rdquo;
            </div>
          )}
        </div>

        {/* Grid */}
        {error ? (
          <div className="flex flex-col items-center justify-center p-8 text-center space-y-4">
            <div className="text-red-400 font-mono text-sm">{error || "Something went wrong loading this."}</div>
            <button onClick={() => window.location.reload()} className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-md text-sm text-white">Try again</button>
          </div>
        ) : loading && assets.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="bg-zinc-950/80 border border-zinc-800/80 rounded-3xl p-6 h-64 animate-pulse flex flex-col justify-between">
                <div className="flex justify-between items-start">
                  <div className="flex items-center gap-3">
                    <div className="w-10 h-10 rounded-full bg-zinc-900 border border-zinc-800" />
                    <div className="space-y-2">
                      <div className="h-4 w-24 bg-zinc-900 rounded" />
                      <div className="h-3 w-16 bg-zinc-900/60 rounded" />
                    </div>
                  </div>
                  <div className="h-5 w-16 bg-zinc-900 rounded" />
                </div>
                <div className="space-y-2">
                  <div className="h-8 w-32 bg-zinc-900 rounded" />
                  <div className="h-4 w-20 bg-zinc-900/60 rounded" />
                </div>
                <div className="grid grid-cols-2 gap-2 pt-4 border-t border-zinc-900">
                  <div className="h-3 w-16 bg-zinc-900/40 rounded" />
                  <div className="h-3 w-16 bg-zinc-900/40 rounded" />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-4">
            {assets.map((asset, index) => (
              <Link key={asset.symbol} href={`/portfolio/explore/${encodeURIComponent(assetClass)}/${encodeURIComponent(asset.symbol)}`} className="block min-w-0">
                <AssetCard asset={asset} selectedMetrics={selectedMetrics} index={index} liveData={liveDataMap[asset.symbol]} />
              </Link>
            ))}
          </div>
        )}

        {/* Load More */}
        {totalCount !== null && assets.length < totalCount && (
          <div className="flex justify-center pt-8">
            <button
              onClick={() => {
                if (loading) return;
                setLoading(true);
                setOffset(prev => prev + 40);
              }}
              disabled={loading}
              className="group relative px-8 py-3 bg-zinc-900 border border-zinc-800 rounded-full overflow-hidden transition-all hover:border-emerald-500/30 hover:bg-zinc-800 disabled:opacity-50"
            >
              <div className="absolute inset-0 bg-gradient-to-r from-emerald-500/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity" />
              <span className="relative z-10 text-sm font-bold text-white uppercase tracking-widest flex items-center gap-2">
                {loading ? "Loading..." : "Load More"}
                {!loading && <ArrowDown className="w-4 h-4 text-emerald-500 group-hover:translate-y-1 transition-transform" />}
              </span>
            </button>
          </div>
        )}

        {/* Missing Asset Request Form */}
        <div className="mt-20 border-t border-zinc-800 pt-12 max-w-xl">
          <h3 className="text-xl font-bold mb-2">Can&apos;t find an asset?</h3>
          <p className="text-sm text-zinc-500 mb-6">Request it and we&apos;ll review it for addition.</p>
          
          <form onSubmit={handleRequestSubmit} className="space-y-4">
            <div>
              <input 
                id="requestName"
                aria-label="Asset Name or Ticker"
                type="text" 
                placeholder="Asset Name or Ticker" 
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 transition-colors"
                value={requestName}
                maxLength={120}
                onChange={e => setRequestName(e.target.value)}
                required
              />
            </div>
            <div>
              <textarea 
                id="requestNote"
                aria-label="Optional notes"
                placeholder="Optional notes (e.g. why we should add it)" 
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-sm focus:outline-none focus:border-emerald-500 transition-colors resize-none h-24"
                value={requestNote}
                maxLength={500}
                onChange={e => setRequestNote(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <button 
                type="submit" 
                disabled={requestStatus === 'loading' || !requestName.trim()}
                className="px-6 py-2.5 bg-emerald-500 text-black font-bold rounded-xl hover:bg-emerald-400 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm"
              >
                {requestStatus === 'loading' ? 'Submitting...' : 'Submit Request'}
              </button>
              
              {requestStatus === 'success' && (
                <span className="text-emerald-400 text-sm font-medium animate-in fade-in">
                  Request submitted, we&apos;ll review it soon.
                </span>
              )}
              {requestStatus === 'error' && (
                <span className="text-rose-400 text-sm font-medium animate-in fade-in">
                  Error submitting request. Please ensure you are logged in.
                </span>
              )}
            </div>
          </form>
        </div>
      </div>
      
      <style dangerouslySetInnerHTML={{__html: `
        .hide-scrollbar::-webkit-scrollbar { display: none; }
        .hide-scrollbar { -ms-overflow-style: none; scrollbar-width: none; }
      `}} />
    </div>
  );
}

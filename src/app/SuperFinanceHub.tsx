"use client";

import { useState, useEffect } from "react";
import { motion, AnimatePresence, useScroll, useTransform } from "framer-motion";
import { Search, ChevronDown, Filter, Settings2, Check } from "lucide-react";
import { fetchAssetsPaginated, type Asset } from "./actions";
import dynamic from 'next/dynamic';
import { useDismiss } from "@/lib/use-dismiss";
import { getQuoteStatus } from "@/lib/quote-status";
import { AssetCard, AVAILABLE_METRICS } from "@/components/AssetCard";
import { TOP_LEVEL_ASSET_CLASSES, getCurrencySymbol, formatAssetPrice } from "@/lib/asset-utils";

const TickerHeartbeat = dynamic(() => import('@/components/TickerHeartbeat'), { ssr: false });
const StatsSection = dynamic(() => import('@/components/StatsSection'), {
  ssr: false,
  loading: () => (
    <section className="relative z-10 py-32 px-4 md:px-8 max-w-7xl mx-auto">
      <div className="animate-pulse flex flex-col items-center gap-8">
        <div className="h-10 w-2/3 max-w-xl bg-white/5 rounded-lg" />
        <div className="w-32 h-[1px] bg-white/10" />
        <div className="w-full max-w-2xl flex flex-col gap-3 mt-16">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-2 w-full bg-white/5 rounded-full" />
          ))}
        </div>
      </div>
    </section>
  ),
});



const AnimatedText = ({ text, delayOffset = 0 }: { text: string; delayOffset?: number }) => (
  <div className="flex flex-wrap justify-center">
    {text.split('').map((char, i) => (
      <motion.span
        key={i}
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5, delay: delayOffset + i * 0.03 }}
      >
        {char === ' ' ? '\u00A0' : char}
      </motion.span>
    ))}
  </div>
);

import gsap from "gsap";
import ScrollTrigger from "gsap/dist/ScrollTrigger";
import { useGSAP } from "@gsap/react";
import { useCallback, useRef } from "react";

if (typeof window !== "undefined") {
  gsap.registerPlugin(ScrollTrigger, useGSAP);
}

const TickerTape = ({ assets, liveDataMap }: { assets: Asset[]; liveDataMap?: Record<string, any> }) => {
  const tapeAssets = assets.slice(0, 30);
  const tapeRef = useRef<HTMLDivElement>(null);

  // Publish the banner's real rendered height as a CSS variable so other fixed
  // elements (e.g. the Navbar) can offset themselves correctly instead of relying
  // on a hardcoded pixel guess that breaks if this banner wraps or is absent.
  useEffect(() => {
    const el = tapeRef.current;
    if (!el) {
      document.documentElement.style.setProperty('--banner-height', '0px');
      return;
    }
    const updateHeight = () => {
      document.documentElement.style.setProperty('--banner-height', `${el.offsetHeight}px`);
    };
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.setProperty('--banner-height', '0px');
    };
  }, [tapeAssets.length]);

  if (tapeAssets.length === 0) return null;
  return (
    <div ref={tapeRef} className="w-full overflow-hidden bg-black/40 border-b border-white/5 py-2 relative z-50 backdrop-blur-md">
      <div className="animate-ticker whitespace-nowrap flex items-center font-mono text-xs tracking-wider text-zinc-400">
        {tapeAssets.concat(tapeAssets).map((asset, i) => {
          const live = liveDataMap?.[asset.symbol];
          const price = live?.price ?? asset.price ?? 0;
          const isUp = live?.isUp ?? asset.isUp;
          const change = live?.change ?? asset.change ?? '';
          // Currency pairs and indices are rates/points, not prices: no symbol.
          const sym = getCurrencySymbol(asset.currency || asset.symbol, asset.assetClass);
          const formattedPrice = formatAssetPrice(price, sym, asset.symbol, asset.assetClass);
          return (
            <div key={i} className="inline-flex items-center gap-2 mx-6">
              <span className="text-white font-bold">{asset.symbol}</span>
              <span>{formattedPrice}</span>
              <span className={isUp ? "text-emerald-500" : "text-rose-500"}>
                {isUp ? '▲' : '▼'}{String(change).replace('-', '')}
              </span>
              <span className="text-zinc-700 mx-2">·</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

function LiveClock() {
  const [time, setTime] = useState("--:--:--");
  const [isLive, setIsLive] = useState(false);
  useEffect(() => {
    const update = () => {
      setTime(new Date().toLocaleTimeString('en-US', { hour12: false, timeZone: 'UTC' }));
      setIsLive(true);
    };
    update();
    const int = setInterval(update, 1000);
    return () => clearInterval(int);
  }, []);
  // Fade in once the real time replaces the "--:--:--" placeholder so hydration
  // doesn't read as an abrupt flash.
  return (
    <div className={`transition-opacity duration-500 ${isLive ? "opacity-100" : "opacity-60"}`}>
      {time} UTC
    </div>
  );
}

import { useRouter } from "next/navigation";

function AssetCardWrapper({ asset, index, selectedMetrics, liveData }: any) {
  const router = useRouter();

  // Asset pages are public; signing in is only needed to pick the asset.
  const handleClick = () => {
    router.push(`/portfolio/explore/${encodeURIComponent(asset.assetClass)}/${encodeURIComponent(asset.symbol)}`);
  };

  return (
    <div
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          handleClick();
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`View details for ${asset.symbol}`}
      className="cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black rounded-3xl"
    >
      <AssetCard asset={asset} index={index} selectedMetrics={selectedMetrics} liveData={liveData} />
    </div>
  );
}

export default function SuperFinanceHub({
  initialAssetClassCounts,
  initialTickerTapeAssets,
  initialAssets = [],
  initialTotalCount = 0,
}: {
  initialAssetClassCounts: Record<string, number>;
  initialTickerTapeAssets: Asset[];
  initialAssets?: Asset[];
  initialTotalCount?: number;
}) {
  const [isRefreshing, setIsRefreshing] = useState(initialAssets.length === 0);
  const [error, setError] = useState<string | null>(null);

  const [assets, setAssets] = useState<Asset[]>(initialAssets);
  const [tickerTapeAssets] = useState<Asset[]>(initialTickerTapeAssets);
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState("");
  const [activeClass, setActiveClass] = useState("All");
  const [activeSubClass, setActiveSubClass] = useState<'All' | 'US' | 'Indian' | 'International' | 'ETF' | 'Mutual Fund'>("All");
  const [activeSector, setActiveSector] = useState("All Sectors");
  const [sortBy, setSortBy] = useState("Market Cap");
  const [isSortOpen, setIsSortOpen] = useState(false);
  const [isMetricsOpen, setIsMetricsOpen] = useState(false);
  const [selectedMetrics, setSelectedMetrics] = useState<string[]>([
    "marketCap", "peRatio", "dividendYield", "high52Week", "ma50Day", "beta"
  ]);
  const menusRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const closeMenus = useCallback(() => { setIsSortOpen(false); setIsMetricsOpen(false); }, []);
  useDismiss(menusRef, isSortOpen || isMetricsOpen, closeMenus);
  const [offset, setOffset] = useState(0);
  const [totalCount, setTotalCount] = useState(initialTotalCount || initialAssetClassCounts['All'] || 0);
  // One asset count for the whole hero (headline copy and stat), from the database.
  const heroAssetCount = initialAssetClassCounts['All'] || initialTotalCount || 0;
  const [assetClassCounts] = useState<Record<string, number>>(initialAssetClassCounts);
  const [liveDataMap, setLiveDataMap] = useState<Record<string, any>>({});
  const isInitialMountRef = useRef(true);
  const requestSeqRef = useRef(0);

  const { scrollY } = useScroll();
  const heroOpacity = useTransform(scrollY, [0, 400], [1, 0]);
  const heroScale = useTransform(scrollY, [0, 400], [1, 0.95]);

  const fetchData = async (currentOffset: number, append: boolean) => {
    const reqId = ++requestSeqRef.current;
    setIsRefreshing(true);
    setError(null);
    try {
      const res = await fetchAssetsPaginated({
        limit: 40,
        offset: currentOffset,
        searchQuery: debouncedSearchQuery,
        activeClass,
        activeSubClass: activeClass === "Stocks" || activeClass === "Funds" ? activeSubClass : "All",
        activeSector,
        sortBy
      });
      if (reqId !== requestSeqRef.current) return;
      if (res.error) throw new Error(res.error);
      if (append) {
        setAssets(prev => {
          const seen = new Set(prev.map(a => a.symbol));
          return [...prev, ...res.assets.filter(a => !seen.has(a.symbol))];
        });
      } else {
        setAssets(res.assets);
      }
      setTotalCount(res.totalCount);
    } catch (e: any) {
      if (reqId !== requestSeqRef.current) return;
      console.error("Failed to load assets", e);
      setError(e.message || 'Something went wrong');
    } finally {
      if (reqId === requestSeqRef.current) setIsRefreshing(false);
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery);
    }, 400);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  // Live prices for the ticker tape and every loaded card: fetched when the
  // set changes, then every 60 seconds while the tab is visible.
  const liveTickerKey = Array.from(new Set([
    ...(tickerTapeAssets || []).slice(0, 30).map(a => a.symbol),
    ...(assets || []).map(a => a.symbol),
  ].filter(Boolean))).join(',');
  useEffect(() => {
    const tickers = liveTickerKey ? liveTickerKey.split(',') : [];
    if (tickers.length === 0) return;
    let cancelled = false;
    const load = async () => {
      if (document.visibilityState === 'hidden') return;
      for (let i = 0; i < tickers.length; i += 200) {
        try {
          const res = await fetch('/api/live-prices', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tickers: tickers.slice(i, i + 200) }),
          });
          const json = res.ok ? await res.json() : null;
          if (!cancelled && json?.data) setLiveDataMap(prev => ({ ...prev, ...json.data }));
        } catch (err) {
          console.error("Failed to fetch live prices:", err);
        }
      }
    };
    load();
    const timer = setInterval(load, 60_000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [liveTickerKey]);

  useEffect(() => {
    if (
      isInitialMountRef.current &&
      initialAssets.length > 0 &&
      activeClass === "All" &&
      activeSubClass === "All" &&
      activeSector === "All Sectors" &&
      sortBy === "Market Cap" &&
      debouncedSearchQuery === ""
    ) {
      isInitialMountRef.current = false;
      return;
    }
    isInitialMountRef.current = false;
    setOffset(0);
    // Searching or sorting from far down the list: bring the first results into view.
    if (listRef.current && listRef.current.getBoundingClientRect().top < 0) {
      listRef.current.scrollIntoView({ block: 'start' });
    }
    // fetchAssetsPaginated is a Server Action rather than a raw fetch(), so its
    // network call itself can't be cancelled — but we still guard against
    // out-of-order responses: the controller is aborted on cleanup whenever the
    // deps change again, and any response for an aborted request is discarded
    // instead of overwriting newer results.
    const reqId = ++requestSeqRef.current;
    const controller = new AbortController();
    const run = async () => {
      setIsRefreshing(true);
      setError(null);
      try {
        const res = await fetchAssetsPaginated({
          limit: 40,
          offset: 0,
          searchQuery: debouncedSearchQuery,
          activeClass,
          activeSubClass: activeClass === "Stocks" || activeClass === "Funds" ? activeSubClass : "All",
          activeSector,
          sortBy
        });
        if (controller.signal.aborted || reqId !== requestSeqRef.current) return;
        if (res.error) throw new Error(res.error);
        setAssets(res.assets);
        setTotalCount(res.totalCount);
      } catch (e: any) {
        if (controller.signal.aborted || reqId !== requestSeqRef.current) return;
        console.error("Failed to load assets", e);
        setError(e.message || 'Something went wrong');
      } finally {
        if (!controller.signal.aborted && reqId === requestSeqRef.current) setIsRefreshing(false);
      }
    };
    run();
    return () => controller.abort();
  }, [debouncedSearchQuery, activeClass, activeSubClass, activeSector, sortBy, initialAssets.length]);

  const handleLoadMore = () => {
    const nextOffset = offset + 40;
    setOffset(nextOffset);
    fetchData(nextOffset, true);
  };

  const toggleMetric = (id: string) => {
    setSelectedMetrics(prev =>
      prev.includes(id) ? prev.filter(m => m !== id) : [...prev, id]
    );
  };

  const availableSectors = ["All Sectors", "Technology", "Healthcare", "Financial Services", "Energy", "Industrials", "Consumer Cyclical", "Consumer Defensive", "Basic Materials", "Real Estate", "Utilities", "Communication Services"];

  const visibleAssets = assets;

  useEffect(() => {
    // Debounced: only fire once layout has settled after the asset list changes,
    // instead of dispatching a global resize (which forces every listener on the
    // page, including GSAP ScrollTriggers, to recompute) on every intermediate update.
    const timer = setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
    }, 200);
    return () => clearTimeout(timer);
  }, [assets.length]);

  const assetClasses = ["All", "Stocks", "Funds", "Crypto", "REIT", "Commodity", "Bond", "Forex", "Index"];

  const fundSubClasses: Array<{ id: 'All' | 'ETF' | 'Mutual Fund'; label: string; badge: string; countKey: string }> = [
    { id: 'All', label: 'All Funds', badge: '⊕', countKey: 'Funds' },
    { id: 'ETF', label: 'ETFs', badge: '', countKey: 'Funds:ETF' },
    { id: 'Mutual Fund', label: 'Mutual Funds', badge: '', countKey: 'Funds:Mutual Fund' },
  ];

  const stockSubClasses: Array<{ id: 'All' | 'US' | 'Indian' | 'International'; label: string; badge: string; countKey: string }> = [
    { id: 'All', label: 'All Stocks', badge: '⊕', countKey: 'Stocks' },
    { id: 'US', label: 'US', badge: '', countKey: 'Stocks:US' },
    { id: 'Indian', label: 'Indian', badge: '', countKey: 'Stocks:Indian' },
    { id: 'International', label: 'International', badge: '', countKey: 'Stocks:International' },
  ];

  const categoryDescriptions: Record<string, string> = {
    'All': 'Complete global market universe across equities, funds, digital assets, and currencies.',
    'Stocks': 'Global listed equities across US (NASDAQ/NYSE), Indian (NSE/BSE), and International exchanges.',
    'Crypto': 'Major cryptocurrencies, decentralized tokens, and stablecoins by market valuation.',
    'Funds': 'Exchange-traded funds and mutual funds (including money-market funds) across the US, India and global markets.',
    'REIT': 'Real Estate Investment Trusts owning and operating income-producing properties.',
    'Commodity': 'Metals, energy contracts, and agricultural commodity benchmarks.',
    'Bond': 'Sovereign debt, treasury yields, and fixed-income security benchmarks.',
    'Forex': 'Global foreign exchange currency pairs with live exchange rates.',
    'Index': 'Global market benchmark indices tracking major equity performance.',
  };

  const sortOptions = ["Market Cap", "Price", "Revenue Growth", "P/E", "Div Yield", "Near 52W High", "Beta"];

  return (
    <main className="relative min-h-screen bg-black text-white font-sans selection:bg-emerald-500/30">

      {/* Global Backgrounds */}
      <div className="fixed inset-0 pointer-events-none z-0 bg-gradient-to-b from-[#000000] to-[#050508]" />

      {/* Ticker Tape */}
      <div className="fixed top-0 left-0 w-full z-50">
        <TickerTape assets={tickerTapeAssets} liveDataMap={liveDataMap} />
      </div>

      {/* Hero */}
      <motion.div
        style={{ opacity: heroOpacity, scale: heroScale }}
        className="relative w-full min-h-screen flex flex-col items-center justify-center pt-32 pb-10 z-10"
      >
        <TickerHeartbeat assets={tickerTapeAssets} />
        <div className="relative z-10 flex flex-col items-center pointer-events-none">
          <h1 className="text-5xl md:text-8xl lg:text-9xl font-black tracking-tighter leading-none bg-gradient-to-b from-white to-zinc-500 bg-clip-text text-transparent text-center mb-6">
            <AnimatedText text="THE MARKET." />
            <AnimatedText text="UNFILTERED." delayOffset={0.3} />
          </h1>
          <motion.p
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ delay: 1, duration: 1 }}
            className="text-zinc-400 font-mono text-sm tracking-widest uppercase mb-12 md:mb-20 text-center px-4"
          >
            Search global markets, compare financial metrics, and analyze {heroAssetCount.toLocaleString('en-US')} assets in one place.
          </motion.p>
          <div className="flex flex-col md:flex-row gap-8 md:gap-24 opacity-80">
            <div className="flex flex-col items-center">
              <div suppressHydrationWarning className="text-4xl md:text-5xl font-mono text-emerald-400 font-bold tracking-tighter">
                {heroAssetCount.toLocaleString('en-US')}
              </div>
              <div className="text-zinc-500 font-mono text-xs uppercase tracking-widest mt-2">Assets</div>
            </div>
            <div className="flex flex-col items-center">
              <div className="text-4xl md:text-5xl font-mono text-emerald-400 font-bold tracking-tighter">
                {TOP_LEVEL_ASSET_CLASSES.filter(k => (assetClassCounts[k] ?? 0) > 0).length || TOP_LEVEL_ASSET_CLASSES.length}
              </div>
              <div className="text-zinc-500 font-mono text-xs uppercase tracking-widest mt-2">Asset Classes</div>
            </div>
            <div className="flex flex-col items-center">
              <div className="text-4xl md:text-5xl font-mono text-emerald-400 font-bold tracking-tighter">
                {AVAILABLE_METRICS.length}+
              </div>
              <div className="text-zinc-500 font-mono text-xs uppercase tracking-widest mt-2">Data Points</div>
            </div>
          </div>
        </div>
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 2, duration: 1 }}
          className="relative mt-12 md:mt-16 flex flex-col items-center gap-4 text-zinc-500 pointer-events-none"
        >
          <span className="font-mono text-[10px] tracking-widest uppercase">Scroll to explore</span>
          <div className="w-[1px] h-12 bg-white/10 relative overflow-hidden">
            <motion.div
              initial={{ y: "-100%" }}
              animate={{ y: "100%" }}
              transition={{ repeat: Infinity, duration: 1.5, ease: "linear" }}
              className="absolute inset-0 bg-emerald-500"
            />
          </div>
        </motion.div>
      </motion.div>

      {/* Stats Section */}
      <StatsSection assetClassCounts={assetClassCounts} />

      {/* Dashboard */}
      <div ref={listRef} className="relative z-20 max-w-[1600px] mx-auto px-4 md:px-8 py-24 min-h-screen bg-black/50 backdrop-blur-3xl border-t border-white/5">

        {/* Control Bar */}
        <div className="relative md:sticky md:top-[calc(var(--banner-height,0px)+4.5rem)] z-30 mb-4 flex flex-col gap-4 p-4 bg-[#0a0a0c] border border-white/10 rounded-3xl shadow-[0_20px_60px_rgba(0,0,0,0.5)]">
          {/* Top Row: Search input + Metrics & Sort Controls */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            {/* Search */}
            <div className="relative flex-1 max-w-2xl">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-zinc-400 pointer-events-none z-10" />
              <input
                type="search"
                aria-label="Search assets and tickers"
                placeholder="Search assets or tickers"
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                style={{ caretColor: '#10b981' }}
                className={`w-full bg-zinc-900 border border-zinc-700 rounded-xl py-3 pl-10 ${searchQuery ? 'pr-36' : 'pr-3'} text-white text-sm font-medium [&::-webkit-search-cancel-button]:hidden placeholder-zinc-500 focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 cursor-text`}
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery("")}
                  aria-label="Clear search"
                  className="absolute right-1 p-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white transition-colors z-10"
                >
                  ✕
                </button>
              )}
              {searchQuery && (
                <p role="status" className="absolute right-11 top-1/2 -translate-y-1/2 text-xs text-zinc-500 font-mono pointer-events-none">
                  {isRefreshing || searchQuery !== debouncedSearchQuery ? "Searching..." : error ? "" : `${totalCount.toLocaleString('en-US')} results`}
                </p>
              )}
            </div>

            {/* Metrics + Sort */}
            <div ref={menusRef} className="flex items-center gap-2 sm:shrink-0">
              {/* Metrics Dropdown */}
              <div className="relative min-w-0 flex-auto sm:flex-none sm:min-w-[130px]">
                <button
                  onClick={() => { setIsMetricsOpen(!isMetricsOpen); setIsSortOpen(false); }}
                  aria-expanded={isMetricsOpen}
                  aria-label="Toggle metrics menu"
                  className="w-full flex items-center justify-between gap-2 px-3 sm:px-4 py-3 bg-white/5 border border-white/5 hover:border-white/20 rounded-2xl transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Settings2 className="hidden min-[360px]:block shrink-0 w-4 h-4 text-zinc-400" />
                    <span className="text-sm font-medium text-zinc-300">Metrics</span>
                  </div>
                  <ChevronDown className={`shrink-0 w-4 h-4 text-zinc-400 transition-transform ${isMetricsOpen ? "rotate-180" : ""}`} />
                </button>
                <AnimatePresence>
                  {isMetricsOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 10 }}
                      className="absolute top-full mt-2 left-0 sm:left-auto sm:right-0 w-[min(20rem,calc(100vw-4rem))] max-h-[min(24rem,60vh)] overflow-y-auto overscroll-contain bg-[#111] border border-white/10 rounded-2xl shadow-2xl z-50 p-2 grid grid-cols-2 gap-1"
                    >
                      {AVAILABLE_METRICS.map(metric => {
                        const isSelected = selectedMetrics.includes(metric.id);
                        return (
                          <button
                            key={metric.id}
                            onClick={() => toggleMetric(metric.id)}
                            aria-pressed={isSelected}
                            className={`flex items-center gap-1.5 px-2 py-2 rounded-xl text-[11px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 ${isSelected ? "bg-emerald-500/10 text-emerald-400" : "hover:bg-white/5 text-zinc-400"}`}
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
              <div className="relative min-w-0 flex-auto sm:flex-none sm:min-w-[130px]">
                <button
                  onClick={() => { setIsSortOpen(!isSortOpen); setIsMetricsOpen(false); }}
                  aria-expanded={isSortOpen}
                  aria-label={`Toggle sort menu, currently sorted by ${sortBy}`}
                  className="w-full flex items-center justify-between gap-2 px-3 sm:px-4 py-3 bg-white/5 border border-white/5 hover:border-white/20 rounded-2xl transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/70 focus-visible:ring-offset-2 focus-visible:ring-offset-black"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <Filter className="hidden min-[360px]:block shrink-0 w-4 h-4 text-zinc-400" />
                    <span className="text-sm font-medium text-zinc-300 truncate">{sortBy}</span>
                  </div>
                  <ChevronDown className={`shrink-0 w-4 h-4 text-zinc-400 transition-transform ${isSortOpen ? "rotate-180" : ""}`} />
                </button>
                <AnimatePresence>
                  {isSortOpen && (
                    <motion.div
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      exit={{ opacity: 0, y: 10 }}
                      className="absolute top-full mt-2 right-0 w-48 bg-[#111] border border-white/10 rounded-2xl shadow-2xl z-50 overflow-hidden"
                    >
                      {sortOptions.map(opt => (
                        <button
                          key={opt}
                          onClick={() => { setSortBy(opt); setIsSortOpen(false); }}
                          className={`w-full text-left px-4 py-3 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-emerald-500/70 ${sortBy === opt ? "bg-white/10 text-white" : "text-zinc-400 hover:bg-white/5 hover:text-white"}`}
                        >
                          {opt}
                        </button>
                      ))}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </div>
          </div>

          {/* Middle Row: Full-Width Dedicated Asset Class Tabs */}
          <div className="w-full flex flex-wrap items-center gap-1.5 py-1">
            {assetClasses.map(cls => {
              const unfilteredTab = !debouncedSearchQuery && ((cls !== "Stocks" && cls !== "Funds") || (activeSubClass === "All" && activeSector === "All Sectors"));
              const tabCount = activeClass === cls
                ? debouncedSearchQuery && !isRefreshing ? totalCount : (isRefreshing && unfilteredTab
                    ? assetClassCounts[cls]
                    : (totalCount > 0 ? totalCount : assetClassCounts[cls]))
                : assetClassCounts[cls];
              return (
              <button
                key={cls}
                onClick={() => { setActiveClass(cls); setActiveSubClass("All"); setActiveSector("All Sectors"); }}
                className={`relative px-4 py-2 rounded-full whitespace-nowrap text-sm font-medium transition-all shrink-0 select-none ${activeClass === cls ? "text-black" : "text-zinc-400 hover:text-white"}`}
              >
                {activeClass === cls && (
                  <motion.div
                    layoutId="activeTab"
                    className="absolute inset-0 bg-white rounded-full shadow-[0_0_30px_rgba(255,255,255,0.25)]"
                    transition={{ type: "spring", stiffness: 300, damping: 25 }}
                  />
                )}
                <span className="relative z-10 flex items-center gap-1.5">
                  <span>{cls}</span>
                  <span className={`text-[11px] font-mono ${activeClass === cls ? "text-zinc-700 font-semibold" : "text-zinc-500"}`}>
                    {typeof tabCount === 'number' && (tabCount > 0 || debouncedSearchQuery) ? `(${tabCount.toLocaleString('en-US')})` : ''}
                  </span>
                </span>
              </button>
              );
            })}
          </div>
        </div>

        {/* Not pinned: with these rows the bar would cover half a laptop screen. */}
        <div className="mb-12 px-4 flex flex-col gap-4">
          {/* Sector Row — only when Stock tab active */}
          {(activeClass === "Stocks" || activeClass === "Funds") && (
            <div className="w-full flex flex-col gap-2 pt-1 pb-1">
              <div className="w-full flex flex-wrap gap-2">
                {(activeClass === "Funds" ? fundSubClasses : stockSubClasses).map(sub => {
                  const subCount = assetClassCounts[sub.countKey];
                  const isActiveSub = activeSubClass === sub.id;
                  return (
                    <button
                      key={sub.id}
                      onClick={() => setActiveSubClass(sub.id)}
                      className={`px-3.5 py-1.5 rounded-full whitespace-nowrap text-xs font-mono transition-all shrink-0 flex items-center gap-1.5 border ${
                        isActiveSub
                          ? "bg-emerald-500/20 text-emerald-300 border-emerald-500/40 font-semibold"
                          : "bg-zinc-900/60 text-zinc-400 border-zinc-800 hover:text-zinc-200 hover:border-zinc-700"
                      }`}
                    >
                      <span>{sub.badge}</span>
                      <span>{sub.label}</span>
                      {typeof subCount === "number" && (
                        <span className={`text-[10px] ${isActiveSub ? "text-emerald-400/80" : "text-zinc-500"}`}>
                          {subCount.toLocaleString("en-US")}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="w-full flex flex-wrap gap-2">
                {(activeClass === "Stocks" ? availableSectors : []).map(sector => (
                <button
                  key={sector}
                  onClick={() => setActiveSector(sector)}
                  className={`px-3 py-1.5 rounded-full text-xs whitespace-nowrap transition-colors shrink-0 ${
                    activeSector === sector
                      ? "bg-white text-black font-medium"
                      : "bg-white/5 text-zinc-400 hover:bg-white/10"
                  }`}
                >
                  {sector}
                </button>
              ))}
              </div>
            </div>
          )}

          {/* Bottom Row: Category Intel Sub-Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs font-mono">
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-400 text-[11px] font-semibold shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                {activeClass}{(activeClass === "Stocks" || activeClass === "Funds") && activeSubClass !== "All" ? ` · ${activeSubClass}` : ''}
              </span>
              <span className="text-zinc-400 text-[11px] truncate">
                {categoryDescriptions[activeClass] || 'Market asset universe.'}
              </span>
            </div>
            <div className="flex items-center gap-2 text-zinc-500 text-[11px] shrink-0 self-end sm:self-auto">
              <span>
                {(activeClass === "Stocks" || activeClass === "Funds") && activeSubClass !== "All" ? `${activeSubClass} · ` : ''}
                {activeClass === "Stocks" && activeSector !== "All Sectors" ? `${activeSector} · ` : ''}
                {(() => {
                  const subCountKey = (activeClass === "Stocks" || activeClass === "Funds") && activeSubClass !== "All" ? `${activeClass}:${activeSubClass}` : activeClass;
                  const canShowKnown = isRefreshing && !debouncedSearchQuery && (activeClass !== "Stocks" || activeSector === "All Sectors") && assetClassCounts[subCountKey];
                  const shown = canShowKnown ? assetClassCounts[subCountKey] : totalCount;
                  return `${shown.toLocaleString('en-US')} assets tracked`;
                })()}
              </span>
            </div>
          </div>
        </div>

        {isRefreshing && (
          <div className="w-full h-1 bg-zinc-900 rounded-full overflow-hidden mb-4">
            <div className="h-full bg-emerald-500 rounded-full animate-[pulse_1s_ease-in-out_infinite] w-full" />
          </div>
        )}
        {/* Results count */}
        <div className="mb-6 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span suppressHydrationWarning className="font-mono text-xs text-zinc-500 uppercase tracking-widest">
                {totalCount.toLocaleString('en-US')} assets
              </span>
              <span suppressHydrationWarning className="font-mono text-xs text-zinc-500 ml-2">
                {isRefreshing
                  ? '· Refreshing...'
                  : (() => {
                      const statuses = assets.map((a) => getQuoteStatus(liveDataMap[a.symbol])).filter((s) => s !== null);
                      if (statuses.length === 0) return '· Syncing Quotes...';
                      const live = statuses.filter((s) => s.kind === 'live').length;
                      return live > 0 ? `· ${live} of ${statuses.length} prices live now` : '· Latest available prices';
                    })()}
              </span>
          {searchQuery && (
            <span className="font-mono text-xs text-emerald-500">
              matching &quot;{searchQuery}&quot;
            </span>
          )}
        </div>

        {/* Asset Grid */}
        <div className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 relative z-10 transition-opacity duration-200 ${isRefreshing ? 'opacity-60 pointer-events-none' : 'opacity-100'}`}>
          {error ? (
            <div className="col-span-full flex flex-col items-center justify-center p-8 text-center space-y-4">
              <div className="text-red-400 font-mono text-sm">{error || "Something went wrong loading market data."}</div>
              <button onClick={() => { setOffset(0); fetchData(0, false); }} className="px-4 py-2 bg-white/10 hover:bg-white/20 rounded-md text-sm text-white transition-colors">Try again</button>
            </div>
          ) : assets.length === 0 && isRefreshing ? (
            <div className="col-span-full py-20 flex flex-col items-center justify-center text-center">
              <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin mb-4" />
              <p className="font-mono text-zinc-500 uppercase tracking-widest text-sm">Loading Market Data...</p>
            </div>
          ) : (
            <>
              {visibleAssets.map((asset, index) => (
                <AssetCardWrapper key={asset.id} asset={asset} index={index} selectedMetrics={selectedMetrics} liveData={liveDataMap[asset.symbol]} />
              ))}
              {assets.length < totalCount && (
                <div className="col-span-full flex justify-center pt-8">
                  <button
                    onClick={handleLoadMore}
                    className="px-8 py-3 bg-white/5 border border-white/10 rounded-2xl font-mono text-sm text-zinc-400 hover:border-emerald-500/50 hover:text-emerald-400 transition-all"
                  >
                    Load more — showing {assets.length.toLocaleString('en-US')} of {totalCount.toLocaleString('en-US')}
                  </button>
                </div>
              )}
            </>
          )}
          {!error && assets.length === 0 && !isRefreshing && (
            <div className="col-span-full py-32 flex flex-col items-center justify-center text-center opacity-50">
              <Search className="w-16 h-16 text-zinc-600 mb-6" />
              <p className="text-2xl font-light text-white tracking-tight">No assets found</p>
              <p className="text-zinc-500 mt-2 font-mono text-sm">Try adjusting your filters.</p>
            </div>
          )}
        </div>
      </div>

      {/* Footer with Trust & Disclosures */}
      <footer className="relative z-20 bg-[#020202] border-t border-white/10 pt-8 pb-8 px-8">
        <div className="w-full h-[1px] bg-gradient-to-r from-transparent via-emerald-500/50 to-transparent mb-8" />
        <div className="max-w-7xl mx-auto space-y-6">
          <div className="flex flex-col md:flex-row justify-between items-center gap-4 text-xs font-mono text-zinc-600 uppercase tracking-widest">
            <div className="font-bold text-white/50">Fin · Super Finance Hub</div>
            <div>Market data: Yahoo Finance</div>
            <LiveClock />
          </div>
          <div className="border-t border-white/5 pt-4 space-y-2 text-[10px] font-mono text-zinc-700 leading-relaxed max-w-4xl mx-auto text-center">
            <p>Prices on this page update every minute from Yahoo Finance and can be delayed by the exchange (often 15 minutes). Market cap, 52-week range and moving averages in the database are refreshed daily; fundamentals such as P/E and dividends come from the last stored snapshot and can be older.</p>
            <p>FIN is a market discovery and analysis tool. Nothing on this site constitutes financial advice, investment recommendations, or an offer to buy or sell securities. Always do your own research.</p>
            <p className="text-zinc-700">Operated by Stick and Dot Media and Technology Private Limited &middot; Founder / Director: Yusuf Usmani &middot; &copy; 2026</p>
          </div>
        </div>
      </footer>

      <style dangerouslySetInnerHTML={{__html: `
        .hide-scrollbar::-webkit-scrollbar, .scrollbar-none::-webkit-scrollbar { display: none; }
        .hide-scrollbar, .scrollbar-none { -ms-overflow-style: none; scrollbar-width: none; }
        @keyframes ticker { 0% { transform: translateX(0); } 100% { transform: translateX(-50%); } }
        .animate-ticker { animation: ticker 40s linear infinite; }
      `}} />
    </main>
  );
}

"use client";

import { useEffect, useState, use } from "react";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { AssetRiskPanel } from "@/components/AssetRiskPanel";
import { AssetBacktestPanel } from "@/components/AssetBacktestPanel";
import { PickModal } from "@/components/PickModal";
import { createClient } from "@/utils/supabase/client";
import RelatedMarketsPanel from "@/components/RelatedMarketsPanel";
import { getQuoteStatus } from "@/lib/quote-status";
import {
  assetDisplayName,
  classifyStockSubClass,
  expandAssetClassFilter,
  formatAssetClassBadge,
  inferCurrency,
  normalizeAssetClass,
  normalizeDividendYieldPct,
  pickCanonicalAssetRow,
  getCurrencySymbol,
  formatSmartNumber,
} from "@/lib/asset-utils";
import { useAuth } from "@/context/AuthContext";

export default function AssetDetailPage({ params }: { params: Promise<{ class: string, ticker: string }> }) {
  const { class: encodedClass, ticker: encodedTicker } = use(params);
  let assetClass = encodedClass;
  let ticker = encodedTicker;
  try {
    assetClass = decodeURIComponent(encodedClass);
    ticker = decodeURIComponent(encodedTicker);
  } catch {}

  const [asset, setAsset] = useState<any>(null);
  const [riskResult, setRiskResult] = useState<any>(null);
  const [backtestResult, setBacktestResult] = useState<any>(null);
  
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [isPickModalOpen, setIsPickModalOpen] = useState(false);
  // The company's (or fund's) listings on other exchanges, primary first.
  const [listings, setListings] = useState<{ primary: string; items: { ticker: string; exchange: string | null; currency: string | null; asset_class: string }[] } | null>(null);
  // Asset pages are public; picking needs an account.
  const { user, openAuthModal } = useAuth();

  const supabase = createClient();

  useEffect(() => {
    let active = true;

    const loadData = async () => {
      setLoading(true);
      setError("");
      setAsset(null);
      setListings(null);
      setRiskResult(null);
      setBacktestResult(null);

      try {
        // 1. Fetch raw asset matching ticker and assetClass variants (US Stock/Stock/Equity),
        // falling back to ticker-only lookup if a cross-category link arrives.
        const SELECT_COLS = 'id, ticker, short_name, long_name, asset_class, sector, industry, country, price, currency, market_cap:market_cap_usd, pe_ratio, forward_pe, dividend_yield, dividend_rate, beta, high_52_week, low_52_week, ma_50_day, ma_200_day, fetched_at, revenue_growth, profit_margins, return_on_equity, listing_type, canonical_ticker, exchange';
        // Old links (e.g. /explore/ETF/...) still resolve: search the whole top-level family.
        const classVariants = expandAssetClassFilter(normalizeAssetClass(assetClass));
        let { data: rows, error: assetErr } = await supabase
          .from('asset_snapshots')
          .select(SELECT_COLS)
          .eq('ticker', ticker)
          .in('asset_class', classVariants)
          .limit(10);

        if (!assetErr && (!rows || rows.length === 0)) {
          const fallbackRes = await supabase
            .from('asset_snapshots')
            .select(SELECT_COLS)
            .eq('ticker', ticker)
            .limit(10);
          rows = fallbackRes.data;
          assetErr = fallbackRes.error;
        }

        if (assetErr) {
          console.error('Asset detail query failed:', assetErr);
        }

        const picked = pickCanonicalAssetRow(rows, assetClass);
        if (assetErr || !picked) throw new Error("Asset not found");

        const normClass = normalizeAssetClass(picked.asset_class);
        const subClass = normClass === 'Stocks'
          ? classifyStockSubClass(picked.asset_class, picked.ticker)
          : normClass === 'Funds'
            ? (picked.asset_class === 'Mutual Fund' ? 'Mutual Fund' : 'ETF')
            : undefined;
        const assetData = {
          ...picked,
          raw_asset_class: picked.asset_class,
          sub_class: subClass,
          asset_class: normClass,
          currency: picked.currency || inferCurrency(picked.ticker, picked.asset_class),
          dividend_yield: normalizeDividendYieldPct(picked.dividend_yield, picked.dividend_rate, picked.price),
        };

        if (active) {
          setAsset(assetData);
          setLoading(false);
        }

        // Other exchanges' listings of the same company or fund
        const primaryTicker: string = picked.listing_type === 'secondary' && picked.canonical_ticker ? picked.canonical_ticker : picked.ticker;
        const [{ data: others }, { data: primaryRows }] = await Promise.all([
          supabase.from('asset_snapshots').select('ticker, exchange, currency, asset_class')
            .eq('canonical_ticker', primaryTicker).eq('is_hidden', false)
            .order('market_cap_usd', { ascending: false, nullsFirst: false }).limit(60),
          primaryTicker !== picked.ticker
            ? supabase.from('asset_snapshots').select('ticker, exchange, currency, asset_class').eq('ticker', primaryTicker).eq('is_hidden', false).limit(1)
            : Promise.resolve({ data: [] as any[] }),
        ]);
        const items = [...(primaryRows || []), ...(others || [])].filter((r: any) => r.ticker !== picked.ticker);
        if (active) setListings(items.length ? { primary: primaryTicker, items } : null);

        // 2. Run Live Price, Risk Score, and Backtest in PARALLEL
        const [liveResult, riskResultSettled, btResultSettled] = await Promise.allSettled([
          fetch('/api/live-prices', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ tickers: [ticker] }),
          }).then(res => res.json()).catch(() => null),

          fetch("/api/risk-score", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ticker }),
          }).then(res => res.json()).catch(() => ({ hasError: true })),

          fetch("/api/backtest", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ tickers: [ticker] }),
          }).then(res => res.json()).catch(() => ({ hasError: true }))
        ]);

        if (active) {
          // Update asset with live quote if resolved
          if (liveResult.status === 'fulfilled' && liveResult.value?.data?.[ticker]) {
            const q = liveResult.value.data[ticker];
            setAsset((prev: any) => {
              if (!prev) return prev;
              const nextPrice = q.price ?? prev.price;
              const hiCandidates = [prev.high_52_week, q.high52Week, nextPrice].filter((v): v is number => typeof v === 'number' && v > 0);
              const loCandidates = [prev.low_52_week, q.low52Week, nextPrice].filter((v): v is number => typeof v === 'number' && v > 0);
              return {
                ...prev,
                price: nextPrice,
                // Live USD cap first (live FX); stored USD cap otherwise.
                market_cap: q.marketCap && q.marketCap > 0 ? q.marketCap : prev.market_cap,
                currency: q.currency || prev.currency,
                high_52_week: hiCandidates.length > 0 ? Math.max(...hiCandidates) : prev.high_52_week,
                low_52_week: loCandidates.length > 0 ? Math.min(...loCandidates) : prev.low_52_week,
                change: q.change ?? prev.change,
                isUp: q.isUp ?? prev.isUp,
                isLive: true,
                quoteTime: q.quoteTime,
                marketState: q.marketState,
                quoteType: q.quoteType,
                exchangeTimezone: q.exchangeTimezone
              };
            });
          }

          // Update risk score & merge any live-enriched fundamentals missing from snapshot
          if (riskResultSettled.status === 'fulfilled' && !riskResultSettled.value.error && !riskResultSettled.value.hasError) {
            setRiskResult(riskResultSettled.value);
            const ra = riskResultSettled.value.asset;
            if (ra) {
              setAsset((prev: any) => {
                if (!prev) return prev;
                const mergedPrice = prev.isLive ? prev.price : (ra.price ?? prev.price);
                const hiCandidates = [prev.high_52_week, ra.high_52_week, mergedPrice].filter((v): v is number => typeof v === 'number' && v > 0);
                const loCandidates = [prev.low_52_week, ra.low_52_week, mergedPrice].filter((v): v is number => typeof v === 'number' && v > 0);
                return {
                  ...prev,
                  price: mergedPrice,
                  market_cap: (prev.market_cap && prev.market_cap > 0) ? prev.market_cap : (ra.market_cap ?? prev.market_cap),
                  pe_ratio: prev.pe_ratio ?? ra.pe_ratio ?? null,
                  beta: prev.beta ?? ra.beta ?? null,
                  high_52_week: hiCandidates.length > 0 ? Math.max(...hiCandidates) : prev.high_52_week,
                  low_52_week: loCandidates.length > 0 ? Math.min(...loCandidates) : prev.low_52_week,
                };
              });
            }
          } else {
            setRiskResult({ hasError: true });
          }

          // Update backtest
          if (btResultSettled.status === 'fulfilled' && btResultSettled.value.results?.length > 0) {
            setBacktestResult(btResultSettled.value.results[0]);
          } else {
            setBacktestResult({ hasError: true });
          }
        }
      } catch (err: any) {
        if (active) setError(err.message || "Failed to load asset data.");
      } finally {
        if (active) setLoading(false);
      }
    };

    loadData();
    return () => { active = false; };
  }, [ticker, assetClass, supabase]);

  if (loading && !asset) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <div className="text-emerald-400 font-mono text-sm tracking-widest uppercase animate-pulse">
          Analyzing {ticker}...
        </div>
      </div>
    );
  }

  if (error || !asset) {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center space-y-4">
        <div className="text-rose-400 font-mono text-sm">{error || "Asset not found"}</div>
        <Link href={`/portfolio/explore/${encodeURIComponent(assetClass)}`} className="text-emerald-400 hover:underline">
          Go back to {assetClass}
        </Link>
      </div>
    );
  }

  const quoteStatus = asset.isLive && asset.price ? getQuoteStatus(asset) : null;

  return (
    <div className="bg-black text-white font-sans pb-20">
      <div className="space-y-8">
        
        {/* Top Nav */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href={`/portfolio/explore/${encodeURIComponent(normalizeAssetClass(assetClass))}${asset?.sub_class ? `?sub=${encodeURIComponent(asset.sub_class)}` : ""}`}
            className="flex items-center gap-2 text-sm text-zinc-500 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4 shrink-0" />
            <span>Back to {normalizeAssetClass(assetClass)}{asset?.sub_class ? ` · ${asset.sub_class}` : ""}</span>
          </Link>
          
          {(asset.asset_class?.toLowerCase() === 'index' || assetClass?.toLowerCase() === 'index' || asset.ticker?.startsWith('^')) ? (
            <div className="px-4 py-2 bg-zinc-900 border border-zinc-800 text-zinc-400 text-xs font-mono rounded-full flex items-center gap-2 whitespace-nowrap shrink-0">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
              Market Benchmark · Track Only
            </div>
          ) : (
            <button 
              onClick={() => (user ? setIsPickModalOpen(true) : openAuthModal(window.location.pathname))}
              className="px-5 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-black font-bold rounded-full transition-colors flex items-center gap-2 whitespace-nowrap shrink-0"
            >
              <span className="w-5 h-5 rounded-full bg-black/20 flex items-center justify-center text-xs">P</span>
              Pick Asset
            </button>
          )}
        </div>

        {/* Asset Live Header Summary */}
        {asset && (
          <div className="bg-zinc-950 border border-zinc-800 rounded-3xl p-6 sm:p-8 space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2.5">
                  <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white break-words min-w-0">
                    {assetDisplayName(asset)}
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full bg-zinc-900 border border-zinc-800 text-xs font-mono text-zinc-400 font-bold whitespace-nowrap shrink-0">
                    {asset.ticker}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-xs font-mono text-emerald-400 font-bold uppercase whitespace-nowrap shrink-0">
                    {formatAssetClassBadge(asset.raw_asset_class || asset.asset_class, asset.ticker, asset.sub_class)}
                  </span>
                </div>
                <p className="text-sm text-zinc-400 mt-1.5 break-words">
                  {[asset.sector, asset.industry, asset.country].filter(Boolean).join(" · ") || "Global Asset"}
                </p>
                {asset.listing_type === 'secondary' && asset.canonical_ticker && (
                  <p className="text-xs text-zinc-500 mt-1.5">
                    Another exchange&apos;s listing. Primary listing:{" "}
                    <Link href={`/portfolio/explore/${encodeURIComponent(asset.asset_class)}/${encodeURIComponent(asset.canonical_ticker)}`} className="text-emerald-400 hover:underline font-mono">
                      {asset.canonical_ticker}
                    </Link>
                  </p>
                )}
                {listings && (
                  <div className="mt-3">
                    <p className="text-[11px] uppercase tracking-widest text-zinc-500 font-mono mb-1.5">
                      Also listed on {listings.items.length} other {listings.items.length === 1 ? "exchange" : "exchanges"}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {listings.items.map((l) => (
                        <Link
                          key={l.ticker}
                          href={`/portfolio/explore/${encodeURIComponent(normalizeAssetClass(l.asset_class))}/${encodeURIComponent(l.ticker)}`}
                          className="px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-[11px] font-mono text-zinc-300 hover:border-emerald-500/40 hover:text-white"
                          title={[l.exchange, l.currency].filter(Boolean).join(" · ")}
                        >
                          {l.ticker}{l.ticker === listings.primary ? " (primary)" : ""}
                        </Link>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="text-left lg:text-right shrink-0">
                <div className="flex items-baseline lg:justify-end gap-3 flex-wrap">
                  <span className="text-3xl sm:text-4xl font-mono font-bold text-white whitespace-nowrap">
                    {getCurrencySymbol(asset.currency || asset.ticker, asset.asset_class)}
                    {asset.asset_class === 'Forex' && Number(asset.price || 0) < 10
                      ? Number(asset.price || 0).toFixed(4)
                      : formatSmartNumber(asset.price || 0)}
                  </span>
                  {asset.change && (
                    <span className={`text-sm font-mono font-bold whitespace-nowrap ${asset.isUp ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {asset.isUp ? '▲' : '▼'} {asset.change}
                    </span>
                  )}
                </div>
                <div className="flex items-center lg:justify-end gap-1.5 mt-1">
                  <span className={`w-1.5 h-1.5 rounded-full ${quoteStatus?.kind === 'live' ? 'bg-emerald-400 animate-pulse' : 'bg-zinc-500'}`} />
                  <span title={quoteStatus?.title} className="text-[10px] font-mono uppercase tracking-wider text-zinc-500">
                    {quoteStatus ? quoteStatus.label : asset.fetched_at ? `SNAPSHOT AS OF ${new Date(asset.fetched_at).toLocaleDateString()}` : "SNAPSHOT"}
                  </span>
                </div>
              </div>
            </div>

            {/* Quick Metrics Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-6 border-t border-zinc-900">
              <div>
                <p className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">Market Cap (USD)</p>
                <p className="text-sm font-mono font-bold text-zinc-200 mt-0.5">
                  {asset.market_cap && asset.market_cap > 0
                    ? asset.market_cap > 1e12
                      ? `${(asset.market_cap / 1e12).toFixed(2)}T`
                      : asset.market_cap > 1e9
                        ? `${(asset.market_cap / 1e9).toFixed(2)}B`
                        : `${(asset.market_cap / 1e6).toFixed(1)}M`
                    : "-"}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">P/E Ratio</p>
                <p className="text-sm font-mono font-bold text-zinc-200 mt-0.5">
                  {asset.pe_ratio ? asset.pe_ratio.toFixed(2) : "—"}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">52W Range</p>
                <p className="text-sm font-mono font-bold text-zinc-200 mt-0.5">
                  {asset.low_52_week && asset.high_52_week ? `${formatSmartNumber(asset.low_52_week)} - ${formatSmartNumber(asset.high_52_week)}` : "-"}
                </p>
              </div>
              <div>
                <p className="text-[10px] font-mono text-zinc-500 uppercase tracking-wider">Beta</p>
                <p className="text-sm font-mono font-bold text-zinc-200 mt-0.5">
                  {asset.beta ? asset.beta.toFixed(2) : "—"}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Dynamic Panels */}
        <div className="space-y-12">
          {/* Risk Panel */}
          <div>
            <h2 className="text-xl font-bold mb-1">Risk Score</h2>
            <p className="text-xs text-zinc-500 mb-6">A fixed, rules-based score from stored fundamentals and live price data. Not a recommendation.</p>
            {riskResult ? (
              riskResult.hasError ? (
                <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-12 flex justify-center text-rose-400 text-sm">
                  Failed to load risk analysis
                </div>
              ) : (
                <AssetRiskPanel result={riskResult} />
              )
            ) : (
              <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-12 flex justify-center">
                <span className="text-zinc-500 font-mono text-sm uppercase tracking-widest animate-pulse">
                  Scoring...
                </span>
              </div>
            )}
          </div>

          {/* Backtest Panel */}
          <div>
            <h2 className="text-xl font-bold mb-6">Historical Backtest</h2>
            {backtestResult ? (
              backtestResult.hasError ? (
                <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-12 flex justify-center text-rose-400 text-sm">
                  Failed to load backtest
                </div>
              ) : (
                <AssetBacktestPanel result={backtestResult} />
              )
            ) : (
              <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-12 flex justify-center">
                <span className="text-zinc-500 font-mono text-sm uppercase tracking-widest animate-pulse">
                  Simulating...
                </span>
              </div>
            )}
          </div>

          {/* Related Markets */}
          <div>
            <h2 className="text-xl font-bold mb-6">Related Markets</h2>
            <RelatedMarketsPanel ticker={ticker} />
          </div>
        </div>
      </div>

      <PickModal 
        isOpen={isPickModalOpen} 
        onClose={() => setIsPickModalOpen(false)} 
        asset={asset} 
      />
    </div>
  );
}

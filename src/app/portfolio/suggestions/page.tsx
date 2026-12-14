"use client";
import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { AssetCard } from "@/components/AssetCard";
import { inferCurrency, normalizeAssetClass } from "@/lib/asset-utils";

export default function SuggestionsPage() {
  const [data, setData] = useState<{
    topPerformers: any[];
    safeBets: any[];
    discounted: any[];
    trendingCrypto: any[];
  } | null>(null);
  const [livePrices, setLivePrices] = useState<Record<string, any>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadSuggestions = async () => {
    setLoading(true);
    setError(null);
    if (abortControllerRef.current) abortControllerRef.current.abort();
    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const res = await fetch("/api/suggestions", { signal: controller.signal });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || "Failed to load suggestions");
      }
      const json = await res.json();
      setData(json);

      // Hydrate live prices & 24h changes in the background so cards show real movement
      const allTickers = Array.from(
        new Set(
          [
            ...(json.topPerformers || []),
            ...(json.safeBets || []),
            ...(json.discounted || []),
            ...(json.trendingCrypto || []),
          ]
            .map((a: any) => a?.ticker)
            .filter(Boolean)
        )
      );
      if (allTickers.length > 0) {
        fetch("/api/live-prices", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tickers: allTickers }),
          signal: controller.signal,
        })
          .then((r) => (r.ok ? r.json() : null))
          .then((liveJson) => {
            if (liveJson?.data) setLivePrices(liveJson.data);
          })
          .catch(() => {});
      }
    } catch (err: any) {
      if (err.name !== "AbortError") {
        setError(err.message || "Failed to load suggestions");
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadSuggestions();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, []);

  if (loading) {
    return (
      <div className="space-y-8 py-4">
        <div className="h-5 w-72 bg-zinc-900 rounded animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-4">
          {[...Array(6)].map((_, i) => (
            <div key={i} className="h-44 rounded-3xl bg-zinc-950 border border-zinc-800 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-14 space-y-4 text-center">
        <div className="text-rose-400 font-mono text-sm">{error}</div>
        <button
          onClick={loadSuggestions}
          className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-mono text-white cursor-pointer"
        >
          Retry
        </button>
      </div>
    );
  }

  const renderSection = (title: string, subtitle: string, emoji: string, items: any[], themeClass: string) => {
    if (!items || items.length === 0) return null;
    return (
      <section className="mb-14">
        <div className="mb-6">
          <h2 className={`text-2xl sm:text-3xl font-black flex items-center gap-3 ${themeClass}`}>
            {title}
          </h2>
          <p className="text-zinc-400 mt-1.5 font-mono text-xs sm:text-sm uppercase tracking-widest">{subtitle}</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-5">
          {items.map((asset) => {
            const normClass = normalizeAssetClass(asset.asset_class);
            const live = livePrices[asset.ticker];
            return (
              <Link
                key={asset.id || asset.ticker}
                href={`/portfolio/explore/${encodeURIComponent(normClass)}/${encodeURIComponent(asset.ticker)}`}
                className="block min-w-0"
              >
                <AssetCard
                  liveData={live}
                  selectedMetrics={["marketCap", "peRatio", "dividendYield", "revenueGrowth"]}
                  asset={{
                    id: asset.id || asset.ticker,
                    symbol: asset.ticker,
                    name: asset.short_name || asset.ticker,
                    price: asset.price,
                    change: "—",
                    isUp: true,
                    assetClass: normClass,
                    subClass: asset.sub_class,
                    currency: inferCurrency(asset.ticker, normClass),
                    marketCap: asset.market_cap ?? 0,
                    peRatio: asset.pe_ratio ?? null,
                    dividendYield: asset.dividend_yield ?? null,
                    revenueGrowth: asset.revenue_growth ?? null,
                    beta: asset.beta ?? null,
                    sector: asset.sector ?? "",
                  } as any}
                />
              </Link>
            );
          })}
        </div>
      </section>
    );
  };

  return (
    <div className="w-full animate-fade-in">
      <div className="mb-8 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <p className="text-emerald-400 font-mono text-xs sm:text-sm uppercase tracking-widest">
          Curated quantitative leaders enriched with live market quotes
        </p>
        <div className="flex flex-wrap gap-2 text-xs font-mono">
          <Link href="/portfolio/suggestions/screener" className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-emerald-500/40 text-zinc-300">
            Open Screener →
          </Link>
          <Link href="/portfolio/suggestions/backtest" className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-emerald-500/40 text-zinc-300">
            Run Backtest →
          </Link>
        </div>
      </div>

      {renderSection(
        "Fastest Revenue Growth",
        "Companies over $500M by year-on-year revenue growth. Not price performance.",
        "",
        data?.topPerformers || [],
        "text-emerald-400"
      )}

      {renderSection(
        "Large-Cap Dividend Payers",
        "Over $5B, dividend yield 2-15%, beta under 0.9.",
        "",
        data?.safeBets || [],
        "text-blue-400"
      )}

      {renderSection(
        "Low P/E, High ROE",
        "Over $1B, P/E 3-16, return on equity above 15%.",
        "",
        data?.discounted || [],
        "text-purple-400"
      )}

      {renderSection(
        "Largest Crypto",
        "Top digital assets by market capitalisation.",
        "",
        data?.trendingCrypto || [],
        "text-yellow-400"
      )}
    </div>
  );
}

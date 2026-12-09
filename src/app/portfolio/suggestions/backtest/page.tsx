"use client";
import { useState, useRef } from "react";
import Link from "next/link";
import { formatAssetClassBadge, formatAssetPrice, getCurrencySymbol, normalizeAssetClass } from "@/lib/asset-utils";

const PRESETS = [
  { label: "High Growth Stocks", desc: "Rev growth > 20%, any sector", filters: { min_revenue_growth: 0.2 } },
  { label: "Low Risk Portfolio", desc: "Beta < 0.8, large cap", filters: { max_beta: 0.8, min_market_cap: 10e9 } },
  { label: "Dividend Earners", desc: "Div yield > 3%", filters: { min_dividend_yield: 3 } },
  { label: "Undervalued", desc: "P/E < 15, rev growth > 10%", filters: { max_pe: 15, min_revenue_growth: 0.1 } },
  { label: "India Play", desc: "Indian stocks only", filters: { asset_class: "Stocks", sub_class: "Indian" } },
  { label: "AI & Tech", desc: "US Technology sector", filters: { asset_class: "Stocks", sub_class: "US", sector: "Technology" } },
];

const SECTOR_CAPABLE_CLASSES = ["Stocks", "US Stock", "Indian Stock", "International"];

export default function BacktestPage() {
  const [mode, setMode] = useState<"criteria" | "tickers">("criteria");
  const [tickersInput, setTickersInput] = useState("AAPL, MSFT, NVDA, GOOGL");
  const [filters, setFilters] = useState<any>({});
  const [results, setResults] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);
  const [activePreset, setActivePreset] = useState<string | null>(null);
  const [ran, setRan] = useState(false);
  const [error, setError] = useState("");
  const abortControllerRef = useRef<AbortController | null>(null);

  const runBacktest = async (overrideFilters?: any) => {
    setLoading(true);
    setError("");
    const reqFilters = overrideFilters || filters;
    if (abortControllerRef.current) abortControllerRef.current.abort();
    abortControllerRef.current = new AbortController();
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqFilters),
        signal: abortControllerRef.current.signal,
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        setError(errData.error || ("Backtest service error (" + res.status + "). Try refining your filters."));
        setResults([]);
        setLoading(false);
        setRan(true);
        return;
      }
      const data = await res.json();
      if (data.error) {
        setError(data.error);
        setResults([]);
      } else {
        setResults(data.results || []);
      }
    } catch (e: any) {
      if (e.name === 'AbortError') return;
      setError("Failed to run backtest");
      setResults([]);
    }
    setLoading(false);
    setRan(true);
  };

  const applyPreset = (preset: typeof PRESETS[0]) => {
    setMode("criteria");
    setActivePreset(preset.label);
    setFilters(preset.filters);
    runBacktest(preset.filters);
  };

  const runCustomTickersBacktest = () => {
    const parsed = Array.from(
      new Set(
        tickersInput
          .split(/[\s,;]+/)
          .map(t => t.trim().toUpperCase())
          .filter(Boolean)
      )
    );
    if (parsed.length === 0) {
      setError("Enter at least one valid ticker (e.g. AAPL, MSFT).");
      return;
    }
    setActivePreset(null);
    runBacktest({ tickers: parsed });
  };

  const validResults = results.filter((r) => r.return_pct != null);

  const avg = validResults.length
    ? (() => {
        const product = validResults.reduce((prod, r) => prod * Math.max(1 + (r.return_pct ?? 0) / 100, 0.0001), 1);
        const geoMean = (Math.pow(product, 1 / validResults.length) - 1) * 100;
        return Number.isFinite(geoMean) ? geoMean.toFixed(2) : "0.00";
      })()
    : null;
  const best = validResults.length ? validResults[0] : null;
  const worst = validResults.length ? validResults[validResults.length - 1] : null;

  const monthlyReturnsByMonth: Record<string, number[]> = {};
  validResults.forEach((r) => {
    (r.monthly_returns || []).forEach((m: any) => {
      if (m.return_pct == null) return;
      if (!monthlyReturnsByMonth[m.month]) monthlyReturnsByMonth[m.month] = [];
      monthlyReturnsByMonth[m.month].push(m.return_pct);
    });
  });
  const sortedMonths = Object.keys(monthlyReturnsByMonth).sort();
  const portfolioMonthlyReturns = sortedMonths.map(
    (m) => monthlyReturnsByMonth[m].reduce((s, v) => s + v, 0) / monthlyReturnsByMonth[m].length
  );

  let sharpeRatio: number | null = null;
  let annualizedVolatility: number | null = null;
  let maxDrawdown: number | null = null;
  const equityCurve: Array<{ label: string; value: number }> = [{ label: "Start", value: 10000 }];

  if (portfolioMonthlyReturns.length > 0) {
    let cumulative = 1;
    let peak = 1;
    let maxDD = 0;
    portfolioMonthlyReturns.forEach((r, idx) => {
      cumulative *= 1 + r / 100;
      if (cumulative > peak) peak = cumulative;
      const drawdown = (peak - cumulative) / peak;
      if (drawdown > maxDD) maxDD = drawdown;
      equityCurve.push({ label: sortedMonths[idx], value: Math.round(10000 * cumulative) });
    });
    maxDrawdown = maxDD * 100;
  }

  if (portfolioMonthlyReturns.length > 1) {
    const n = portfolioMonthlyReturns.length;
    const meanReturn = portfolioMonthlyReturns.reduce((s, v) => s + v, 0) / n;
    const variance = portfolioMonthlyReturns.reduce((s, v) => s + (v - meanReturn) ** 2, 0) / n;
    const stdDev = Math.sqrt(variance);
    sharpeRatio = stdDev !== 0 ? meanReturn / stdDev : null;
    annualizedVolatility = stdDev * Math.sqrt(12);
  }

  const endEquity = equityCurve[equityCurve.length - 1]?.value ?? 10000;
  const curveUp = endEquity >= 10000;
  const chartMin = Math.min(...equityCurve.map(p => p.value), 10000);
  const chartMax = Math.max(...equityCurve.map(p => p.value), 10000);
  const chartSpan = Math.max(chartMax - chartMin, 100);

  return (
    <div className="w-full min-w-0 overflow-x-hidden font-sans animate-fade-in space-y-10">
      <div>
        <p className="text-emerald-400 mt-2 font-mono text-xs sm:text-sm uppercase tracking-widest">
          Simulate historical 6-month equal-weighted performance across custom tickers or quantitative baskets
        </p>
        <p className="text-gray-500 mt-2 text-xs max-w-3xl">
          Price return only: equal weights set once at the start, no rebalancing, dividends, fees or taxes. Baskets are chosen from today&apos;s listings, so results carry survivorship bias. Past performance does not predict future results.
        </p>
      </div>

      {/* Presets */}
      <div>
        <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-4">Quick backtests</p>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {PRESETS.map(p => (
            <button
              key={p.label}
              onClick={() => applyPreset(p)}
              className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${activePreset === p.label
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

      {/* Mode Switch + Builder */}
      <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex bg-zinc-900 border border-zinc-800 rounded-xl p-1">
            <button
              type="button"
              onClick={() => setMode("criteria")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                mode === "criteria" ? "bg-emerald-500 text-black font-bold" : "text-zinc-400 hover:text-white"
              }`}
            >
              Factor Screener Basket
            </button>
            <button
              type="button"
              onClick={() => setMode("tickers")}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-mono transition-colors cursor-pointer ${
                mode === "tickers" ? "bg-emerald-500 text-black font-bold" : "text-zinc-400 hover:text-white"
              }`}
            >
              Custom Tickers
            </button>
          </div>
          <span className="text-[11px] font-mono text-zinc-500 uppercase">Equal-weighted 6M simulation</span>
        </div>

        {mode === "tickers" ? (
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              value={tickersInput}
              onChange={(e) => setTickersInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") runCustomTickersBacktest();
              }}
              placeholder="Comma-separated tickers, e.g. AAPL, MSFT, NVDA, RELIANCE.NS"
              className="flex-1 bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-2.5 text-sm text-zinc-100 font-mono placeholder:text-zinc-600 focus:outline-none focus:border-emerald-500/50"
            />
            <button
              type="button"
              onClick={runCustomTickersBacktest}
              disabled={loading}
              className="px-6 py-2.5 bg-emerald-500 hover:bg-emerald-400 text-black font-bold rounded-xl text-sm transition-colors cursor-pointer shrink-0"
            >
              {loading ? "Running..." : "Backtest Tickers"}
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
            <div className="space-y-2">
              <label htmlFor="assetClass" className="text-xs text-zinc-400">Asset Class</label>
              <select
                id="assetClass"
                value={filters.asset_class || "All"}
                onChange={e => {
                  const newClass = e.target.value !== "All" ? e.target.value : undefined;
                  setFilters((f: any) => {
                    const next = { ...f, asset_class: newClass };
                    if (newClass !== "Stocks") delete next.sub_class;
                    if (!newClass || !SECTOR_CAPABLE_CLASSES.includes(newClass)) delete next.sector;
                    return next;
                  });
                }}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100"
              >
                {["All", "Stocks", "ETF", "REIT", "Crypto", "Commodity", "Bond", "Forex", "Index"].map(a => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
            </div>
            {filters.asset_class === "Stocks" && (
              <div className="space-y-2">
                <label htmlFor="subClass" className="text-xs text-zinc-400">Stock Region</label>
                <select
                  id="subClass"
                  value={filters.sub_class || "All"}
                  onChange={e => setFilters((f: any) => ({ ...f, sub_class: e.target.value !== "All" ? e.target.value : undefined }))}
                  className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100"
                >
                  <option value="All">All Stocks</option>
                  <option value="US">US</option>
                  <option value="Indian">Indian</option>
                  <option value="International">International</option>
                </select>
              </div>
            )}
            <div className="space-y-2">
              <label htmlFor="sector" className="text-xs text-zinc-400">Sector</label>
              <select
                id="sector"
                value={filters.sector || "All Sectors"}
                onChange={e => setFilters((f: any) => ({ ...f, sector: e.target.value !== "All Sectors" ? e.target.value : undefined }))}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100"
              >
                {["All Sectors", "Technology", "Healthcare", "Financial Services", "Energy", "Industrials", "Consumer Cyclical", "Consumer Defensive", "Basic Materials", "Real Estate", "Utilities", "Communication Services"].map(s => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
            </div>
            <div className="space-y-2">
              <label htmlFor="minMarketCap" className="text-xs text-zinc-400">Min Market Cap (B)</label>
              <input id="minMarketCap" type="number" placeholder="e.g. 10"
                value={filters.min_market_cap != null ? filters.min_market_cap / 1e9 : ""}
                onChange={e => setFilters((f: any) => ({ ...f, min_market_cap: e.target.value ? Number(e.target.value) * 1e9 : undefined }))}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
            </div>
            <div className="space-y-2">
              <label htmlFor="maxPe" className="text-xs text-zinc-400">Max P/E</label>
              <input id="maxPe" type="number" placeholder="e.g. 20"
                value={filters.max_pe ?? ""}
                onChange={e => setFilters((f: any) => ({ ...f, max_pe: e.target.value ? Number(e.target.value) : undefined }))}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
            </div>
            <div className="space-y-2">
              <label htmlFor="minRevGrowth" className="text-xs text-zinc-400">Min Rev Growth (%)</label>
              <input id="minRevGrowth" type="number" placeholder="e.g. 15"
                value={filters.min_revenue_growth != null ? filters.min_revenue_growth * 100 : ""}
                onChange={e => setFilters((f: any) => ({ ...f, min_revenue_growth: e.target.value ? Number(e.target.value) / 100 : undefined }))}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
            </div>
            <div className="space-y-2">
              <label htmlFor="maxBeta" className="text-xs text-zinc-400">Max Beta</label>
              <input id="maxBeta" type="number" placeholder="e.g. 1.0"
                value={filters.max_beta ?? ""}
                onChange={e => setFilters((f: any) => ({ ...f, max_beta: e.target.value ? Number(e.target.value) : undefined }))}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
            </div>
            <div className="space-y-2">
              <label htmlFor="minDivYield" className="text-xs text-zinc-400">Min Div Yield (%)</label>
              <input id="minDivYield" type="number" placeholder="e.g. 3"
                value={filters.min_dividend_yield ?? ""}
                onChange={e => setFilters((f: any) => ({ ...f, min_dividend_yield: e.target.value ? Number(e.target.value) : undefined }))}
                className="w-full bg-zinc-900 border border-zinc-800 rounded-xl p-2.5 text-sm text-zinc-100 placeholder:text-zinc-600" />
            </div>
            <div className="space-y-2 flex items-end">
              <button
                onClick={() => { setActivePreset(null); runBacktest(); }}
                className="w-full bg-emerald-500 hover:bg-emerald-400 text-black font-bold rounded-xl p-2.5 text-sm transition-colors cursor-pointer"
              >
                {loading ? "Running..." : "Run Backtest"}
              </button>
            </div>
          </div>
        )}
      </div>

      {error && (
        <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-6 text-rose-400 font-mono text-sm text-center">
          {error}
        </div>
      )}

      {/* Summary Stats + Equity Curve Chart */}
      {ran && !loading && !error && results.length > 0 && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-center">
              <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-2">Avg Return (6M, Compounded)</p>
              {avg !== null ? (
                <p className={`text-3xl font-black font-mono ${Number(avg) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {Number(avg) >= 0 ? '+' : ''}{avg}%
                </p>
              ) : (
                <p className="text-3xl font-black font-mono text-zinc-600">N/A</p>
              )}
            </div>
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-center min-w-0 overflow-hidden">
              <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-2">Best Performer</p>
              {best ? (
                <>
                  <p className="text-xl sm:text-2xl font-black font-mono text-emerald-400 truncate" title={best.ticker}>{best.ticker}</p>
                  <p className="text-sm text-zinc-400 mt-1">{best.return_pct >= 0 ? '+' : ''}{best.return_pct}%</p>
                </>
              ) : (
                <p className="text-2xl font-black font-mono text-zinc-600">N/A</p>
              )}
            </div>
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-center min-w-0 overflow-hidden">
              <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-2">Worst Performer</p>
              {worst ? (
                <>
                  <p className={`text-xl sm:text-2xl font-black font-mono truncate ${worst.return_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'}`} title={worst.ticker}>{worst.ticker}</p>
                  <p className="text-sm text-zinc-400 mt-1">{worst.return_pct >= 0 ? '+' : ''}{worst.return_pct}%</p>
                </>
              ) : (
                <p className="text-2xl font-black font-mono text-zinc-600">N/A</p>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-center">
              <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-2">Sharpe Ratio (Monthly, rf≈0)</p>
              <p className={`text-3xl font-black font-mono ${sharpeRatio === null ? 'text-zinc-600' : sharpeRatio >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                {sharpeRatio !== null ? sharpeRatio.toFixed(2) : 'N/A'}
              </p>
            </div>
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-center">
              <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-2">Annualized Volatility</p>
              <p className={`text-3xl font-black font-mono ${annualizedVolatility !== null ? 'text-yellow-400' : 'text-zinc-600'}`}>
                {annualizedVolatility !== null ? `${annualizedVolatility.toFixed(1)}%` : 'N/A'}
              </p>
            </div>
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6 text-center">
              <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest mb-2">Max Drawdown</p>
              <p className={`text-3xl font-black font-mono ${maxDrawdown !== null ? 'text-rose-400' : 'text-zinc-600'}`}>
                {maxDrawdown !== null ? (maxDrawdown > 0 ? `-${maxDrawdown.toFixed(1)}%` : '0.0%') : 'N/A'}
              </p>
            </div>
          </div>

          {equityCurve.length > 1 && (
            <div className="bg-zinc-950 border border-zinc-800 rounded-2xl p-6">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                <div>
                  <p className="text-xs font-mono text-zinc-500 uppercase tracking-widest">
                    Equal-Weight Equity Curve (Hypothetical $10,000)
                  </p>
                  <p className="text-sm font-mono text-zinc-400 mt-0.5">
                    {validResults.length} tracked holdings across {sortedMonths.length} monthly periods
                  </p>
                </div>
                <div className="text-right font-mono">
                  <span className={`text-xl font-black ${curveUp ? "text-emerald-400" : "text-rose-400"}`}>
                    ${endEquity.toLocaleString('en-US')}
                  </span>
                  <span className="text-xs text-zinc-500 block">
                    vs $10,000 baseline
                  </span>
                </div>
              </div>
              <div className="w-full h-44">
                <svg viewBox="0 0 600 150" className="w-full h-full overflow-visible" role="img" aria-label="Portfolio 6-month equity curve">
                  {(() => {
                    const padX = 16;
                    const padY = 14;
                    const w = 600 - padX * 2;
                    const h = 150 - padY * 2;
                    const yBase = padY + h - ((10000 - chartMin) / chartSpan) * h;
                    const pts = equityCurve.map((pt, idx) => {
                      const x = padX + (idx / Math.max(equityCurve.length - 1, 1)) * w;
                      const y = padY + h - ((pt.value - chartMin) / chartSpan) * h;
                      return { x, y, ...pt };
                    });
                    const poly = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
                    const stroke = curveUp ? "#10b981" : "#f43f5e";
                    return (
                      <>
                        <line x1={padX} y1={yBase} x2={600 - padX} y2={yBase} stroke="#3f3f46" strokeDasharray="4 4" strokeWidth="1" />
                        <polyline fill="none" stroke={stroke} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" points={poly} />
                        {pts.map((p) => (
                          <g key={p.label}>
                            <circle cx={p.x} cy={p.y} r="3.5" fill={stroke} />
                            <text x={p.x} y="148" textAnchor="middle" fill="#71717a" fontSize="10" fontFamily="monospace">
                              {p.label}
                            </text>
                          </g>
                        ))}
                      </>
                    );
                  })()}
                </svg>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Results Table */}
      {ran && (
        <div className="bg-zinc-950 border border-zinc-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-zinc-900/50 border-b border-zinc-800">
                <tr>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase">#</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase">Ticker</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase">Name</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase">Class</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Start Price</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">End Price</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">6M Return</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Beta</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">Rev Growth</th>
                  <th className="p-4 font-mono text-xs text-zinc-500 uppercase text-right">P/E</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/50">
                {loading ? (
                  <tr>
                    <td colSpan={10} className="p-12 text-center text-zinc-500 font-mono animate-pulse">
                      Crunching 6 months of data...
                    </td>
                  </tr>
                ) : results.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-12 text-center text-zinc-500">
                      No assets match these criteria. Try relaxing the filters.
                    </td>
                  </tr>
                ) : (
                  results.map((r, i) => {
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
                      <td className="p-4 text-zinc-300 truncate max-w-[160px]">
                        <Link href={detailHref} className="hover:text-white transition-colors">
                          {r.short_name || r.ticker}
                        </Link>
                      </td>
                      <td className="p-4 text-zinc-500 text-xs whitespace-nowrap">{formatAssetClassBadge(r.asset_class, r.ticker, r.sub_class)}</td>
                      <td className="p-4 text-right font-mono text-zinc-400 whitespace-nowrap">
                        {r.start_price != null ? formatAssetPrice(r.start_price, sym, r.ticker, r.asset_class) : '—'}
                      </td>
                      <td className="p-4 text-right font-mono text-zinc-400 whitespace-nowrap">
                        {r.end_price != null ? formatAssetPrice(r.end_price, sym, r.ticker, r.asset_class) : '—'}
                      </td>
                      <td className={`p-4 text-right font-mono font-bold whitespace-nowrap ${r.return_pct === null ? 'text-zinc-600' :
                          r.return_pct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}>
                        {r.return_pct === null ? '—' : `${r.return_pct >= 0 ? '+' : ''}${r.return_pct}%`}
                      </td>
                      <td className={`p-4 text-right font-mono text-xs ${r.beta == null ? 'text-zinc-600' :
                          r.beta < 1 ? 'text-emerald-400' : r.beta < 1.5 ? 'text-yellow-400' : 'text-rose-400'
                        }`}>{r.beta != null ? r.beta.toFixed(2) : '—'}</td>
                      <td className="p-4 text-right font-mono text-xs text-zinc-400">
                        {r.revenue_growth != null ? (r.revenue_growth > 5 ? '>500%' : `${(r.revenue_growth * 100).toFixed(1)}%`) : '—'}
                      </td>
                      <td className="p-4 text-right font-mono text-xs text-zinc-400">
                        {r.pe_ratio != null ? r.pe_ratio.toFixed(1) : '—'}
                      </td>
                    </tr>
                  );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

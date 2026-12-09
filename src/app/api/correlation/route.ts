export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js'
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { BENCHMARK_DISPLAY_NAMES, CANONICAL_SEARCH_ALIASES, normalizeAssetClass } from '@/lib/asset-utils';

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

import { getDailyCloses, getDailyClosesMany, daysAgo } from '@/lib/yahoo-history';

const MIN_OVERLAP = 20;

// Representative tickers for each asset class (highest market cap / most liquid)
const CLASS_REPRESENTATIVES: Record<string, { ticker: string; label: string }> = {
  'Stock':          { ticker: 'AAPL',        label: 'Stocks (US)' },
  'Indian Stock':   { ticker: 'RELIANCE.NS', label: 'Stocks (India)' },
  'International':  { ticker: '7203.T',      label: 'Stocks (Intl)' },
  'Crypto':         { ticker: 'BTC-USD',     label: 'Bitcoin' },
  'ETF':            { ticker: 'SPY',         label: 'S&P 500 ETF' },
  'Commodity':      { ticker: 'GC=F',        label: 'Gold' },
  'Bond':           { ticker: 'TLT',         label: 'US Bonds' },
  'REIT':           { ticker: 'VNQ',         label: 'REITs' },
  'Forex':          { ticker: 'EURUSD=X',    label: 'EUR/USD' },
  'Index':          { ticker: '^GSPC',       label: 'S&P 500' },
};

// Compute Pearson correlation between two arrays of numbers
function pearsonCorrelation(x: number[], y: number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 5) return 0;

  const xSlice = x.slice(0, n);
  const ySlice = y.slice(0, n);

  const meanX = xSlice.reduce((a, b) => a + b, 0) / n;
  const meanY = ySlice.reduce((a, b) => a + b, 0) / n;

  let num = 0, denX = 0, denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xSlice[i] - meanX;
    const dy = ySlice[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }

  const den = Math.sqrt(denX * denY);
  if (den === 0 || isNaN(den)) return 0;
  const res = num / den;
  return isNaN(res) ? 0 : Math.max(-1, Math.min(1, res));
}

// Normalize price series to daily percentage returns for true financial correlation
function toDailyReturns(prices: number[]): number[] {
  if (prices.length < 2) return [];
  const ret: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const prev = prices[i - 1];
    const curr = prices[i];
    ret.push(prev > 0 ? (curr - prev) / prev : 0);
  }
  return ret;
}

// Normalize price series to percentage returns from start (for normalized comparison charts)
function normalizeToReturns(prices: number[]): number[] {
  if (prices.length < 2) return [];
  const base = prices[0];
  if (base === 0 || isNaN(base)) return prices.map(() => 0);
  return prices.map(p => {
    const val = ((p - base) / base) * 100;
    return isNaN(val) ? 0 : val;
  });
}

// Align two time series by date
function alignSeries(
  seriesA: { date: string; close: number }[],
  seriesB: { date: string; close: number }[]
): { a: number[]; b: number[] } {
  const mapB = new Map(seriesB.map(p => [p.date, p.close]));
  const a: number[] = [];
  const b: number[] = [];
  for (const point of seriesA) {
    const bClose = mapB.get(point.date);
    if (bClose !== undefined && point.close !== null && bClose !== null && !isNaN(point.close) && !isNaN(bClose)) {
      a.push(point.close);
      b.push(bClose);
    }
  }
  return { a, b };
}

function resolveTicker(raw: string): string {
  if (!raw) return '';
  const upper = raw.trim().toUpperCase();
  return CANONICAL_SEARCH_ALIASES[upper] || upper;
}

type Series = { date: string; close: number }[];

/** One year of daily closes from Yahoo (dividend-adjusted, cached 30 minutes). */
async function fetchPriceHistory(ticker: string): Promise<Series> {
  const clean = resolveTicker(ticker);
  return clean ? getDailyCloses(clean, daysAgo(365)) : [];
}

async function fetchPriceHistoryBatch(tickers: string[]): Promise<Record<string, Series>> {
  const cleanTickers = Array.from(new Set(tickers.map(resolveTicker).filter(Boolean)));
  const map = await getDailyClosesMany(cleanTickers, daysAgo(365));
  const result: Record<string, Series> = {};
  for (const [t, s] of map) result[t] = s;
  // Raw aliases point at the same series (BTC -> BTC-USD). Nothing is synthesised.
  for (const raw of tickers) {
    const clean = resolveTicker(raw);
    if (result[clean] && raw !== clean) result[raw] = result[clean];
  }
  return result;
}

/** Correlation of daily returns on shared dates; null below 20 shared periods. */
function seriesCorrelation(sa: Series, sb: Series): number | null {
  const { a, b } = alignSeries(sa, sb);
  const ra = toDailyReturns(a);
  const rb = toDailyReturns(b);
  if (Math.min(ra.length, rb.length) < MIN_OVERLAP) return null;
  const c = pearsonCorrelation(ra, rb);
  return Number.isFinite(c) ? parseFloat(c.toFixed(3)) : null;
}

export async function POST(req: NextRequest) {
  let body;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  const { mode } = body;

  // ── MODE: matrix ──────────────────────────────────────
  if (mode === 'matrix') {
    const entries = Object.entries(CLASS_REPRESENTATIVES);
    const tickers = entries.map(([, v]) => v.ticker);

    const allHistory = await fetchPriceHistoryBatch(tickers);

    // Build correlation matrix
    const matrix: { row: string; col: string; rowLabel: string; colLabel: string; value: number | null }[] = [];
    const labels: { key: string; label: string; ticker: string; dataPoints: number }[] = [];

    for (const [cls, info] of entries) {
      labels.push({
        key: cls,
        label: info.label,
        ticker: info.ticker,
        dataPoints: (allHistory[info.ticker] || []).length,
      });
    }

    for (let i = 0; i < entries.length; i++) {
      const [clsA, infoA] = entries[i];
      const histA = allHistory[infoA.ticker] || [];

      for (let j = 0; j < entries.length; j++) {
        const [clsB, infoB] = entries[j];

        if (i === j) {
          matrix.push({ row: clsA, col: clsB, rowLabel: infoA.label, colLabel: infoB.label, value: 1.0 });
          continue;
        }

        const histB = allHistory[infoB.ticker] || [];
        matrix.push({
          row: clsA,
          col: clsB,
          rowLabel: infoA.label,
          colLabel: infoB.label,
          value: seriesCorrelation(histA, histB),
        });
      }
    }

    // Generate insights
    const insights: string[] = [];
    const seen = new Set<string>();
    const sorted = matrix
      .filter((m): m is typeof m & { value: number } => m.row !== m.col && m.value !== null)
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));

    for (const item of sorted) {
      const key = [item.row, item.col].sort().join('|');
      if (seen.has(key)) continue;
      seen.add(key);

      if (item.value >= 0.5) {
        insights.push(`${item.rowLabel} and ${item.colLabel} moved together over the past year (+${item.value.toFixed(2)}).`);
      } else if (item.value <= -0.3) {
        insights.push(`${item.rowLabel} and ${item.colLabel} tended to move in opposite directions over the past year (${item.value.toFixed(2)}).`);
      } else if (Math.abs(item.value) < 0.15 && insights.length < 4) {
        insights.push(`${item.rowLabel} and ${item.colLabel} showed almost no relationship over the past year (${item.value.toFixed(2)}).`);
      }

      if (insights.length >= 6) break;
    }

    return NextResponse.json(
      { labels, matrix, insights, window: 'Daily returns, past 12 months' },
      { headers: { 'Cache-Control': 'private, max-age=600' } }
    );
  }

  // ── MODE: compare ─────────────────────────────────────
  if (mode === 'compare') {
    const rawTickers = body.tickers;
    if (!rawTickers || !Array.isArray(rawTickers)) {
      return NextResponse.json({ error: 'Provide 2-6 tickers to compare' }, { status: 400 });
    }

    const cleanedUpper = rawTickers
      .filter((t: unknown): t is string => typeof t === 'string' && t.trim() !== '')
      .map((t) => t.trim().toUpperCase());

    // Only apply keyword aliases (e.g. BITCOIN -> BTC-USD) when the input isn't
    // already an exact ticker symbol in asset_snapshots (e.g. GOLD vs GC=F).
    const { data: exactDbRows } = cleanedUpper.length > 0
      ? await supabase
          .from('asset_snapshots')
          .select('ticker, short_name, asset_class, price')
          .eq('is_hidden', false)
          .in('ticker', Array.from(new Set(cleanedUpper)))
      : { data: [] as any[] };
    const exactDbSet = new Set((exactDbRows || []).map((r: any) => String(r.ticker).toUpperCase()));

    // Resolve aliases and deduplicate
    const resolvedTickers: string[] = [];
    const seen = new Set<string>();
    for (const upper of cleanedUpper) {
      const clean = exactDbSet.has(upper) ? upper : resolveTicker(upper);
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        resolvedTickers.push(clean);
      }
    }

    if (resolvedTickers.length < 2 || resolvedTickers.length > 6) {
      return NextResponse.json({ error: 'Provide 2-6 distinct assets to compare' }, { status: 400 });
    }

    const tickers = resolvedTickers;
    const allHistory = await fetchPriceHistoryBatch(tickers);

    // Build pairwise correlations (null when fewer than 5 overlapping return periods exist)
    const correlations: { tickerA: string; tickerB: string; value: number | null }[] = [];
    for (let i = 0; i < tickers.length; i++) {
      for (let j = i + 1; j < tickers.length; j++) {
        correlations.push({
          tickerA: tickers[i],
          tickerB: tickers[j],
          value: seriesCorrelation(allHistory[tickers[i]] || [], allHistory[tickers[j]] || []),
        });
      }
    }

    // Build normalized chart data for each ticker
    const charts: Record<string, { date: string; value: number }[]> = {};
    for (const ticker of tickers) {
      const hist = allHistory[ticker] || [];
      if (hist.length < 2) {
        charts[ticker] = [];
        continue;
      }
      const normalized = normalizeToReturns(hist.map(h => h.close));
      charts[ticker] = hist.map((h, i) => ({
        date: h.date,
        value: parseFloat(normalized[i].toFixed(2)),
      }));
    }

    // Fetch asset names
    const { data: assetData } = await supabase
      .from('asset_snapshots')
      .select('ticker, short_name, asset_class, price')
      .eq('is_hidden', false)
      .in('ticker', tickers)
      .order('market_cap_usd', { ascending: false, nullsFirst: false });

    const assetMap: Record<string, { name: string; asset_class: string; price: number }> = {};
    if (assetData) {
      for (const a of assetData) {
        if (assetMap[a.ticker]) continue; // largest listing wins
        assetMap[a.ticker] = {
          name: BENCHMARK_DISPLAY_NAMES[a.ticker] || a.short_name || a.ticker,
          asset_class: normalizeAssetClass(a.asset_class),
          price: a.price || 0,
        };
      }
    }

    // Ensure all tickers have at least fallback names
    for (const t of tickers) {
      if (!assetMap[t]) {
        const hist = allHistory[t] || [];
        const lastPrice = hist.length > 0 ? hist[hist.length - 1].close : 0;
        assetMap[t] = { name: BENCHMARK_DISPLAY_NAMES[t] || t, asset_class: 'Asset', price: lastPrice };
      }
      // Latest close where the stored price is missing.
      if (!(assetMap[t].price > 0)) {
        const hist = allHistory[t] || [];
        assetMap[t].price = hist.length ? hist[hist.length - 1].close : 0;
      }
    }

    return NextResponse.json({ tickers, correlations, charts, assets: assetMap, window: 'Daily returns, past 12 months' });
  }

  // ── MODE: asset ───────────────────────────────────────
  if (mode === 'asset') {
    const { ticker } = body;
    if (!ticker || typeof ticker !== 'string') {
      return NextResponse.json({ error: 'Ticker is required' }, { status: 400 });
    }

    if (ticker.length > 32) return NextResponse.json({ error: 'Invalid ticker' }, { status: 400 });
    const targetHistory = await fetchPriceHistory(ticker);
    if (targetHistory.length < MIN_OVERLAP + 1) {
      return NextResponse.json({ error: 'Insufficient price history for this ticker' }, { status: 400 });
    }

    // Compare against the largest listings plus fixed cross-asset benchmarks
    // (broad equity, gold, oil, long bonds, the dollar, Bitcoin), so the
    // result is not limited to mega-cap stocks.
    const CROSS_ASSET = ['SPY', 'QQQ', 'GC=F', 'CL=F', 'TLT', 'EURUSD=X', 'BTC-USD', '^NSEI'];
    const { data: benchRows } = await supabase
      .from('asset_snapshots')
      .select('ticker, short_name, asset_class, price')
      .eq('is_hidden', false)
      .in('ticker', CROSS_ASSET);
    const { data: topAssets } = await supabase
      .from('asset_snapshots')
      .select('ticker, short_name, asset_class, price')
      .eq('is_hidden', false)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%')
      .neq('ticker', resolveTicker(ticker))
      .neq('ticker', ticker)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(40);
    const target = resolveTicker(ticker);
    const sampleAssets = [...(benchRows || []).filter(r => r.ticker !== target && r.ticker !== ticker), ...(topAssets || [])];

    if (sampleAssets.length === 0) {
      return NextResponse.json({ correlated: [], inversely_correlated: [] });
    }

    // One entry per company: share classes and dual listings (GOOG/GOOGL,
    // BABA/9988.HK) share a name, so dedupe on ticker and on name.
    const seen = new Set<string>();
    const uniqueSampleAssets: any[] = [];
    for (const a of sampleAssets) {
      if (!a || !a.ticker) continue;
      const nameKey = String(a.short_name || a.ticker).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
      if (seen.has(a.ticker) || seen.has('n:' + nameKey)) continue;
      seen.add(a.ticker);
      seen.add('n:' + nameKey);
      uniqueSampleAssets.push(a);
      if (uniqueSampleAssets.length >= 32) break;
    }

    const sampleTickers = uniqueSampleAssets.map(a => a.ticker);
    const allHistory = await fetchPriceHistoryBatch(sampleTickers);

    const results: { ticker: string; name: string; asset_class: string; price: number; correlation: number }[] = [];

    for (const asset of uniqueSampleAssets) {
      const hist = allHistory[asset.ticker] || [];
      const corr = seriesCorrelation(targetHistory, hist);
      if (corr === null) continue;
      results.push({
        ticker: asset.ticker,
        name: BENCHMARK_DISPLAY_NAMES[asset.ticker] || asset.short_name || asset.ticker,
        asset_class: normalizeAssetClass(asset.asset_class),
        price: asset.price || (hist.length ? hist[hist.length - 1].close : 0),
        correlation: corr,
      });
    }

    results.sort((a, b) => b.correlation - a.correlation);

    // Only meaningful relationships: a -0.03 is noise, not a hedge.
    const correlated = results.filter(r => r.correlation >= 0.3).slice(0, 5);
    const inversely_correlated = results.filter(r => r.correlation <= -0.2).sort((a, b) => a.correlation - b.correlation).slice(0, 5);

    return NextResponse.json({ correlated, inversely_correlated });
  }

  return NextResponse.json({ error: 'Invalid mode. Use "matrix", "compare", or "asset".' }, { status: 400 });
}

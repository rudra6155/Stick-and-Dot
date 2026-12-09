export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import YahooFinance from 'yahoo-finance2';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import {
  applySupabaseAssetClassFilter,
  classifyStockSubClass,
  normalizeAssetClass,
  normalizeDividendYieldPct,
  deduplicateAssetRows,
} from '@/lib/asset-utils';

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

// Upper bound on how many tickers a single request may process
const MAX_TICKERS = 40;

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
  const {
    asset_class,
    sub_class,
    sector,
    max_pe,
    min_dividend_yield,
    min_revenue_growth,
    max_beta,
    min_roe,
    min_market_cap,
    tickers: targetTickers,
  } = body;

  if (targetTickers !== undefined && !Array.isArray(targetTickers)) {
    return NextResponse.json({ error: 'tickers must be an array of strings' }, { status: 400 });
  }

  if (Array.isArray(targetTickers) && targetTickers.length === 0) {
    return NextResponse.json({ results: [], total: 0 });
  }

  // Step 1 — get matching assets from snapshots (exclude synthetic mock rows)
  let query = supabase
    .from('asset_snapshots')
    .select('ticker, short_name, asset_class, sector, price, beta, market_cap:market_cap_usd, pe_ratio, revenue_growth, dividend_yield, dividend_rate, return_on_equity')
    .eq('is_hidden', false)
    .not('ticker', 'like', 'BOND-%')
    .not('ticker', 'like', 'REIT-%')
    .not('ticker', 'like', 'COMM-%')
    .order('market_cap_usd', { ascending: false, nullsFirst: false })
    .limit(MAX_TICKERS * 2);

  const validTargetTickers = Array.isArray(targetTickers)
    ? targetTickers.filter((t: unknown): t is string => typeof t === 'string' && t.trim() !== '')
    : [];

  if (validTargetTickers.length > MAX_TICKERS) {
    return NextResponse.json({ error: `Too many tickers requested (max ${MAX_TICKERS})` }, { status: 400 });
  }

  if (validTargetTickers.length > 0) {
    query = query.in('ticker', validTargetTickers);
  } else {
    if (asset_class) {
      query = applySupabaseAssetClassFilter(query, asset_class, sub_class);
    }
    if (sector) query = query.eq('sector', sector);
    if (max_pe !== undefined && Number.isFinite(Number(max_pe))) query = query.lte('pe_ratio', Number(max_pe)).gt('pe_ratio', 0);
    if (min_dividend_yield !== undefined && Number.isFinite(Number(min_dividend_yield))) {
      query = query.gte('dividend_yield', Number(min_dividend_yield)).lte('dividend_yield', 50);
    }
    if (min_revenue_growth !== undefined && Number.isFinite(Number(min_revenue_growth))) query = query.gte('revenue_growth', Number(min_revenue_growth));
    if (max_beta !== undefined && Number.isFinite(Number(max_beta))) query = query.lte('beta', Number(max_beta));
    if (min_roe !== undefined && Number.isFinite(Number(min_roe))) query = query.gte('return_on_equity', Number(min_roe));
    if (min_market_cap !== undefined && Number.isFinite(Number(min_market_cap))) query = query.gte('market_cap_usd', Number(min_market_cap));
  }

  const { data: rawAssets, error: assetError } = await query;
  if (assetError) {
    console.error('api/backtest: asset_snapshots query error:', assetError);
    return NextResponse.json({ error: 'Database query failed' }, { status: 500 });
  }
  if (!rawAssets || rawAssets.length === 0) return NextResponse.json({ results: [] });

  // Deduplicate by ticker deterministically and slice to MAX_TICKERS
  const assets = deduplicateAssetRows(rawAssets).slice(0, MAX_TICKERS);
  const tickers = assets.map((a: any) => a.ticker);

  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);
  const sixMonthsAgoStr = sixMonthsAgo.toISOString().split('T')[0];
  const staleCutoffStr = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];

  // Fetch 6-month history per ticker in bounded batches so PostgREST's 1000-row cap never starves tickers,
  // and refresh stale/missing series (<10 points or >14 days old) via Yahoo Finance.
  const tickerHistory: Record<string, Array<{ date: string; close: number }>> = {};
  tickers.forEach((t: string) => { tickerHistory[t] = []; });

  const CONCURRENCY = 12;
  for (let i = 0; i < tickers.length; i += CONCURRENCY) {
    const batch = tickers.slice(i, i + CONCURRENCY);
    await Promise.allSettled(
      batch.map(async (ticker: string) => {
        const { data: histRows, error: histErr } = await supabase
          .from('price_history')
          .select('date, close')
          .eq('ticker', ticker)
          .gte('date', sixMonthsAgoStr)
          .order('date', { ascending: true })
          .limit(200);

        let points = !histErr && histRows ? histRows.filter(r => typeof r.close === 'number' && Number.isFinite(r.close)) : [];
        const latestDate = points.length > 0 ? points[points.length - 1].date : '';

        if (points.length < 10 || latestDate < staleCutoffStr) {
          try {
            const yfRes = await yf.chart(ticker, { period1: sixMonthsAgoStr, interval: '1d' });
            if (yfRes?.quotes && yfRes.quotes.length >= 5) {
              points = yfRes.quotes
                .filter(q => q.close !== null && q.close !== undefined && Number.isFinite(q.close))
                .map(q => ({
                  date: new Date(q.date).toISOString().split('T')[0],
                  close: q.close!,
                }));
            }
          } catch {
            // Keep available DB points on transient Yahoo error
          }
        }
        tickerHistory[ticker] = points.slice(-200);
      })
    );
  }

  const results = assets.map((asset: any) => {
    const normCls = normalizeAssetClass(asset.asset_class);
    const normalizedAsset = {
      ...asset,
      asset_class: normCls,
      sub_class: normCls === 'Stocks' ? classifyStockSubClass(asset.asset_class, asset.ticker) : undefined,
      dividend_yield: normalizeDividendYieldPct(asset.dividend_yield, asset.dividend_rate, asset.price),
    };
    const hist = tickerHistory[asset.ticker] || [];
    if (hist.length < 2) return { ...normalizedAsset, return_pct: null, chart: [] };

    const first = hist[0].close;
    const last = hist[hist.length - 1].close;
    let return_pct = 0;
    if (first != null && first > 0 && last != null) {
      return_pct = ((last - first) / first) * 100;
    }
    if (!Number.isFinite(return_pct)) return_pct = 0;

    // Sample 12 points for sparkline
    const step = Math.floor(hist.length / 12);
    const chart = hist
      .filter((_: any, i: number) => i % (step || 1) === 0)
      .slice(0, 12)
      .map((h: any) => ({ date: h.date, close: h.close }));

    // Monthly breakdown
    const monthly: Record<string, number> = {};
    hist.forEach((h: any) => {
      const month = h.date.substring(0, 7);
      monthly[month] = h.close;
    });
    const months = Object.keys(monthly).sort();
    const monthly_returns = months.slice(1).map((m, i) => {
      const prevClose = monthly[months[i]];
      const mReturn = (prevClose != null && prevClose > 0) ? ((monthly[m] - prevClose) / prevClose) * 100 : 0;
      return {
        month: m,
        return_pct: Number.isFinite(mReturn) ? parseFloat(mReturn.toFixed(2)) : 0,
      };
    });

    const formatPrice = (val: number | null | undefined) => {
      if (val == null || !Number.isFinite(val)) return 0;
      if (val < 1 && val > 0) return parseFloat(val.toPrecision(4));
      return parseFloat(val.toFixed(2));
    };

    return {
      ...normalizedAsset,
      return_pct: parseFloat(return_pct.toFixed(2)),
      start_price: formatPrice(first),
      end_price: formatPrice(last),
      chart,
      monthly_returns,
    };
  });

  // Sort by return_pct descending
  results.sort((a: any, b: any) => (b.return_pct ?? -999) - (a.return_pct ?? -999));

  return NextResponse.json({ results, total: results.length });
}

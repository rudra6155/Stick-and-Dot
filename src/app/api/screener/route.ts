export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import {
  applySupabaseAssetClassFilter,
  classifyStockSubClass,
  normalizeAssetClass,
  normalizeDividendYieldPct,
  deduplicateAssetRows,
} from '@/lib/asset-utils';
import { getLiveQuotes } from '@/lib/live-quotes';

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

const SORTABLE_COLUMNS = new Set([
  'ticker', 'price', 'market_cap', 'pe_ratio', 'forward_pe', 'price_to_book',
  'price_to_sales', 'ev_to_ebitda', 'dividend_yield', 'earnings_growth',
  'revenue_growth', 'profit_margins', 'high_52_week', 'low_52_week',
  'ma_50_day', 'ma_200_day', 'beta',
  'return_on_equity', 'return_on_assets', 'free_cashflow'
]);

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

  const search = typeof body.search === 'string' ? body.search : '';
  const parsedLimit = Number(body.limit);
  const limit = Math.min(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50, 500);
  const offset = Math.max(Number(body.offset) || 0, 0);

  const {
    asset_class,
    sub_class,
    sector,
    sort_by: rawSortBy = 'revenue_growth',
    sort_dir = 'desc',
    min_market_cap,
    max_pe,
    min_dividend_yield,
    min_revenue_growth,
    min_profit_margins,
    max_beta,
    min_roe,
  } = body;

  const sort_by = SORTABLE_COLUMNS.has(rawSortBy) ? rawSortBy : 'revenue_growth';
  const isScoreSort = rawSortBy === 'investment_score';

  let query = supabase
    .from('asset_snapshots')
    .select('id, ticker, short_name, asset_class, sector, industry, price, market_cap:market_cap_usd, pe_ratio, forward_pe, price_to_book, price_to_sales, ev_to_ebitda, dividend_yield, dividend_rate, earnings_growth, revenue_growth, profit_margins, high_52_week, low_52_week, ma_50_day, ma_200_day, beta, return_on_equity, return_on_assets, free_cashflow', { count: 'exact' })
    .eq('is_hidden', false)
    .not('ticker', 'like', 'BOND-%')
    .not('ticker', 'like', 'REIT-%')
    .not('ticker', 'like', 'COMM-%');

  if (sort_by === 'dividend_yield') {
    query = query.or('dividend_yield.is.null,dividend_yield.lte.50');
  }
  if (sort_by === 'pe_ratio' && sort_dir === 'asc') {
    query = query.gt('pe_ratio', 0);
  }
  if (sort_by === 'revenue_growth' && sort_dir === 'desc') {
    query = query.lt('revenue_growth', 10);
  }

  if (isScoreSort) {
    query = query
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .order('ticker', { ascending: true })
      .range(0, 499);
  } else {
    query = query
      .order(sort_by === 'market_cap' ? 'market_cap_usd' : sort_by, { ascending: sort_dir === 'asc', nullsFirst: false })
      .order('ticker', { ascending: true })
      .range(offset, offset + limit - 1);
  }

  if (search) {
    const q = search.trim().replace(/[%_]/g, '\\$&').replace(/[,()]/g, '');
    if (q) {
      query = query.or(`ticker.ilike.%${q}%,short_name.ilike.%${q}%`);
    }
  }

  if (asset_class) {
    query = applySupabaseAssetClassFilter(query, asset_class, sub_class);
  }
  if (sector) query = query.eq('sector', sector);
  if (min_market_cap !== undefined && min_market_cap !== '' && min_market_cap !== null && Number.isFinite(Number(min_market_cap))) query = query.gte('market_cap_usd', Number(min_market_cap));
  if (max_pe !== undefined && max_pe !== '' && max_pe !== null && Number.isFinite(Number(max_pe))) query = query.lte('pe_ratio', Number(max_pe)).gt('pe_ratio', 0);
  if (min_dividend_yield !== undefined && min_dividend_yield !== '' && min_dividend_yield !== null && Number.isFinite(Number(min_dividend_yield))) {
    const minYieldPct = Number(min_dividend_yield);
    query = query.gte('dividend_yield', minYieldPct).lte('dividend_yield', 50);
  }
  if (min_revenue_growth !== undefined && min_revenue_growth !== '' && min_revenue_growth !== null && Number.isFinite(Number(min_revenue_growth))) query = query.gte('revenue_growth', Number(min_revenue_growth));
  if (min_profit_margins !== undefined && min_profit_margins !== '' && min_profit_margins !== null && Number.isFinite(Number(min_profit_margins))) query = query.gte('profit_margins', Number(min_profit_margins));
  if (max_beta !== undefined && max_beta !== '' && max_beta !== null && Number.isFinite(Number(max_beta))) query = query.lte('beta', Number(max_beta));
  if (min_roe !== undefined && min_roe !== '' && min_roe !== null && Number.isFinite(Number(min_roe))) query = query.gte('return_on_equity', Number(min_roe));

  const { data, error, count } = await query;
  if (error) {
    console.error('api/screener: asset_snapshots query error:', error);
    return NextResponse.json({ error: 'Database query failed' }, { status: 500 });
  }

  // Deduplicate by ticker deterministically
  const dedupedRows = deduplicateAssetRows(data);

  // Price and 52-week range from live quotes. Market cap is always returned in
  // USD: the stored value is in each listing's own currency, which made a
  // ¥500B company read as "$500B".
  const live = await getLiveQuotes(dedupedRows.map((r: any) => r.ticker));
  const uniqueData = dedupedRows.map((r: any) => {
    const q = live.get(r.ticker);
    // With a live quote, trust only its FX-converted cap (null when the
    // currency has no known rate, e.g. RUB) instead of assuming USD.
    const usdCap = q ? (q.marketCapUsd ?? 0) : (Number(r.market_cap) || 0);
    return {
      ...r,
      price: q?.price ?? r.price,
      market_cap: usdCap > 0 ? usdCap : null,
      high_52_week: q?.high52Week ?? r.high_52_week,
      low_52_week: q?.low52Week ?? r.low_52_week,
      price_is_live: Boolean(q),
    };
  });

  // Compute investment scores for each result
  let scored = uniqueData.map((r: any) => {
    const earn_score = Math.min(Math.max((r.revenue_growth || 0) * 100, 0), 40);
    const absBeta = Math.abs(Number(r.beta ?? 1));
    const lose_score = Math.min(40, Math.max(40 - absBeta * 20, 0));
    const exit_score = Math.min(10, Math.max((r.market_cap || 0) / 1e11, 0));
    const value_score = r.pe_ratio && r.pe_ratio > 0 && r.pe_ratio < 30 ? 10 : 0;
    const total_score = Math.min(100, Math.max(0, Math.round(earn_score + lose_score + exit_score + value_score)));
    const growthDisplay = r.revenue_growth != null 
      ? r.revenue_growth > 5 
        ? '>500% rev growth' 
        : `${(r.revenue_growth * 100).toFixed(1)}% rev growth` 
      : '—';
    const normCls = normalizeAssetClass(r.asset_class);
    return {
      ...r,
      asset_class: normCls,
      sub_class: normCls === 'Stocks' ? classifyStockSubClass(r.asset_class, r.ticker) : undefined,
      dividend_yield: normalizeDividendYieldPct(r.dividend_yield, r.dividend_rate, r.price),
      investment_score: Math.round(total_score),
      what_can_earn: growthDisplay,
      what_can_lose: r.beta != null ? `Beta ${Number(r.beta).toFixed(2)} (${r.beta < 1 ? 'Low' : r.beta < 1.5 ? 'Medium' : 'High'} risk)` : '—',
      how_easy_exit: r.market_cap == null ? '—' : r.market_cap > 1e11 ? 'Very Easy' : r.market_cap > 1e10 ? 'Easy' : r.market_cap > 1e9 ? 'Moderate' : 'Hard',
    };
  });

  if (isScoreSort) {
    scored.sort((a: any, b: any) =>
      sort_dir === 'asc'
        ? a.investment_score - b.investment_score
        : b.investment_score - a.investment_score
    );
    scored = scored.slice(offset, offset + limit);
  }

  return NextResponse.json({
    results: scored,
    total: isScoreSort ? uniqueData.length : (count || 0),
    offset,
    limit,
    rawCount: isScoreSort ? scored.length : (data || []).length,
  });
}

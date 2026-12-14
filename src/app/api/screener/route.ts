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
  isPlainLabel,
} from '@/lib/asset-utils';
import { leadingTickers, searchOrFilter, searchPattern } from '@/lib/search-filter';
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
  const limit = Math.min(Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : 50, 200);
  const offset = Math.min(Math.max(Math.floor(Number(body.offset) || 0), 0), 100000);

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

  // Only plain labels are sent to the database; free text goes through
  // searchPattern. Odd strings would otherwise trip Supabase's firewall.
  for (const v of [asset_class, sub_class, sector]) {
    if (v != null && v !== '' && !isPlainLabel(v)) {
      return NextResponse.json({ error: 'Invalid filter' }, { status: 400 });
    }
  }

  const sort_by = SORTABLE_COLUMNS.has(rawSortBy) ? rawSortBy : 'revenue_growth';
  // "Screen score" is computed in the database view (screener_rows), so
  // sorting by it covers every matching row, not a pre-cut sample.
  const isScoreSort = rawSortBy === 'investment_score' || rawSortBy === 'screen_score';

  let query = supabase
    .from('screener_rows')
    .select('id, ticker, short_name, asset_class, sector, industry, price, market_cap:market_cap_usd, pe_ratio, forward_pe, price_to_book, price_to_sales, ev_to_ebitda, dividend_yield, dividend_rate, earnings_growth, revenue_growth, profit_margins, high_52_week, low_52_week, ma_50_day, ma_200_day, beta, return_on_equity, return_on_assets, free_cashflow, screen_score', { count: 'exact' })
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
    // Drop implausible >1000% growth outliers but keep rows with no figure
    // (they sort last); excluding nulls hid every Crypto/ETF/Forex row.
    query = query.or('revenue_growth.is.null,revenue_growth.lt.10');
  }

  if (isScoreSort) {
    query = query
      .order('screen_score', { ascending: sort_dir === 'asc' })
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .order('ticker', { ascending: true })
      .range(offset, offset + limit - 1);
  } else {
    query = query
      .order(sort_by === 'market_cap' ? 'market_cap_usd' : sort_by, { ascending: sort_dir === 'asc', nullsFirst: false })
      .order('ticker', { ascending: true })
      .range(offset, offset + limit - 1);
  }

  if (search) {
    const q = searchPattern(search);
    if (q) {
      query = query.or(searchOrFilter(q, leadingTickers(search), ['ticker', 'short_name']));
    }
  }

  if (asset_class) {
    query = applySupabaseAssetClassFilter(query, asset_class, sub_class);
  }
  // One row per company by default; other exchanges' listings only on request.
  if (body.include_secondary !== true) query = query.eq('listing_type', 'primary');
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
    console.error('api/screener: query error:', String(error.message || '').slice(0, 200));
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

  const scored = uniqueData.map((r: any) => {
    const growthDisplay = r.revenue_growth != null
      ? r.revenue_growth > 5
        ? '>500% rev growth'
        : `${(r.revenue_growth * 100).toFixed(1)}% rev growth`
      : '-';
    const normCls = normalizeAssetClass(r.asset_class);
    return {
      ...r,
      asset_class: normCls,
      sub_class: normCls === 'Stocks' ? classifyStockSubClass(r.asset_class, r.ticker) : undefined,
      dividend_yield: normalizeDividendYieldPct(r.dividend_yield, r.dividend_rate, r.price),
      investment_score: r.screen_score,
      what_can_earn: growthDisplay,
      what_can_lose: r.beta != null ? `Beta ${Number(r.beta).toFixed(2)} (${r.beta < 1 ? 'Low' : r.beta < 1.5 ? 'Medium' : 'High'} risk)` : '-',
      how_easy_exit: r.market_cap == null ? '-' : r.market_cap > 1e11 ? 'Very Easy' : r.market_cap > 1e10 ? 'Easy' : r.market_cap > 1e9 ? 'Moderate' : 'Hard',
    };
  });

  return NextResponse.json({
    results: scored,
    total: count || 0,
    offset,
    limit,
    rawCount: (data || []).length,
    score_note: 'Screen score (0-100): revenue growth up to 40, low beta up to 40, size up to 10, P/E under 30 adds 10. Different from the per-asset risk score.',
  });
}

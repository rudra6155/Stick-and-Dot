import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import {
  assetDisplayName,
  classifyStockSubClass,
  normalizeAssetClass,
  normalizeDividendYieldPct,
  deduplicateAssetRows,
} from '@/lib/asset-utils';

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

const SELECT_COLS = 'id, ticker, short_name, long_name, price, asset_class, sector, market_cap:market_cap_usd, pe_ratio, revenue_growth, dividend_yield, dividend_rate, beta, return_on_equity, profit_margins, high_52_week, low_52_week';

function normalizeSuggestionRows(
  rows: any[] | null | undefined,
  maxCount = 5,
  sortByUsdCap = false
): any[] {
  const deduped = deduplicateAssetRows(rows);
  if (sortByUsdCap) {
    deduped.sort(
      (a, b) =>
        (Number(b.market_cap) || 0) -
        (Number(a.market_cap) || 0)
    );
  }
  return deduped.slice(0, maxCount).map((r) => {
    const normCls = normalizeAssetClass(r.asset_class);
    return {
      ...r,
      short_name: assetDisplayName(r),
      asset_class: normCls,
      sub_class: normCls === 'Stocks' ? classifyStockSubClass(r.asset_class, r.ticker) : undefined,
      dividend_yield: normalizeDividendYieldPct(r.dividend_yield, r.dividend_rate, r.price),
    };
  });
}

export async function GET() {
  try {
    const [
      { data: topPerformersRaw, error: err1 },
      { data: safeBetsRaw, error: err2 },
      { data: discountedRaw, error: err3 },
      { data: trendingCryptoRaw, error: err4 },
    ] = await Promise.all([
      // 1. Top Performers (High revenue growth, liquid non-microcap)
      supabase
        .from('asset_snapshots')
        .select(SELECT_COLS)
        .eq('is_hidden', false)
        .not('ticker', 'like', 'BOND-%')
        .not('ticker', 'like', 'REIT-%')
        .not('ticker', 'like', 'COMM-%')
        .gt('price', 5)
        .lt('revenue_growth', 5.0)
        .gt('revenue_growth', 0.15)
        .gte('market_cap_usd', 500_000_000)
        .order('revenue_growth', { ascending: false, nullsFirst: false })
        .limit(45),

      // 2. Safe Bets (Global mega-caps with sustainable 2%-15% dividend yield & low beta)
      supabase
        .from('asset_snapshots')
        .select(SELECT_COLS)
        .eq('is_hidden', false)
        .not('ticker', 'like', 'BOND-%')
        .not('ticker', 'like', 'REIT-%')
        .not('ticker', 'like', 'COMM-%')
        .gt('price', 1)
        .gte('dividend_yield', 2)
        .lte('dividend_yield', 15)
        .gt('beta', 0)
        .lte('beta', 0.9)
        .gte('market_cap_usd', 10_000_000_000)
        .order('market_cap_usd', { ascending: false, nullsFirst: false })
        .limit(60),

      // 3. Discounted (Attractive P/E, real sustainable ROE < 300%, large cap)
      supabase
        .from('asset_snapshots')
        .select(SELECT_COLS)
        .eq('is_hidden', false)
        .not('ticker', 'like', 'BOND-%')
        .not('ticker', 'like', 'REIT-%')
        .not('ticker', 'like', 'COMM-%')
        .gt('price', 1)
        .gte('pe_ratio', 3)
        .lte('pe_ratio', 16)
        .gt('return_on_equity', 0.15)
        .lte('return_on_equity', 3.0)
        .gte('market_cap_usd', 2_000_000_000)
        .order('return_on_equity', { ascending: false, nullsFirst: false })
        .limit(45),

      // 4. Trending Crypto
      supabase
        .from('asset_snapshots')
        .select(SELECT_COLS)
        .eq('is_hidden', false)
        .in('asset_class', ['Crypto', 'Cryptocurrency'])
        .gt('price', 0)
        .gt('market_cap_usd', 0)
        .order('market_cap_usd', { ascending: false, nullsFirst: false })
        .limit(25),
    ]);

    const errors = [err1, err2, err3, err4].filter(Boolean);
    if (errors.length >= 3) {
      console.warn('Suggestions queries failed:', errors);
      return NextResponse.json(
        { error: 'Temporarily unable to fetch suggestions from market database.' },
        { status: 503, headers: { 'Cache-Control': 'no-store, max-age=0' } }
      );
    }

    // Filter out non-USD local-currency mid-caps (< $500M USD) masquerading above raw threshold
    const usdLiquidFilter = (rows: any[] | null | undefined, minUsdCap: number) =>
      (rows || []).filter(
        (r) => (Number(r.market_cap) || 0) >= minUsdCap
      );

    return NextResponse.json(
      {
        topPerformers: normalizeSuggestionRows(usdLiquidFilter(topPerformersRaw, 500_000_000), 5),
        safeBets: normalizeSuggestionRows(usdLiquidFilter(safeBetsRaw, 5_000_000_000), 5, true),
        discounted: normalizeSuggestionRows(usdLiquidFilter(discountedRaw, 1_000_000_000), 5),
        trendingCrypto: normalizeSuggestionRows(trendingCryptoRaw, 5),
      },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=900, stale-while-revalidate=1800',
        },
      }
    );
  } catch (error: any) {
    console.error('Suggestions API Error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500, headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  }
}

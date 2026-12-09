export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import {
  classifyStockSubClass,
  formatAssetPrice,
  normalizeAssetClass,
  normalizeDividendYieldPct,
  isSyntheticTicker,
  pickCanonicalAssetRow,
  getCurrencySymbol,
} from '@/lib/asset-utils';
import { getLiveQuotes } from '@/lib/live-quotes';

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

const SELECT_COLS = 'ticker, short_name, asset_class, sector, price, market_cap:market_cap_usd, pe_ratio, revenue_growth, dividend_yield, dividend_rate, profit_margins, payout_ratio, return_on_equity, low_52_week, high_52_week, target_mean_price, recommendation_mean';

export async function GET() {
  const [
    { data: dips, error: errDips },
    { data: momentum, error: errMomentum },
    { data: income, error: errIncome },
    { data: undervalued, error: errUndervalued },
    { data: analyst, error: errAnalyst },
  ] = await Promise.all([
    // Dip Buy: profitable growers trading within 10% of 52W low
    supabase.from('asset_snapshots')
      .select(SELECT_COLS)
      .eq('is_hidden', false)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%')
      .gt('revenue_growth', 0.1)
      .lt('revenue_growth', 5.0)
      .gte('market_cap_usd', 500_000_000)
      .gt('profit_margins', 0)
      .not('low_52_week', 'is', null)
      .gt('price', 0)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(120),

    // Momentum: growing companies breaking out near 52W high
    supabase.from('asset_snapshots')
      .select(SELECT_COLS)
      .eq('is_hidden', false)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%')
      .gt('revenue_growth', 0.15)
      .lt('revenue_growth', 5.0)
      .gte('market_cap_usd', 500_000_000)
      .not('high_52_week', 'is', null)
      .gt('price', 0)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(120),

    // Income: sustainable 4%-20% dividend yield with healthy payout ratio
    supabase.from('asset_snapshots')
      .select(SELECT_COLS)
      .eq('is_hidden', false)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%')
      .gte('dividend_yield', 4)
      .lte('dividend_yield', 20)
      .gte('market_cap_usd', 1_000_000_000)
      .gt('payout_ratio', 0)
      .lt('payout_ratio', 0.7)
      .gt('profit_margins', 0)
      .gt('price', 0)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(120),

    // Undervalued: moderate P/E, solid growth, realistic ROE (<300%)
    supabase.from('asset_snapshots')
      .select(SELECT_COLS)
      .eq('is_hidden', false)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%')
      .gte('pe_ratio', 2)
      .lt('pe_ratio', 16)
      .gt('revenue_growth', 0.1)
      .lt('revenue_growth', 5.0)
      .gt('return_on_equity', 0.15)
      .lte('return_on_equity', 3.0)
      .gte('market_cap_usd', 1_000_000_000)
      .gt('price', 0)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(120),

    // Analyst Upside: valid Yahoo rating 1.0..2.49 (excludes 0 unrated rows!)
    supabase.from('asset_snapshots')
      .select(SELECT_COLS)
      .eq('is_hidden', false)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%')
      .gte('recommendation_mean', 1)
      .lt('recommendation_mean', 2.4)
      .gt('target_mean_price', 0)
      .gte('market_cap_usd', 2_000_000_000)
      .gt('price', 1)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(150),
  ]);

  const errors = [errDips, errMomentum, errIncome, errUndervalued, errAnalyst].filter(Boolean);
  if (errors.length > 0) {
    console.error('api/opportunities query errors:', errors);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }

  const grouped = new Map<string, any[]>();
  [...(dips || []), ...(momentum || []), ...(income || []), ...(undervalued || []), ...(analyst || [])].forEach(r => {
    if (!r || !r.ticker || isSyntheticTicker(r.ticker)) return;
    const usdCap = (Number(r.market_cap) || 0);
    if (usdCap > 0 && usdCap < 300_000_000) return;
    const arr = grouped.get(r.ticker);
    if (arr) arr.push(r);
    else grouped.set(r.ticker, [r]);
  });

  const canonical = Array.from(grouped.values())
    .map(rows => pickCanonicalAssetRow(rows))
    .filter((r): r is any => r !== null);

  // Every signal (near 52W low/high, analyst upside) compares against the
  // current price, so it must be a live quote. Rows Yahoo cannot quote right
  // now are left out rather than flagged on a stale snapshot price.
  const live = await getLiveQuotes(canonical.map((r: any) => r.ticker));
  const data = canonical.flatMap((r: any) => {
    const q = live.get(r.ticker);
    if (!q) return [];
    return [{
      ...r,
      price: q.price,
      high_52_week: q.high52Week ?? r.high_52_week,
      low_52_week: q.low52Week ?? r.low_52_week,
      market_cap_usd_live: q.marketCapUsd,
    }];
  });

  const buckets: Record<string, any[]> = {
    dip_buy: [],
    momentum: [],
    income: [],
    undervalued: [],
    analyst_upside: [],
  };

  for (const r of data) {
    const normClass = normalizeAssetClass(r.asset_class);
    // Every row here has a live quote; its cap is null only for currencies
    // without a known USD rate, which must not be mistaken for USD.
    const usdCap = r.market_cap_usd_live ?? 0;
    const normalizedRow = {
      ...r,
      asset_class: normClass,
      sub_class: normClass === 'Stocks' ? classifyStockSubClass(r.asset_class, r.ticker) : undefined,
      dividend_yield: normalizeDividendYieldPct(r.dividend_yield, r.dividend_rate, r.price),
      usd_cap: usdCap,
    };
    const sym = getCurrencySymbol(r.ticker, normalizedRow.asset_class);
    const growthDisplay = r.revenue_growth != null
      ? Math.min(r.revenue_growth * 100, 500).toFixed(1)
      : '0.0';

    if (
      r.price && r.low_52_week &&
      r.price < r.low_52_week * 1.1 &&
      r.revenue_growth > 0.1 &&
      r.revenue_growth < 5.0 &&
      r.profit_margins > 0
    ) {
      buckets.dip_buy.push({
        type: 'dip_buy',
        label: 'Near 52-week low, profitable and growing',
        desc: `Within 10% of its 52-week low, revenue growth ${growthDisplay}%`,
        color: 'emerald',
        ...normalizedRow,
      });
    }

    if (
      r.price && r.high_52_week &&
      r.price >= r.high_52_week * 0.95 &&
      r.revenue_growth > 0.15 &&
      r.revenue_growth < 5.0
    ) {
      buckets.momentum.push({
        type: 'momentum',
        label: 'Near 52-week high, growing revenue',
        desc: `Within 5% of its 52-week high, revenue growth ${growthDisplay}%`,
        color: 'blue',
        ...normalizedRow,
      });
    }

    const normDy = normalizedRow.dividend_yield;
    if (
      normDy != null &&
      normDy >= 4 &&
      normDy <= 20 &&
      r.payout_ratio > 0 &&
      r.payout_ratio < 0.7 &&
      r.profit_margins > 0
    ) {
      buckets.income.push({
        type: 'income',
        label: 'High dividend, payout under 70%',
        desc: `${normDy.toFixed(1)}% yield backed by ${(r.payout_ratio * 100).toFixed(0)}% payout ratio`,
        color: 'amber',
        ...normalizedRow,
      });
    }

    if (
      r.pe_ratio >= 2 && r.pe_ratio < 16 &&
      r.revenue_growth > 0.1 &&
      r.revenue_growth < 5.0 &&
      r.return_on_equity > 0.15 &&
      r.return_on_equity <= 3.0
    ) {
      buckets.undervalued.push({
        type: 'undervalued',
        label: 'Low P/E with growth and high ROE',
        desc: `P/E of ${r.pe_ratio.toFixed(1)} with ${growthDisplay}% growth and ${(r.return_on_equity * 100).toFixed(1)}% ROE`,
        color: 'violet',
        ...normalizedRow,
      });
    }

    if (
      r.target_mean_price && r.price &&
      r.target_mean_price > r.price * 1.2 &&
      r.target_mean_price <= r.price * 3.5 &&
      r.recommendation_mean >= 1 && r.recommendation_mean < 2.4
    ) {
      const targetStr = formatAssetPrice(r.target_mean_price, sym, r.ticker, normalizedRow.asset_class);
      buckets.analyst_upside.push({
        type: 'analyst_upside',
        label: 'Analyst targets above price',
        desc: `Average analyst target ${targetStr}, ${((r.target_mean_price / r.price - 1) * 100).toFixed(0)}% above the stored price`,
        color: 'cyan',
        ...normalizedRow,
      });
    }
  }

  // Sort each bucket by USD market cap & interleave round-robin up to 60 so all 5 signals stay balanced
  Object.values(buckets).forEach(list => {
    list.sort((a, b) => (b.usd_cap || 0) - (a.usd_cap || 0));
  });

  const balanced: any[] = [];
  const bucketLists = Object.values(buckets);
  let idx = 0;
  while (balanced.length < 60 && bucketLists.some(b => idx < b.length)) {
    for (const b of bucketLists) {
      if (idx < b.length && balanced.length < 60) {
        balanced.push(b[idx]);
      }
    }
    idx++;
  }

  const totalMatches = bucketLists.reduce((sum, b) => sum + b.length, 0);

  return NextResponse.json(
    { opportunities: balanced, total: totalMatches },
    {
      headers: {
        'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=1200',
      },
    }
  );
}

export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { getLiveQuotes, type LiveQuote } from '@/lib/live-quotes';
import {
  BENCHMARK_DISPLAY_NAMES,
  CANONICAL_SEARCH_ALIASES,
  assetDisplayName,
  classifyStockSubClass,
  normalizeAssetClass,
  pickCanonicalAssetRow,
  isSyntheticTicker,
  sanitizeSearchTerm,
} from '@/lib/asset-utils';

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

const NON_EQUITY_CLASSES = ['Commodity', 'ETF', 'Mutual Fund', 'Index', 'Forex', 'Bond', 'REIT', 'Crypto', 'Cryptocurrency'];

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const rawQuery = searchParams.get('q') || searchParams.get('search') || '';
  const limit = Math.min(Math.max(Number(searchParams.get('limit')) || 8, 1), 20);

  return handleSearch(rawQuery, limit);
}

export async function POST(req: NextRequest) {
  let body: any = {};
  try {
    body = await req.json();
  } catch {
    // empty body fallback
  }

  const rawQuery = body.q || body.search || '';
  const limit = Math.min(Math.max(Number(body.limit) || 8, 1), 20);

  return handleSearch(rawQuery, limit);
}

async function handleSearch(rawQuery: string, limit: number) {
  const cleanQuery = rawQuery.trim();
  if (!cleanQuery) {
    return NextResponse.json({ query: '', results: [] });
  }

  const upperQuery = cleanQuery.toUpperCase();
  const sanitized = sanitizeSearchTerm(cleanQuery);
  if (!sanitized) {
    return NextResponse.json({ query: cleanQuery, results: [] });
  }

  try {
    const aliasTicker = CANONICAL_SEARCH_ALIASES[upperQuery];
    const SELECT_COLS = 'ticker, short_name, long_name, asset_class, price, market_cap:market_cap_usd, sector, listing_type';

    // 1. Main market-cap-ordered query
    let mainQuery = supabase
      .from('asset_snapshots')
      .select(SELECT_COLS)
      .eq('is_hidden', false)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%');

    if (aliasTicker) {
      mainQuery = mainQuery.or(`ticker.eq.${aliasTicker},ticker.ilike.%${sanitized}%,short_name.ilike.%${sanitized}%`);
    } else {
      mainQuery = mainQuery.or(`ticker.ilike.%${sanitized}%,short_name.ilike.%${sanitized}%`);
    }

    // 2. Parallel non-equity + exact/alias query so Commodities/ETFs/Bonds/Indices/Forex
    // (whose market_cap is null/0) aren't pushed past limit(120) by stocks.
    const exactOrAliasTickers = Array.from(new Set([upperQuery, ...(aliasTicker ? [aliasTicker] : [])]));
    const exactPromise = supabase
      .from('asset_snapshots')
      .select(SELECT_COLS)
      .in('ticker', exactOrAliasTickers)
      .limit(10);

    const nonEquityPromise = supabase
      .from('asset_snapshots')
      .select(SELECT_COLS)
      .eq('is_hidden', false)
      .in('asset_class', NON_EQUITY_CLASSES)
      .not('ticker', 'like', 'BOND-%')
      .not('ticker', 'like', 'REIT-%')
      .not('ticker', 'like', 'COMM-%')
      .or(`ticker.ilike.%${sanitized}%,short_name.ilike.%${sanitized}%`)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(50);

    const [
      { data, error },
      { data: exactData },
      { data: nonEquityData },
    ] = await Promise.all([
      mainQuery
        .order('market_cap_usd', { ascending: false, nullsFirst: false })
        .limit(Math.max(limit * 10, 120)),
      exactPromise,
      nonEquityPromise,
    ]);

    if (error) {
      console.error('Asset search query error:', error);
      return NextResponse.json({ query: cleanQuery, results: [], error: 'Search failed' }, { status: 500 });
    }

    const combinedRaw = [...(exactData || []), ...(nonEquityData || []), ...(data || [])];
    if (combinedRaw.length === 0) {
      return NextResponse.json({ query: cleanQuery, results: [] });
    }

    // Deduplicate duplicate ticker rows deterministically
    const grouped = new Map<string, any[]>();
    for (const row of combinedRaw) {
      if (!row || !row.ticker || isSyntheticTicker(row.ticker)) continue;
      const arr = grouped.get(row.ticker);
      if (arr) arr.push(row);
      else grouped.set(row.ticker, [row]);
    }
    const dedupedRows = Array.from(grouped.values())
      .map(rows => pickCanonicalAssetRow(rows))
      .filter((r): r is any => r !== null);

    const scored = dedupedRows.map((item: any) => {
      let score = 0;
      const t = item.ticker.toUpperCase();
      const displayName = BENCHMARK_DISPLAY_NAMES[t] || assetDisplayName(item);
      const n = displayName.toUpperCase();
      const normCls = normalizeAssetClass(item.asset_class);
      const usdCap = (Number(item.market_cap) || 0);

      if (aliasTicker && t === aliasTicker) score += 1000;
      if (t === upperQuery) score += 500;
      if (t.startsWith(upperQuery)) score += 200;
      if (n.startsWith(upperQuery)) score += 100;
      if (n.includes(upperQuery)) score += 50;
      if (!t.includes('.')) score += 15;

      // Keep major non-equity classes (Commodity/ETF/Index/Bond/REIT/Forex) competitive when market_cap is null
      if (['Commodity', 'Funds', 'Index', 'Bond', 'REIT', 'Forex'].includes(normCls) && !t.endsWith('-USD')) {
        score += 22;
      }
      // A company's primary listing outranks its listings on other exchanges.
      if (item.listing_type === 'secondary' && t !== upperQuery) score -= 40;

      if (usdCap > 0) {
        score += Math.min(Math.log10(usdCap) * 2, 30);
      }

      return { item: { ...item, short_name: displayName }, score };
    });

    scored.sort((a: any, b: any) => b.score - a.score);

    const top = scored.slice(0, limit);
    // Live prices so search matches the asset page; give up after 1.5 s and
    // show the stored price rather than stall the dropdown.
    const live = await Promise.race([
      getLiveQuotes(top.map(({ item }) => item.ticker)).catch(() => new Map<string, LiveQuote>()),
      new Promise<Map<string, LiveQuote>>((resolve) => setTimeout(() => resolve(new Map()), 1500)),
    ]);
    const results = top.map(({ item }) => {
      const normCls = normalizeAssetClass(item.asset_class);
      const q = live.get(item.ticker);
      return {
        ticker: item.ticker,
        short_name: item.short_name || item.ticker,
        asset_class: normCls,
        sub_class: normCls === 'Stocks' ? classifyStockSubClass(item.asset_class, item.ticker) : undefined,
        price: q?.price ?? (item.price ? Number(item.price) : 0),
        price_is_live: Boolean(q),
        market_cap: q?.marketCapUsd ?? (item.market_cap ? Number(item.market_cap) : null),
        sector: item.sector || null,
      };
    });

    return NextResponse.json(
      { query: cleanQuery, results },
      {
        headers: {
          'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300',
        },
      }
    );
  } catch (err: any) {
    console.error('handleSearch caught error:', err);
    return NextResponse.json({ query: cleanQuery, results: [], error: 'Search service unavailable' }, { status: 500 });
  }
}

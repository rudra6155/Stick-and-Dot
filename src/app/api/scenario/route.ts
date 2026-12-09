export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { getLiveQuotes } from '@/lib/live-quotes';
import {
  applySupabaseAssetClassFilter,
  classifyStockSubClass,
  normalizeAssetClass,
  normalizeDividendYieldPct,
  toPortfolioModelClass,
  deduplicateAssetRows,
} from '@/lib/asset-utils';

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

interface ScenarioQuerySpec {
  label: string;
  filters: Record<string, any>;
  sort_by: string;
  sort_dir?: string;
  limit: number;
  anchorTickers?: string[];
  minUsdCap?: number;
}

const SCENARIOS: Record<string, {
  description: string;
  logic: string;
  queries: ScenarioQuerySpec[];
}> = {
  us_china_tension: {
    description: "US-China tensions rising — rotate to domestic US, gold, defense",
    logic: "In US-China tension scenarios, defense contractors and domestic manufacturers outperform. Gold acts as a safe haven. Avoid tech with heavy China exposure.",
    queries: [
      {
        label: "Defense & Industrials",
        filters: { asset_class: "Stock", sector: "Industrials" },
        sort_by: "revenue_growth",
        limit: 12,
        anchorTickers: ["LMT", "RTX", "NOC", "GD", "LHX", "BA", "GE"],
        minUsdCap: 1_000_000_000,
      },
      {
        label: "Defense & Safe Haven ETFs",
        filters: { asset_class: "ETF" },
        sort_by: "market_cap",
        limit: 12,
        anchorTickers: ["ITA", "PPA", "XAR", "GLD", "IAU", "SLV", "SHY"],
      },
      {
        label: "Precious Metals & Commodities",
        filters: { asset_class: "Commodity" },
        sort_by: "market_cap",
        limit: 10,
        anchorTickers: ["GC=F", "SI=F", "CL=F", "HG=F", "NG=F", "PL=F"],
      },
    ],
  },
  inflation_high: {
    description: "High inflation — commodities, REITs, dividend stocks outperform",
    logic: "High inflation erodes cash. Hard assets like commodities and real estate historically preserve value. Dividend stocks provide income above inflation.",
    queries: [
      {
        label: "Hard Asset Commodities",
        filters: { asset_class: "Commodity" },
        sort_by: "market_cap",
        limit: 10,
        anchorTickers: ["GC=F", "SI=F", "CL=F", "NG=F", "HG=F", "ZC=F", "ZW=F"],
      },
      {
        label: "REITs & Real Assets",
        filters: { asset_class: "REIT" },
        sort_by: "dividend_yield",
        limit: 12,
        anchorTickers: ["PLD", "AMT", "EQIX", "O", "SPG", "PSA", "WELL"],
      },
      {
        label: "High Dividend Stocks",
        filters: { asset_class: "Stock" },
        sort_by: "dividend_yield",
        limit: 12,
        anchorTickers: ["XOM", "CVX", "JNJ", "PG", "KO", "PEP", "ABBV"],
        minUsdCap: 10_000_000_000,
      },
    ],
  },
  rate_hike: {
    description: "Rate hike cycle — financials gain, growth stocks drop",
    logic: "Rising rates boost bank net-interest margins. Avoid stretched high-PE multiples — focus on cash-generative banks, short-duration bills, and profitable value stocks.",
    queries: [
      {
        label: "Financial Services",
        filters: { asset_class: "Stock", sector: "Financial Services" },
        sort_by: "return_on_equity",
        limit: 12,
        anchorTickers: ["JPM", "BAC", "WFC", "GS", "MS", "V", "MA", "BRK-B"],
        minUsdCap: 5_000_000_000,
      },
      {
        label: "Short Duration Bonds",
        filters: { asset_class: "Bond" },
        sort_by: "dividend_yield",
        limit: 12,
        anchorTickers: ["SGOV", "BIL", "SHV", "SHY", "BSV", "VGSH"],
      },
      {
        label: "Value Stocks",
        filters: { asset_class: "Stock" },
        sort_by: "pe_ratio",
        sort_dir: "asc",
        limit: 12,
        minUsdCap: 5_000_000_000,
      },
    ],
  },
  recession_fear: {
    description: "Recession fears — defensive sectors, bonds, gold",
    logic: "Recessions hit cyclical earnings hard. Consumer staples, healthcare, and utilities hold up because demand is inelastic, while sovereign bonds and gold act as flight-to-safety buffers.",
    queries: [
      {
        label: "Defensive Consumer & Utilities",
        filters: { asset_class: "Stock", sector: "Consumer Defensive" },
        sort_by: "dividend_yield",
        limit: 12,
        anchorTickers: ["WMT", "COST", "PG", "KO", "PEP", "CL"],
        minUsdCap: 5_000_000_000,
      },
      {
        label: "Treasury & Fixed Income",
        filters: { asset_class: "Bond" },
        sort_by: "dividend_yield",
        limit: 12,
        anchorTickers: ["TLT", "IEF", "SHY", "AGG", "BND"],
      },
      {
        label: "Safe Haven Commodities",
        filters: { asset_class: "Commodity" },
        sort_by: "market_cap",
        limit: 10,
        anchorTickers: ["GC=F", "SI=F", "PL=F", "PA=F"],
      },
      {
        label: "Healthcare Leaders",
        filters: { asset_class: "Stock", sector: "Healthcare" },
        sort_by: "profit_margins",
        limit: 12,
        anchorTickers: ["UNH", "LLY", "JNJ", "ABBV", "MRK", "TMO"],
        minUsdCap: 5_000_000_000,
      },
    ],
  },
  ai_boom: {
    description: "AI boom — semiconductors, cloud, data infrastructure",
    logic: "AI capex flows into accelerators, memory, optical networking, and hyperscale cloud infrastructure where mega-cap earnings and revenue scale together.",
    queries: [
      {
        label: "Technology Leaders",
        filters: { asset_class: "Stock", sector: "Technology" },
        sort_by: "revenue_growth",
        limit: 12,
        anchorTickers: ["NVDA", "MSFT", "AVGO", "AMD", "AAPL", "ORCL", "ANET"],
        minUsdCap: 5_000_000_000,
      },
      {
        label: "Semiconductor & Tech ETFs",
        filters: { asset_class: "ETF" },
        sort_by: "market_cap",
        limit: 12,
        anchorTickers: ["SMH", "SOXX", "QQQ", "XLK", "VGT", "FTXL", "IGV"],
      },
      {
        label: "International AI & Foundry",
        filters: { asset_class: "International" },
        sort_by: "revenue_growth",
        limit: 12,
        anchorTickers: ["TSM", "2330.TW", "ASML", "SAP.DE", "6857.T", "005930.KS"],
        minUsdCap: 2_000_000_000,
      },
    ],
  },
  india_growth: {
    description: "India growth story — Indian equities, infrastructure, banking",
    logic: "India combines structural GDP expansion with rapid digital payments, domestic manufacturing capex, and deepening financial penetration across NSE blue chips.",
    queries: [
      {
        label: "Indian Flagship Equities",
        filters: { asset_class: "Indian Stock" },
        sort_by: "revenue_growth",
        limit: 12,
        anchorTickers: ["RELIANCE.NS", "TCS.NS", "INFY.NS", "BHARTIARTL.NS", "LT.NS", "ITC.NS", "SUNPHARMA.NS"],
      },
      {
        label: "Indian Banking & Financials",
        filters: { asset_class: "Indian Stock", sector: "Financial Services" },
        sort_by: "return_on_equity",
        limit: 10,
        anchorTickers: ["HDFCBANK.NS", "ICICIBANK.NS", "SBIN.NS", "KOTAKBANK.NS", "AXISBANK.NS", "BAJFINANCE.NS"],
      },
      {
        label: "India & Emerging Market ETFs",
        filters: { asset_class: "ETF" },
        sort_by: "market_cap",
        limit: 10,
        anchorTickers: ["INDA", "INDY", "EPI", "NFTY", "EEM", "VWO"],
      },
    ],
  },
};

const SELECT_COLS = 'ticker, short_name, price, revenue_growth, dividend_yield, dividend_rate, market_cap:market_cap_usd, beta, asset_class, sector';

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
  const { scenario_key, user_holdings } = body;
  const scenario = (typeof scenario_key === 'string' && Object.prototype.hasOwnProperty.call(SCENARIOS, scenario_key))
    ? SCENARIOS[scenario_key as keyof typeof SCENARIOS]
    : null;
  if (!scenario) return NextResponse.json({ error: 'Unknown scenario' }, { status: 400 });

  const recommendedClasses = new Set<string>();

  const groupedResults = await Promise.all(
    scenario.queries.map(async (q) => {
      if (q.filters.asset_class) recommendedClasses.add(toPortfolioModelClass(q.filters.asset_class));

      // 1. Curated anchor query (only present on benchmark-focused groups)
      const anchorPromise = q.anchorTickers && q.anchorTickers.length > 0
        ? supabase
            .from('asset_snapshots')
            .select(SELECT_COLS)
            .in('ticker', q.anchorTickers)
            .eq('is_hidden', false)
            .gt('price', 0)
        : Promise.resolve({ data: [] as any[], error: null });

      // 2. Dynamic screener discovery query
      let query = supabase
        .from('asset_snapshots')
        .select(SELECT_COLS)
        .eq('is_hidden', false)
        .not('ticker', 'like', 'BOND-%')
        .not('ticker', 'like', 'REIT-%')
        .not('ticker', 'like', 'COMM-%')
        .gt('price', 0);

      if (q.filters.asset_class === 'Commodity') {
        // Prefer real commodities/futures (=F) over misclassified foreign equity tickers
        query = query.like('ticker', '%=F');
      }
      if (q.sort_by === 'dividend_yield') {
        query = query.or('dividend_yield.is.null,dividend_yield.lte.35');
      }
      if (q.sort_by === 'revenue_growth') {
        query = query.lt('revenue_growth', 5.0).gt('revenue_growth', -0.9);
      }
      if (q.sort_by === 'pe_ratio' && q.sort_dir === 'asc') {
        query = query.gte('pe_ratio', 3).gte('market_cap_usd', 1_000_000_000);
      }
      if (q.minUsdCap && ['Stock', 'US Stock', 'ETF', 'REIT'].includes(q.filters.asset_class)) {
        query = query.gte('market_cap_usd', q.minUsdCap);
      }

      query = query
        .order(q.sort_by === 'market_cap' ? 'market_cap_usd' : q.sort_by, { ascending: q.sort_dir === 'asc', nullsFirst: false })
        .order('ticker', { ascending: true })
        .limit(q.limit * 4);

      if (q.filters.asset_class) {
        query = applySupabaseAssetClassFilter(query, q.filters.asset_class);
      }
      if (q.filters.sector) query = query.eq('sector', q.filters.sector);

      const [{ data: anchorRows }, { data: dynRows, error: queryError }] = await Promise.all([
        anchorPromise,
        query,
      ]);

      if (queryError) {
        console.error(`api/scenario query error (${q.label}):`, queryError);
      }

      // Preserve anchor order first, then append qualifying discovered names
      const anchorOrder = new Map<string, number>();
      (q.anchorTickers || []).forEach((t, idx) => anchorOrder.set(t, idx));
      const sortedAnchors = deduplicateAssetRows(anchorRows || []).sort(
        (a, b) => (anchorOrder.get(a.ticker) ?? 999) - (anchorOrder.get(b.ticker) ?? 999)
      );

      const minCap = q.minUsdCap ?? 300_000_000;
      const needsUsdCapFilter = ['Stock', 'US Stock', 'ETF', 'REIT', 'International'].includes(q.filters.asset_class);
      const filteredDyn = (dynRows || []).filter((row: any) => {
        if (!needsUsdCapFilter) return true;
        if (row.market_cap == null) return true;
        return (Number(row.market_cap) || 0) >= minCap;
      });

      const merged = deduplicateAssetRows([...sortedAnchors, ...filteredDyn], q.limit).map((a: any) => {
        const normCls = normalizeAssetClass(a.asset_class);
        return {
          ...a,
          asset_class: normCls,
          sub_class: normCls === 'Stocks' ? classifyStockSubClass(a.asset_class, a.ticker) : undefined,
          dividend_yield: normalizeDividendYieldPct(a.dividend_yield, a.dividend_rate, a.price),
        };
      });

      return { label: q.label, assets: merged };
    })
  );

  // Live prices (major units) for everything shown; stored price only as fallback.
  const live = await getLiveQuotes(Array.from(new Set(groupedResults.flatMap((g) => g.assets.map((a: any) => a.ticker))))).catch(() => new Map());
  for (const g of groupedResults) {
    g.assets = g.assets.map((a: any) => {
      const q = live.get(a.ticker);
      return q ? { ...a, price: q.price, market_cap: q.marketCapUsd ?? a.market_cap, price_is_live: true } : { ...a, price_is_live: false };
    });
  }

  let alignment = undefined;

  if (user_holdings) {
    if (!Array.isArray(user_holdings)) {
      return NextResponse.json({ error: 'user_holdings must be an array' }, { status: 400 });
    }
    const holdings = new Set(user_holdings.map((c: unknown) => toPortfolioModelClass(c)));
    const wellAligned = Array.from(holdings).filter(c => recommendedClasses.has(c));
    const considerAdding = Array.from(recommendedClasses).filter(c => !holdings.has(c));
    const considerReducing = Array.from(holdings).filter(c => !recommendedClasses.has(c));

    alignment = {
      wellAligned,
      considerAdding,
      considerReducing,
      recommendedClasses: Array.from(recommendedClasses),
      coveragePct: recommendedClasses.size > 0
        ? Math.round((wellAligned.length / recommendedClasses.size) * 100)
        : 0,
    };
  }

  return NextResponse.json({
    scenario: scenario_key,
    description: scenario.description,
    logic: scenario.logic,
    groups: groupedResults,
    alignment,
  });
}

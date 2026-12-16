"use server";
import { DEFAULT_ASSET_CLASS_COUNTS } from "@/lib/constants";
import { getSupabaseUrl, getSupabasePublishableKey, getSupabaseServiceKey } from "@/lib/supabase-config";
import {
  applySupabaseAssetClassFilter,
  classifyStockSubClass,
  assetDisplayName,
  inferFundSubClassFilter,
  normalizeAssetClass,
  inferCurrency,
  normalizeDividendYieldPct,
  pickCanonicalAssetRow,
  isSyntheticTicker,
} from "@/lib/asset-utils";
import { leadingTickers, searchOrFilter, searchPattern } from "@/lib/search-filter";
import { createClient } from "@supabase/supabase-js";
import { unstable_cache } from "next/cache";
import { getLiveQuotes } from "@/lib/live-quotes";
import { getDailyClosesMany, daysAgo } from "@/lib/yahoo-history";

// Service-role client — used for ALL server-side queries in this file.
// Uses centralized config that is immune to Vercel-Supabase integration
// injecting dead/rotated keys.
const supabaseUrl = getSupabaseUrl();
const supabaseServiceKey = getSupabaseServiceKey();
const supabasePubKey = getSupabasePublishableKey();

// Primary admin client (uses service role key if present, otherwise publishable key)
const supabaseAdmin = createClient(
  supabaseUrl,
  supabaseServiceKey || supabasePubKey,
  { auth: { persistSession: false } }
);

// Fallback public client (always has valid read access to asset_snapshots)
const supabasePub = createClient(
  supabaseUrl,
  supabasePubKey,
  { auth: { persistSession: false } }
);

// Alias for readability — all queries default to admin client with public fallback
const supabase = supabaseAdmin;


export type Asset = {
  id: string;
  name: string;
  symbol: string;
  assetClass: string;
  subClass?: 'US' | 'Indian' | 'International' | 'ETF' | 'Mutual Fund';
  /** 'secondary' = another exchange's listing of a company or fund listed elsewhere. */
  listingType?: 'primary' | 'secondary';
  /** For a secondary listing, the primary listing's ticker. */
  canonicalTicker?: string | null;
  price: number;
  open: number;
  dayHigh: number;
  dayLow: number;
  volume: number;
  avgVolume: number;
  marketCap: number;
  peRatio: number | null;
  forwardPe: number | null;
  priceToBook: number | null;
  priceToSales: number | null;
  evToEbitda: number | null;
  dividendYield: number | null;
  earningsGrowth: number | null;
  revenueGrowth: number | null;
  profitMargins: number | null;
  high52Week: number;
  low52Week: number;
  ma50Day: number;
  ma200Day: number;
  beta: number | null;
  history: number[];
  change: string;
  isUp: boolean;
  sector: string;
  industry: string;
  country: string;
  exchange: string;
  shortName: string;
  longName: string;
  previousClose: number;
  enterpriseValue: number;
  pegRatio: number | null;
  dividendRate: number | null;
  payoutRatio: number | null;
  fiveYearAvgDividendYield: number | null;
  grossMargins: number | null;
  operatingMargins: number | null;
  returnOnEquity: number | null;
  returnOnAssets: number | null;
  totalRevenue: number;
  ebitda: number;
  totalDebt: number;
  freeCashflow: number;
  allTimeHigh: number;
  allTimeLow: number;
  sharesOutstanding: number;
  floatShares: number;
  sharesShort: number;
  heldPercentInsiders: number;
  heldPercentInstitutions: number;
  recommendationMean: number;
  targetMeanPrice: number;
  targetHighPrice: number;
  trailingEps: number;
  forwardEps: number;
  currency: string;
  website: string;
  longBusinessSummary: string;
  fetchedAt?: string | null;

  // FMP additional fields
  netIncome: number;
  operatingCashflow: number;
  capex: number;
  bookValuePerShare: number;
  revenuePerShare: number;
  debtToEquity: number;
  currentRatio: number;
  quickRatio: number;
  cashAndEquivalents: number;
  targetLowPrice: number;
  analystCount: number;

  // CoinGecko crypto fields
  marketCapRank: number;
  priceChange24h: number;
  priceChangePct24h: number;
  priceChange7d: number;
  priceChange30d: number;
  priceChange1y: number;
  high24h: number;
  low24h: number;
  ath: number;
  atl: number;
  circulatingSupply: number;
  totalSupply: number;
  maxSupply: number;
  fullyDilutedValuation: number;
  developerScore: number;
  communityScore: number;
  liquidityScore: number;
  sentimentVotesUpPct: number;
  sentimentVotesDownPct: number;
  communityTwitterFollowers: number;
  communityRedditSubscribers: number;
};

const mapRowToAsset = (row: any) => {
  const normClass = normalizeAssetClass(row.asset_class);
  return {
  id: `trad_${row.id || row.ticker}`,
  name: assetDisplayName(row),
  symbol: row.ticker,
  assetClass: normClass,
  subClass: normClass === 'Stocks'
    ? classifyStockSubClass(row.asset_class, row.ticker)
    : normClass === 'Funds'
      ? (inferFundSubClassFilter(row.asset_class) === 'Mutual Fund' ? 'Mutual Fund' as const : 'ETF' as const)
      : undefined,
  listingType: row.listing_type === 'secondary' ? 'secondary' as const : 'primary' as const,
  canonicalTicker: row.canonical_ticker ?? null,
  price: row.price || 0,
  open: row.open || 0,
  dayHigh: row.day_high || 0,
  dayLow: row.day_low || 0,
  volume: row.volume || 0,
  avgVolume: row.avg_volume || 0,
  marketCap: row.market_cap_usd ?? 0,
  peRatio: row.pe_ratio ?? null,
  forwardPe: row.forward_pe ?? null,
  priceToBook: row.price_to_book ?? null,
  priceToSales: row.price_to_sales ?? null,
  evToEbitda: row.ev_to_ebitda ?? null,
  dividendYield: normalizeDividendYieldPct(row.dividend_yield, row.dividend_rate, row.price),
  earningsGrowth: row.earnings_growth ?? null,
  revenueGrowth: row.revenue_growth ?? null,
  profitMargins: row.profit_margins ?? null,
  high52Week: row.high_52_week || 0,
  low52Week: row.low_52_week || 0,
  ma50Day: row.ma_50_day || 0,
  ma200Day: row.ma_200_day || 0,
  beta: row.beta ?? null,
  history: [],
  change: "0.00%",
  isUp: true,
  sector: row.sector || '',
  industry: row.industry || '',
  country: row.country || '',
  exchange: row.exchange || '',
  shortName: row.short_name || '',
  longName: row.long_name || '',
  previousClose: row.previous_close || 0,
  enterpriseValue: row.enterprise_value || 0,
  pegRatio: row.peg_ratio ?? null,
  dividendRate: row.dividend_rate ?? null,
  payoutRatio: row.payout_ratio ?? null,
  fiveYearAvgDividendYield: row.five_year_avg_dividend_yield ?? null,
  grossMargins: row.gross_margins ?? null,
  operatingMargins: row.operating_margins ?? null,
  returnOnEquity: row.return_on_equity ?? null,
  returnOnAssets: row.return_on_assets ?? null,
  totalRevenue: row.total_revenue || 0,
  ebitda: row.ebitda || 0,
  totalDebt: row.total_debt || 0,
  freeCashflow: row.free_cashflow || 0,
  allTimeHigh: row.all_time_high || 0,
  allTimeLow: row.all_time_low || 0,
  sharesOutstanding: row.shares_outstanding || 0,
  floatShares: row.float_shares || 0,
  sharesShort: row.shares_short || 0,
  heldPercentInsiders: row.held_percent_insiders ?? null,
  heldPercentInstitutions: row.held_percent_institutions ?? null,
  recommendationMean: row.recommendation_mean ?? null,
  targetMeanPrice: row.target_mean_price ?? null,
  targetHighPrice: row.target_high_price ?? null,
  trailingEps: row.trailing_eps ?? null,
  forwardEps: row.forward_eps ?? null,
  currency: row.currency || inferCurrency(row.ticker, row.asset_class),
  website: row.website || '',
  longBusinessSummary: row.long_business_summary || '',
  fetchedAt: row.fetched_at || null,

  // FMP additional fields
  netIncome: row.net_income || 0,
  operatingCashflow: row.operating_cashflow || 0,
  capex: row.capex || 0,
  bookValuePerShare: row.book_value_per_share || 0,
  revenuePerShare: row.revenue_per_share || 0,
  debtToEquity: row.debt_to_equity || 0,
  currentRatio: row.current_ratio || 0,
  quickRatio: row.quick_ratio || 0,
  cashAndEquivalents: row.cash_and_equivalents || 0,
  targetLowPrice: row.target_low_price || 0,
  analystCount: row.analyst_count || 0,

  // CoinGecko crypto fields
  marketCapRank: row.market_cap_rank || 0,
  priceChange24h: row.price_change_24h || 0,
  priceChangePct24h: row.price_change_pct_24h || 0,
  priceChange7d: row.price_change_7d || 0,
  priceChange30d: row.price_change_30d || 0,
  priceChange1y: row.price_change_1y || 0,
  high24h: row.high_24h || 0,
  low24h: row.low_24h || 0,
  ath: row.ath || 0,
  atl: row.atl || 0,
  circulatingSupply: row.circulating_supply || 0,
  totalSupply: row.total_supply || 0,
  maxSupply: row.max_supply || 0,
  fullyDilutedValuation: row.fully_diluted_valuation || 0,
  developerScore: row.developer_score || 0,
  communityScore: row.community_score || 0,
  liquidityScore: row.liquidity_score || 0,
  sentimentVotesUpPct: row.sentiment_votes_up_pct || 0,
  sentimentVotesDownPct: row.sentiment_votes_down_pct || 0,
  communityTwitterFollowers: row.community_twitter_followers || 0,
  communityRedditSubscribers: row.community_reddit_subscribers || 0,
  };
};

export async function fetchAssetsByTickers(rawTickers: string[]): Promise<Asset[]> {
  if (!Array.isArray(rawTickers) || rawTickers.length === 0) return [];
  // Server actions are public endpoints: bound the input.
  const tickers = Array.from(new Set(rawTickers.filter((t) => typeof t === 'string' && t.length > 0 && t.length <= 32))).slice(0, 200);
  if (tickers.length === 0) return [];

  let data: any[] | null = null;
  const { data: adminData, error: adminErr } = await supabaseAdmin
    .from('asset_snapshots')
    .select('*')
    .in('ticker', tickers);

  if (!adminErr && adminData && adminData.length > 0) {
    data = adminData;
  } else {
    if (adminErr) console.warn('fetchAssetsByTickers admin query error, trying pub client:', adminErr.message);
    const { data: pubData, error: pubErr } = await supabasePub
      .from('asset_snapshots')
      .select('*')
      .in('ticker', tickers);
    if (!pubErr && pubData) {
      data = pubData;
    } else if (pubErr) {
      console.error('fetchAssetsByTickers pub query failed:', pubErr.message);
    }
  }

  // Group by ticker and resolve deterministically to canonical row
  const grouped = new Map<string, any[]>();
  for (const row of data || []) {
    if (!row || !row.ticker || isSyntheticTicker(row.ticker)) continue;
    const list = grouped.get(row.ticker);
    if (list) list.push(row);
    else grouped.set(row.ticker, [row]);
  }
  const canonicalRows: any[] = [];
  for (const rows of grouped.values()) {
    const picked = pickCanonicalAssetRow(rows);
    if (picked) canonicalRows.push(picked);
  }

  const mappedAssets: Asset[] = canonicalRows.map(mapRowToAsset);
  await enrichAssetsWithHistory(mappedAssets).catch(() => {});
  return mappedAssets;
}

const MAJOR_INDEX_TICKERS = [
  '^GSPC', '^DJI', '^IXIC', '^NDX', '^RUT', '^VIX', '^NSEI',
  '^BSESN', '^FTSE', '^GDAXI', '^FCHI', '^N225', '^HSI', '^STOXX50E',
];
const MAJOR_INDEX_SET = new Set(MAJOR_INDEX_TICKERS);

export async function fetchAssetsPaginated(params: {
  limit: number;
  offset: number;
  searchQuery: string;
  activeClass: string;
  activeSubClass?: string;
  activeSector: string;
  sortBy: string;
  sortDir?: 'asc' | 'desc';
}): Promise<{ assets: Asset[]; totalCount: number; error?: string }> {
  try {
    const safeLimit = Math.min(Math.max(Number.isFinite(Number(params.limit)) ? Number(params.limit) : 40, 1), 100);
    const safeOffset = Math.max(Number.isFinite(Number(params.offset)) ? Number(params.offset) : 0, 0);
    const hasSearch = typeof params.searchQuery === 'string' && params.searchQuery.trim() !== '';
    const cleanSearch = hasSearch ? searchPattern(params.searchQuery) : '';
    const isDefaultIndexBrowse =
      params.activeClass === 'Index' && !cleanSearch && (params.sortBy === 'Market Cap' || !params.sortBy);
    const SELECT_FIELDS = 'id, ticker, asset_class, short_name, long_name, price, market_cap, pe_ratio, forward_pe, peg_ratio, price_to_book, price_to_sales, ev_to_ebitda, dividend_yield, dividend_rate, payout_ratio, earnings_growth, revenue_growth, profit_margins, gross_margins, operating_margins, return_on_equity, return_on_assets, total_revenue, ebitda, total_debt, free_cashflow, high_52_week, low_52_week, ma_50_day, ma_200_day, beta, recommendation_mean, target_mean_price, trailing_eps, forward_eps, held_percent_insiders, held_percent_institutions, sector, industry, country, fetched_at, coin_id, currency, market_cap_usd, listing_type, canonical_ticker, exchange';

    // Rows shown ahead of the sorted list: the headline indices when browsing, and the
    // asset a search most likely means ("google" -> GOOGL, "V" -> Visa).
    const leadTickers = hasSearch ? leadingTickers(params.searchQuery) : [];
    const pinned = isDefaultIndexBrowse
      ? MAJOR_INDEX_TICKERS
      : (params.sortBy === 'Market Cap' || !params.sortBy) && params.sortDir !== 'asc' ? leadTickers : [];

    // browse_rows = visible asset_snapshots plus sort keys comparable across currencies.
    const baseQuery = (client: any) => {
      let q = client
        .from('browse_rows')
        .select(SELECT_FIELDS, { count: 'exact' });

      if (params.activeClass !== 'All') {
        q = applySupabaseAssetClassFilter(q, params.activeClass, params.activeSubClass);
      }
      if (normalizeAssetClass(params.activeClass) === 'Stocks' && params.activeClass !== 'All' && params.activeSector !== 'All Sectors') {
        q = q.eq('sector', params.activeSector);
      }

      // Filter out synthetic seed mock tickers from Sept 25
      q = q
        .not('ticker', 'like', 'BOND-%')
        .not('ticker', 'like', 'REIT-%')
        .not('ticker', 'like', 'COMM-%');

      if (cleanSearch) {
        q = q.or(searchOrFilter(cleanSearch, leadTickers));
      }
      return q;
    };

    const buildQuery = (client: any, customStart: number, customLimit: number) => {
      let q = baseQuery(client);
      if (pinned.length > 0) {
        q = q.not('ticker', 'in', `(${pinned.map(t => `"${t}"`).join(',')})`);
      }

      const sortMap: Record<string, string> = {
        'Market Cap': 'market_cap_usd',
        // Index levels and exchange rates are not prices: ranked only among themselves.
        'Price': ['Index', 'Forex'].includes(normalizeAssetClass(params.activeClass)) ? 'price' : 'sort_price_usd',
        'Revenue Growth': 'sort_rev_growth',
        'P/E': 'sort_pe',
        'Div Yield': 'sort_div_yield',
        'Near 52W High': 'sort_near_high',
        'Beta': 'sort_beta'
      };
      const sortCol = sortMap[params.sortBy] ?? 'market_cap_usd';
      // Primary listings first; other exchanges' listings of the same company follow.
      q = q.order('listing_type', { ascending: true });
      q = q.order(sortCol, { ascending: params.sortDir === 'asc', nullsFirst: false });
      if (sortCol !== 'market_cap_usd') q = q.order('market_cap_usd', { ascending: false, nullsFirst: false });
      q = q.order('ticker', { ascending: true });
      q = q.range(customStart, customStart + customLimit - 1);
      return q;
    };

    if (hasSearch && !cleanSearch) {
      return { assets: [], totalCount: 0 };
    }

    let data: any[] | null = null;
    let count: number | null = null;

    if (pinned.length > 0) {
      // First page: both queries at once, since the rows needed are known in advance.
      const firstPage = safeOffset === 0 ? buildQuery(supabaseAdmin, 0, safeLimit) : null;
      const [majorRes, firstRes] = await Promise.all([baseQuery(supabaseAdmin).in('ticker', pinned), firstPage]);
      const majorRows = (majorRes.data || [])
        .filter((r: any, idx: number, arr: any[]) => arr.findIndex(x => x.ticker === r.ticker) === idx)
        .sort((a: any, b: any) => {
          const ia = pinned.indexOf(a.ticker);
          const ib = pinned.indexOf(b.ticker);
          return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
        });
      const majorCount = majorRows.length;
      const majorSlice = safeOffset < majorCount ? majorRows.slice(safeOffset, safeOffset + safeLimit) : [];
      const remainingNeed = safeLimit - majorSlice.length;
      const nonMajorStart = Math.max(0, safeOffset - majorCount);

      if (remainingNeed > 0) {
        const { data: adminData, count: adminCount, error: adminErr } = firstRes ?? (await buildQuery(supabaseAdmin, nonMajorStart, remainingNeed));
        if (!adminErr && adminData) {
          data = [...majorSlice, ...adminData.slice(0, remainingNeed)];
          count = (adminCount ?? 0) + majorCount;
        } else {
          const { data: pubData, count: pubCount, error: pubErr } = await buildQuery(supabasePub, nonMajorStart, remainingNeed);
          if (pubErr) throw new Error(pubErr.message);
          data = [...majorSlice, ...(pubData || [])];
          count = (pubCount ?? 0) + majorCount;
        }
      } else {
        const { count: nonMajorCount } = await buildQuery(supabaseAdmin, 0, 1);
        data = majorSlice;
        count = (nonMajorCount ?? 0) + majorCount;
      }
    } else {
      // First attempt: admin client
      const { data: adminData, count: adminCount, error: adminErr } = await buildQuery(supabaseAdmin, safeOffset, safeLimit);
      if (!adminErr && adminData) {
        data = adminData;
        count = adminCount;
      } else {
        if (adminErr) console.warn('fetchAssetsPaginated admin query error, falling back to public client:', adminErr.message);
        // Fallback: public client
        const { data: pubData, count: pubCount, error: pubErr } = await buildQuery(supabasePub, safeOffset, safeLimit);
        if (!pubErr && pubData) {
          data = pubData;
          count = pubCount;
        } else {
          throw new Error(pubErr?.message || 'no data');
        }
      }
    }

    // Deduplicate duplicate ticker rows while preserving SQL sort order
    const seenPageTickers = new Set<string>();
    const dedupedRows: any[] = [];
    for (const r of data || []) {
      if (!r || !r.ticker || seenPageTickers.has(r.ticker)) continue;
      if (isDefaultIndexBrowse && safeOffset >= MAJOR_INDEX_SET.size && MAJOR_INDEX_SET.has(r.ticker)) continue;
      seenPageTickers.add(r.ticker);
      dedupedRows.push(r);
    }
    const mappedAssets: Asset[] = dedupedRows.map(mapRowToAsset);

    // Bounded sparkline history enrichment
    await enrichAssetsWithHistory(mappedAssets).catch((err) =>
      console.error('enrichAssetsWithHistory error:', err)
    );

    return {
      assets: mappedAssets,
      totalCount: count ?? mappedAssets.length
    };
  } catch (err: any) {
    // Reported, not returned as an empty list: "No assets found" would be untrue.
    console.error('fetchAssetsPaginated caught error:', err?.message || err);
    return { assets: [], totalCount: 0, error: 'The asset list could not be loaded. Please try again.' };
  }
}

export async function fetchAssetClassCounts(): Promise<Record<string, number>> {
  try {
    return await unstable_cache(
      async () => {
        const nonStockClasses = ['Crypto', 'REIT', 'Commodity', 'Bond', 'Forex', 'Index'];
        const counts: Record<string, number> = { All: 0 };

        const baseCountQuery = (applyFilter: (q: any) => any) =>
          applyFilter(
            supabase
              .from('asset_snapshots')
              .select('*', { count: 'exact', head: true })
              .eq('is_hidden', false)
              .not('ticker', 'like', 'BOND-%')
              .not('ticker', 'like', 'REIT-%')
              .not('ticker', 'like', 'COMM-%')
          );

        const [
          stockAllRes,
          stockUsRes,
          stockInRes,
          stockIntlRes,
          fundsEtfRes,
          fundsMfRes,
          ...otherRes
        ] = await Promise.all([
          baseCountQuery((q) => applySupabaseAssetClassFilter(q, 'Stocks', 'All')),
          baseCountQuery((q) => applySupabaseAssetClassFilter(q, 'Stocks', 'US')),
          baseCountQuery((q) => applySupabaseAssetClassFilter(q, 'Stocks', 'Indian')),
          baseCountQuery((q) => applySupabaseAssetClassFilter(q, 'Stocks', 'International')),
          baseCountQuery((q) => q.eq('asset_class', 'ETF')),
          baseCountQuery((q) => q.eq('asset_class', 'Mutual Fund')),
          ...nonStockClasses.map((cls) => baseCountQuery((q) => q.eq('asset_class', cls))),
        ]);

        if (stockAllRes.error) throw new Error(`Count failed for Stocks: ${stockAllRes.error.message}`);
        counts['Stocks'] = stockAllRes.count ?? 0;
        counts['Stocks:US'] = stockUsRes.count ?? 0;
        counts['Stocks:Indian'] = stockInRes.count ?? 0;
        counts['Stocks:International'] = stockIntlRes.count ?? 0;
        counts['All'] += counts['Stocks'];

        if (fundsEtfRes.error || fundsMfRes.error) throw new Error('Count failed for Funds');
        counts['Funds:ETF'] = fundsEtfRes.count ?? 0;
        counts['Funds:Mutual Fund'] = fundsMfRes.count ?? 0;
        counts['Funds'] = counts['Funds:ETF'] + counts['Funds:Mutual Fund'];
        counts['All'] += counts['Funds'];

        nonStockClasses.forEach((cls, i) => {
          const res = otherRes[i];
          if (res.error) throw new Error(`Count failed for ${cls}: ${res.error.message}`);
          counts[cls] = res.count ?? 0;
          counts['All'] += counts[cls];
        });

        if (counts.All === 0) {
          throw new Error('All asset class counts returned 0, likely temporary DB outage');
        }

        return counts;
      },
      ['asset-class-counts-v6'],
      { revalidate: 3600 }
    )();
  } catch (err: any) {
    console.warn('fetchAssetClassCounts error during fetch/prerender, using fallback counts:', err?.message || err);
    return DEFAULT_ASSET_CLASS_COUNTS;
  }
}

export async function fetchTickerTapeAssets(): Promise<Asset[]> {
  try {
    const fetchWithClient = (client: any) =>
      Promise.all([
        client
          .from('asset_snapshots')
          .select('*')
          .in('asset_class', ['US Stock', 'ETF'])
          .not('ticker', 'like', '%.%')
          .eq('is_hidden', false)
          .gt('market_cap_usd', 0)
          .order('market_cap_usd', { ascending: false, nullsFirst: false })
          .limit(40),
        client
          .from('asset_snapshots')
          .select('*')
          .eq('asset_class', 'Crypto')
          .eq('is_hidden', false)
          .gt('market_cap_usd', 0)
          .order('market_cap_usd', { ascending: false, nullsFirst: false })
          .limit(10),
        client
          .from('asset_snapshots')
          .select('*')
          .eq('asset_class', 'Forex')
          .eq('is_hidden', false)
          .gt('price', 0)
          .limit(10)
      ]);

    let [equitiesRes, cryptoRes, forexRes] = await fetchWithClient(supabaseAdmin);
    if (!equitiesRes.data || equitiesRes.data.length === 0) {
      [equitiesRes, cryptoRes, forexRes] = await fetchWithClient(supabasePub);
    }

    const seenTickers = new Set<string>();
    const uniqueRows: any[] = [];

    // Up to 18 top Equities/ETFs
    for (const row of equitiesRes.data || []) {
      if (!seenTickers.has(row.ticker)) {
        seenTickers.add(row.ticker);
        uniqueRows.push(row);
        if (uniqueRows.length >= 18) break;
      }
    }
    // Up to 6 top Cryptos
    for (const row of cryptoRes.data || []) {
      if (!seenTickers.has(row.ticker)) {
        seenTickers.add(row.ticker);
        uniqueRows.push(row);
        if (uniqueRows.length >= 24) break;
      }
    }
    // Up to 6 top Forex pairs
    for (const row of forexRes.data || []) {
      if (!seenTickers.has(row.ticker)) {
        seenTickers.add(row.ticker);
        uniqueRows.push(row);
        if (uniqueRows.length >= 30) break;
      }
    }

    const mappedAssets: Asset[] = uniqueRows.map(mapRowToAsset);
    await enrichAssetsWithHistory(mappedAssets);
    return mappedAssets;
  } catch (error) {
    console.error('Error fetching ticker tape assets:', error);
    return [];
  }
}

/**
 * Sparkline and day change for cards: daily closes from Yahoo (8 trading
 * days, cached 30 minutes in lib/yahoo-history.ts). The stored price_history
 * table stopped updating on 2026-08-11 and is no longer read.
 */
async function enrichAssetsWithHistory(assets: Asset[]) {
  if (assets.length === 0) return assets;
  const tickers = Array.from(new Set(assets.map((a) => a.symbol).filter(Boolean))).slice(0, 60);
  if (tickers.length === 0) return assets;
  // Results should not wait on Yahoo: after 1.5 s the remaining cards go without a
  // sparkline. The requests finish in the background and are cached for the next view.
  const byTicker = new Map<string, { date: string; close: number }[]>();
  await Promise.race([
    getDailyClosesMany(tickers, daysAgo(14), new Date(), 20, true, byTicker).catch(() => byTicker),
    new Promise((resolve) => setTimeout(resolve, 1500)),
  ]);

  assets.forEach((asset) => {
    const h = (byTicker.get(asset.symbol) || []).slice(-8);
    if (h.length < 2) {
      asset.history = [];
      return;
    }
    asset.history = h.map((r) => r.close);
    // Day change (last close vs the one before), the same measure the live
    // quote refresh shows, so a card does not switch meaning when prices update.
    const prev = h[h.length - 2].close;
    const last = h[h.length - 1].close;
    if (!asset.change || asset.change === '0.00%') {
      const changePct = prev ? ((last - prev) / prev) * 100 : 0;
      asset.change = Math.abs(changePct).toFixed(2) + '%';
      asset.isUp = changePct >= 0;
    }
  });
  return assets;
}

const HOLDING_PERIODS = new Set(['Day Trade', 'Swing (Weeks)', 'Medium (Months)', 'Long Term']);
const MIN_PICK_AMOUNT = 1;
const MAX_PICK_AMOUNT = 1_000_000;

/**
 * Saves a paper pick. The server sets the price and the quantity: the price
 * is the live quote in major units (pence, agorot and cents converted by
 * lib/live-quotes.ts), falling back to the stored visible snapshot price;
 * quantity = amount / price. Anything the client sends besides the ticker,
 * amount, holding period and asset class is ignored.
 */
export async function createAuthoritativePick(formData: {
  ticker: string;
  amount: number;
  holdingPeriod: string;
  assetClass?: string;
}): Promise<{ success: boolean; error?: string }> {
  try {
    const { createServerClient } = await import('@supabase/ssr');
    const { cookies } = await import('next/headers');
    const cookieStore = await cookies();
    const client = createServerClient(getSupabaseUrl(), getSupabasePublishableKey(), {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) => cookieStore.set(name, value, options));
          } catch {}
        },
      },
    });

    const { data: { user }, error: authErr } = await client.auth.getUser();
    if (authErr || !user) return { success: false, error: 'You must be signed in to pick an asset.' };
    if (!supabaseServiceKey) return { success: false, error: 'Server configuration is missing service credentials.' };

    const cleanTicker = typeof formData.ticker === 'string' ? formData.ticker.trim() : '';
    if (!cleanTicker || cleanTicker.length > 32) return { success: false, error: 'Invalid ticker symbol.' };

    const safeAmount = Number(formData.amount);
    if (!Number.isFinite(safeAmount) || safeAmount < MIN_PICK_AMOUNT || safeAmount > MAX_PICK_AMOUNT) {
      return { success: false, error: 'Enter an amount between 1 and 1,000,000.' };
    }
    const holdingPeriod = HOLDING_PERIODS.has(formData.holdingPeriod) ? formData.holdingPeriod : 'Long Term';

    const { data: existing } = await supabaseAdmin
      .from('user_picks')
      .select('id')
      .eq('user_id', user.id)
      .eq('ticker', cleanTicker)
      .maybeSingle();
    if (existing) return { success: false, error: 'You have already picked this asset.' };

    // The visible snapshot row decides the asset class (and proves the asset is listed).
    const { data: rows } = await supabaseAdmin
      .from('asset_snapshots')
      .select('ticker, price, asset_class, market_cap_usd')
      .eq('ticker', cleanTicker)
      .eq('is_hidden', false)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .limit(5);
    const wanted = formData.assetClass ? normalizeAssetClass(formData.assetClass) : null;
    const snapshot = (rows || []).find((r: any) => wanted && normalizeAssetClass(r.asset_class) === wanted) || rows?.[0];
    if (!snapshot) return { success: false, error: 'This asset is not available to pick.' };
    if (normalizeAssetClass(snapshot.asset_class) === 'Index' || cleanTicker.startsWith('^')) {
      return { success: false, error: 'Market indices cannot be held. Pick an ETF that tracks the index instead.' };
    }

    let authPrice = 0;
    try {
      const live = (await getLiveQuotes([cleanTicker])).get(cleanTicker);
      if (live?.price && Number.isFinite(live.price) && live.price > 0) authPrice = live.price;
    } catch {
      // Transient Yahoo failure: fall back to the stored price below.
    }
    if (authPrice <= 0 && Number(snapshot.price) > 0) authPrice = Number(snapshot.price);
    if (authPrice <= 0) return { success: false, error: 'Could not get a current price for this asset.' };

    const rawClass = snapshot.asset_class;
    const savedClass =
      normalizeAssetClass(rawClass) === 'Stocks'
        ? (() => {
            const reg = classifyStockSubClass(rawClass, cleanTicker);
            if (reg === 'Indian') return 'Indian Stock';
            if (reg === 'International') return 'International';
            return 'US Stock';
          })()
        : rawClass;

    const { error: insertErr } = await supabaseAdmin.from('user_picks').insert({
      user_id: user.id,
      ticker: cleanTicker,
      asset_class: savedClass,
      amount: Math.round(safeAmount * 100) / 100,
      quantity: safeAmount / authPrice,
      holding_period: holdingPeriod,
      picked_at_price: authPrice,
    });
    if (insertErr) {
      console.error('createAuthoritativePick insert:', insertErr.message);
      return { success: false, error: 'Could not save the pick. Please try again.' };
    }
    const { revalidateTag } = await import('next/cache');
    revalidateTag('leaderboard');
    return { success: true };
  } catch (err: any) {
    console.error('createAuthoritativePick:', err?.message || err);
    return { success: false, error: 'Could not save the pick. Please try again.' };
  }
}


/**
 * Shared financial asset domain helpers used consistently across server actions,
 * API routes, and client components.
 */

export const TOP_LEVEL_ASSET_CLASSES = [
  'Stocks',
  'Crypto',
  'Funds',
  'REIT',
  'Commodity',
  'Bond',
  'Forex',
  'Index',
] as const;

export const STOCK_SUB_CLASSES = ['All', 'US', 'Indian', 'International'] as const;
export type StockSubClass = (typeof STOCK_SUB_CLASSES)[number];

export const STOCK_DB_CLASSES = [
  'US Stock',
  'Stock',
  'Equity',
  'Indian Stock',
  'International',
] as const;

/** Funds holds exchange-traded funds and mutual funds (including money-market funds). */
export const FUND_SUB_CLASSES = ['All', 'ETF', 'Mutual Fund'] as const;
export type FundSubClass = (typeof FUND_SUB_CLASSES)[number];
export const FUND_DB_CLASSES = ['ETF', 'Mutual Fund'] as const;

export const SYNTHETIC_TICKER_PREFIXES = ['BOND-', 'REIT-', 'COMM-'] as const;

export const CANONICAL_SEARCH_ALIASES: Record<string, string> = {
  MICROSOFT: 'MSFT',
  APPLE: 'AAPL',
  GOOGLE: 'GOOGL',
  ALPHABET: 'GOOGL',
  AMAZON: 'AMZN',
  NVIDIA: 'NVDA',
  TESLA: 'TSLA',
  META: 'META',
  FACEBOOK: 'META',
  NETFLIX: 'NFLX',
  BITCOIN: 'BTC-USD',
  BTC: 'BTC-USD',
  ETHEREUM: 'ETH-USD',
  ETH: 'ETH-USD',
  SOLANA: 'SOL-USD',
  SOL: 'SOL-USD',
  DOGECOIN: 'DOGE-USD',
  DOGE: 'DOGE-USD',
  GOLD: 'GC=F',
  'GOLD FUTURES': 'GC=F',
  'GOLD ETF': 'GLD',
  SILVER: 'SI=F',
  'SILVER ETF': 'SLV',
  OIL: 'CL=F',
  CRUDE: 'CL=F',
  'CRUDE OIL': 'CL=F',
  NATGAS: 'NG=F',
  'NATURAL GAS': 'NG=F',
  SP500: '^GSPC',
  'S&P500': '^GSPC',
  'S&P 500': '^GSPC',
  'S&P': '^GSPC',
  DOW: '^DJI',
  DOWJONES: '^DJI',
  'DOW JONES': '^DJI',
  NASDAQ: '^IXIC',
  'NASDAQ 100': '^NDX',
  VIX: '^VIX',
  TREASURY: 'TLT',
  TREASURIES: 'TLT',
  BOND: 'TLT',
  BONDS: 'TLT',
  'US BONDS': 'TLT',
  REIT: 'VNQ',
  REITS: 'VNQ',
  'REAL ESTATE': 'VNQ',
  EUR: 'EURUSD=X',
  EURO: 'EURUSD=X',
  EURUSD: 'EURUSD=X',
  'EUR/USD': 'EURUSD=X',
  USDINR: 'INR=X',
  'USD/INR': 'INR=X',
  GBPUSD: 'GBPUSD=X',
  RELIANCE: 'RELIANCE.NS',
  TCS: 'TCS.NS',
  INFOSYS: 'INFY.NS',
  HDFC: 'HDFCBANK.NS',
  HDFCBANK: 'HDFCBANK.NS',
  NIFTY: '^NSEI',
  SENSEX: '^BSESN',
  JPMORGAN: 'JPM',
  'JP MORGAN': 'JPM',
  'AT&T': 'T',
  SPACEX: 'SPCX',
  BERKSHIRE: 'BRK-B',
  'BERKSHIRE HATHAWAY': 'BRK-B',
};

export const BENCHMARK_DISPLAY_NAMES: Record<string, string> = {
  'GC=F': 'Gold Futures (COMEX)',
  'SI=F': 'Silver Futures (COMEX)',
  'CL=F': 'Crude Oil WTI Futures',
  'NG=F': 'Natural Gas Futures',
  'HG=F': 'Copper Futures',
  'PL=F': 'Platinum Futures',
  'PA=F': 'Palladium Futures',
  'EURUSD=X': 'EUR / USD Spot Exchange',
  'GBPUSD=X': 'GBP / USD Spot Exchange',
  'INR=X': 'USD / INR Spot Exchange',
  '^GSPC': 'S&P 500 Index',
  '^IXIC': 'NASDAQ Composite Index',
  '^DJI': 'Dow Jones Industrial Average',
  '^NSEI': 'NIFTY 50 Index',
  '^BSESN': 'BSE SENSEX Index',
};

const ASSET_CLASS_NORMALIZE_MAP: Record<string, string> = {
  stocks: 'Stocks',
  stock: 'Stocks',
  'us stock': 'Stocks',
  'us stocks': 'Stocks',
  equity: 'Stocks',
  equities: 'Stocks',
  'us tech': 'Stocks',
  'us blue chip': 'Stocks',
  'indian stock': 'Stocks',
  'indian stocks': 'Stocks',
  international: 'Stocks',
  us: 'Stocks',
  indian: 'Stocks',
  india: 'Stocks',
  funds: 'Funds',
  fund: 'Funds',
  etf: 'Funds',
  etfs: 'Funds',
  'mutual fund': 'Funds',
  'mutual funds': 'Funds',
  mutualfund: 'Funds',
  moneymarket: 'Funds',
  reit: 'REIT',
  reits: 'REIT',
  crypto: 'Crypto',
  cryptocurrency: 'Crypto',
  commodity: 'Commodity',
  commodities: 'Commodity',
  bond: 'Bond',
  bonds: 'Bond',
  forex: 'Forex',
  index: 'Index',
  indices: 'Index',
};

/** Returns true if a ticker is one of the Sept 2026 synthetic seed placeholders. */
export function isSyntheticTicker(ticker: unknown): boolean {
  if (typeof ticker !== 'string') return false;
  const upper = ticker.toUpperCase();
  return SYNTHETIC_TICKER_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** Normalizes any raw/legacy DB asset_class into one of the 8 top-level UI classes. */
export function normalizeAssetClass(raw: unknown): string {
  if (!raw) return 'Stocks';
  const str = typeof raw === 'string' ? raw : String(raw);
  return ASSET_CLASS_NORMALIZE_MAP[str.toLowerCase().trim()] ?? str;
}

/** Classifies a stock row into one of the 3 sub-classes inside Stocks: US, Indian, or International. */
export function classifyStockSubClass(
  rawClass: unknown,
  ticker?: unknown
): 'US' | 'Indian' | 'International' {
  const clsLower = typeof rawClass === 'string' ? rawClass.toLowerCase().trim() : '';
  const upperTicker = typeof ticker === 'string' ? ticker.toUpperCase().trim() : '';

  if (
    clsLower === 'indian stock' ||
    clsLower === 'indian stocks' ||
    clsLower === 'indian' ||
    clsLower === 'india' ||
    upperTicker.endsWith('.NS') ||
    upperTicker.endsWith('.BO')
  ) {
    return 'Indian';
  }

  if (
    clsLower === 'international' ||
    (upperTicker.includes('.') && !upperTicker.startsWith('^'))
  ) {
    return 'International';
  }

  return 'US';
}

/** Infers stock sub-class when caller passes a legacy class or sub-class string. */
export function inferStockSubClassFilter(
  rawClass?: string | null,
  explicitSub?: string | null
): StockSubClass {
  const cleanSub = (explicitSub || '').toLowerCase().trim();
  if (cleanSub === 'us') return 'US';
  if (cleanSub === 'indian' || cleanSub === 'india') return 'Indian';
  if (cleanSub === 'international' || cleanSub === 'intl') return 'International';

  const cleanCls = (rawClass || '').toLowerCase().trim();
  if (cleanCls === 'us stock' || cleanCls === 'us stocks' || cleanCls === 'us') return 'US';
  if (cleanCls === 'indian stock' || cleanCls === 'indian stocks' || cleanCls === 'indian') return 'Indian';
  if (cleanCls === 'international') return 'International';

  return 'All';
}

/** Funds sub-class from a sub-class or raw class string ('ETF', 'Mutual Fund'); 'All' otherwise. */
export function inferFundSubClassFilter(rawClass?: string | null, explicitSub?: string | null): FundSubClass {
  const pick = (v?: string | null): FundSubClass | null => {
    const c = (v || '').toLowerCase().trim();
    if (c === 'etf' || c === 'etfs') return 'ETF';
    if (c === 'mutual fund' || c === 'mutual funds' || c === 'mutualfund' || c === 'mf') return 'Mutual Fund';
    return null;
  };
  return pick(explicitSub) ?? pick(rawClass) ?? 'All';
}

/** Formats human badge text for an asset, preserving sub-class for Stocks and Funds. */
export function formatAssetClassBadge(rawClass: unknown, ticker?: unknown, explicitSub?: unknown): string {
  const main = normalizeAssetClass(rawClass);
  if (main === 'Funds') {
    const sub = inferFundSubClassFilter(typeof rawClass === 'string' ? rawClass : null, typeof explicitSub === 'string' ? explicitSub : null);
    return sub === 'All' ? 'Funds' : `Funds · ${sub}`;
  }
  if (main !== 'Stocks') return main;
  if (explicitSub === 'US' || explicitSub === 'Indian' || explicitSub === 'International') {
    return `Stocks · ${explicitSub === 'International' ? 'Intl' : explicitSub}`;
  }
  const region = classifyStockSubClass(rawClass, ticker);
  return `Stocks · ${region === 'International' ? 'Intl' : region}`;
}

/** Expands a UI asset class filter (main or sub-class) into matching DB asset_class values. */
export function expandAssetClassFilter(assetClass: string, subClass?: string | null): string[] {
  const main = normalizeAssetClass(assetClass);
  if (main === 'Stocks') {
    const sub = inferStockSubClassFilter(assetClass, subClass);
    if (sub === 'US') return ['US Stock', 'Stock', 'Equity'];
    if (sub === 'Indian') return ['Indian Stock', 'US Stock', 'Stock', 'Equity', 'International'];
    if (sub === 'International') return ['International', 'US Stock', 'Stock', 'Equity'];
    return [...STOCK_DB_CLASSES];
  }
  if (main === 'Crypto') {
    return ['Crypto', 'Cryptocurrency'];
  }
  if (main === 'Funds') {
    const sub = inferFundSubClassFilter(assetClass, subClass);
    return sub === 'All' ? [...FUND_DB_CLASSES] : [sub];
  }
  return [main];
}

interface FilterableQuery<T> {
  in(col: string, vals: readonly string[]): T;
  eq(col: string, val: string): T;
  not(col: string, op: string, val: string): T;
  or(filters: string): T;
}

/** Applies consistent Supabase filtering for unified Stocks + US/Indian/International sub-classes. */
export function applySupabaseAssetClassFilter<T extends FilterableQuery<T>>(
  query: T,
  activeClass?: string | null,
  subClass?: string | null
): T {
  if (!activeClass || activeClass === 'All') return query;

  const main = normalizeAssetClass(activeClass);
  if (main !== 'Stocks') {
    const variants = expandAssetClassFilter(activeClass, subClass);
    return variants.length > 1 ? query.in('asset_class', variants) : query.eq('asset_class', variants[0]);
  }

  const sub = inferStockSubClassFilter(activeClass, subClass);
  if (sub === 'US') {
    return query.in('asset_class', ['US Stock', 'Stock', 'Equity']).not('ticker', 'like', '%.%');
  }
  if (sub === 'Indian') {
    return query
      .in('asset_class', ['US Stock', 'Stock', 'Equity', 'Indian Stock', 'International'])
      .or('asset_class.eq.Indian Stock,ticker.like.%.NS,ticker.like.%.BO');
  }
  if (sub === 'International') {
    return query
      .in('asset_class', ['US Stock', 'Stock', 'Equity', 'International'])
      .not('ticker', 'like', '%.NS')
      .not('ticker', 'like', '%.BO')
      .or('asset_class.eq.International,ticker.ilike.%.%');
  }
  return query.in('asset_class', [...STOCK_DB_CLASSES]);
}

/** Converts a stock/asset class + ticker into the regional stress-test key for scenario/portfolio models. */
export function toPortfolioModelClass(assetClass: unknown, ticker?: unknown): string {
  const main = normalizeAssetClass(assetClass);
  if (main !== 'Stocks') return main;
  const sub = classifyStockSubClass(assetClass, ticker);
  if (sub === 'Indian') return 'Indian Stock';
  if (sub === 'International') return 'International';
  return 'Stock';
}

/** Normalizes any stock variant into unified 'Stocks' for leaderboard diversification checks. */
export function toLeaderboardClass(assetClass: unknown): string {
  return normalizeAssetClass(assetClass);
}

/** Infers trading currency code from ticker suffix or asset class. */
export function inferCurrency(ticker: string, assetClass?: string): string {
  if (!ticker) return 'USD';
  const clsLower = typeof assetClass === 'string' ? assetClass.toLowerCase().trim() : '';
  if (clsLower === 'indian stock' || clsLower === 'indian' || ticker.endsWith('.NS') || ticker.endsWith('.BO')) {
    return 'INR';
  }
  if (ticker.endsWith('.T')) return 'JPY';
  if (ticker.endsWith('.KS')) return 'KRW';
  if (ticker.endsWith('.L') || ticker.endsWith('.IL')) return 'GBP';
  if (
    ticker.endsWith('.DE') ||
    ticker.endsWith('.SG') ||
    ticker.endsWith('.F') ||
    ticker.endsWith('.PA') ||
    ticker.endsWith('.AS') ||
    ticker.endsWith('.MI') ||
    ticker.endsWith('.MC') ||
    ticker.endsWith('.BR') ||
    ticker.endsWith('.LS') ||
    ticker.endsWith('.VI') ||
    ticker.endsWith('.HE')
  ) {
    return 'EUR';
  }
  if (ticker.endsWith('.TO') || ticker.endsWith('.V')) return 'CAD';
  if (ticker.endsWith('.AX')) return 'AUD';
  if (ticker.endsWith('.HK')) return 'HKD';
  if (ticker.endsWith('.SW')) return 'CHF';
  if (ticker.endsWith('.SA')) return 'BRL';
  if (ticker.endsWith('.BA')) return 'ARS';
  if (ticker.endsWith('.JK')) return 'IDR';
  if (ticker.endsWith('.MX')) return 'MXN';
  if (ticker.endsWith('.KL')) return 'MYR';
  if (ticker.endsWith('.TW') || ticker.endsWith('.TWO')) return 'TWD';
  if (ticker.endsWith('.SS') || ticker.endsWith('.SZ')) return 'CNY';
  if (ticker.endsWith('.SI')) return 'SGD';
  if (ticker.endsWith('.KQ')) return 'KRW';
  if (ticker.endsWith('.BK')) return 'THB';
  if (ticker.endsWith('.CO')) return 'DKK';
  if (ticker.endsWith('.ST')) return 'SEK';
  if (ticker.endsWith('.OL')) return 'NOK';
  if (ticker.endsWith('.NZ')) return 'NZD';
  if (ticker.endsWith('.SR')) return 'SAR';
  return 'USD';
}

/**
 * Fixed units-per-USD table. Fallback only: every live figure uses
 * lib/live-quotes.ts getUsdRates (or the `fx` map from /api/live-prices).
 */
export const FX_TO_USD_DIVISOR: Record<string, number> = {
  USD: 1, INR: 85, JPY: 150, KRW: 1400, HKD: 7.8, TWD: 32, CNY: 7.2,
  SGD: 1.35, MYR: 4.4, THB: 34, IDR: 16000, BRL: 5.8, MXN: 20, ARS: 1000,
  GBP: 0.79, EUR: 0.92, CAD: 1.4, AUD: 1.54, NZD: 1.7, CHF: 0.88, DKK: 6.9, SEK: 10.8, NOK: 11, SAR: 3.75,
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  INR: '₹',
  GBP: '£',
  EUR: '€',
  JPY: '¥',
  CNY: 'CN¥',
  KRW: '₩',
  HKD: 'HK$',
  TWD: 'NT$',
  CAD: 'C$',
  AUD: 'A$',
  NZD: 'NZ$',
  SGD: 'S$',
  MYR: 'RM',
  THB: '฿',
  CHF: 'CHF ',
  BRL: 'R$',
  MXN: 'MX$',
  ARS: 'Arg$',
  IDR: 'Rp',
  DKK: 'kr.',
  SEK: 'kr',
  NOK: 'kr',
  SAR: 'SAR ',
};

/** Returns display currency symbol for an explicit currency code or ticker/class fallback. */
export function getCurrencySymbol(currencyOrTicker?: string | null, assetClass?: string): string {
  const norm = normalizeAssetClass(assetClass);
  if (norm === 'Index' || norm === 'Forex' || currencyOrTicker === 'PTS') {
    return '';
  }
  if (currencyOrTicker) {
    const upper = currencyOrTicker.toUpperCase().trim();
    if (CURRENCY_SYMBOLS[upper]) {
      return CURRENCY_SYMBOLS[upper];
    }
    const inferred = inferCurrency(currencyOrTicker, assetClass);
    return CURRENCY_SYMBOLS[inferred] || '$';
  }
  if (assetClass === 'Indian Stock' || assetClass === 'Indian') return '₹';
  return '$';
}

/**
 * Dividend yield in percentage points (`4.79` means 4.79%). The database
 * stores percent; the few rows that held fractions were converted on
 * 2026-12-10. No unit guessing here: guessing from dividend_rate / price broke
 * on ADRs, whose dividend rate is in the home currency (TSM showed 111%).
 * Negative, non-numeric and above-100 values are treated as missing.
 */
export function normalizeDividendYieldPct(
  rawYield: unknown,
  _dividendRate?: unknown,
  _price?: unknown
): number | null {
  if (rawYield === null || rawYield === undefined || rawYield === '') return null;
  const dy = Number(rawYield);
  if (!Number.isFinite(dy) || dy < 0 || dy > 100) return null;
  return Number(dy.toFixed(2));
}

/** Formats a dividend yield value consistently as e.g. `4.79%` or `—`. */
export function formatDividendYield(
  rawYield: unknown,
  dividendRate?: unknown,
  price?: unknown,
  decimals = 2
): string {
  const pct = normalizeDividendYieldPct(rawYield, dividendRate, price);
  if (pct === null) return '—';
  return `${pct.toFixed(decimals)}%`;
}

/** Estimates USD market cap from local-currency market_cap via FX divisors. */
export function estimateUsdMarketCap(
  marketCap: unknown,
  ticker?: string | null,
  assetClass?: string | null
): number {
  const num = Number(marketCap);
  if (!Number.isFinite(num) || num <= 0) return 0;
  const curr = ticker ? inferCurrency(ticker, assetClass ?? undefined) : 'USD';
  const div = FX_TO_USD_DIVISOR[curr] || 1;
  return num / div;
}

/** Formats asset prices with sub-cent precision below $1 and 2 decimals otherwise. */
export function formatAssetPrice(
  rawPrice: unknown,
  sym = '$',
  ticker?: string | null,
  assetClass?: string | null
): string {
  const val = Number(rawPrice);
  if (rawPrice === null || rawPrice === undefined || !Number.isFinite(val)) return '—';
  const normCls = assetClass ? normalizeAssetClass(assetClass) : null;
  const displaySym = normCls === 'Index' || normCls === 'Forex' ? '' : sym;
  const abs = Math.abs(val);
  if (abs > 0 && abs < 0.01) return `${displaySym}${val.toFixed(6)}`;
  if (abs > 0 && abs < 1) return `${displaySym}${val.toFixed(4)}`;
  return `${displaySym}${val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Deterministic tie-breaker when duplicate ticker rows exist in `asset_snapshots`. */
export function pickCanonicalAssetRow<T extends Record<string, unknown>>(
  rows: T[] | null | undefined,
  preferredClass?: string
): T | null {
  if (!rows || rows.length === 0) return null;
  const prefNorm = preferredClass ? normalizeAssetClass(preferredClass) : null;

  const scoreRow = (row: T): number => {
    let score = 0;
    if (!isSyntheticTicker(row.ticker)) score += 1000;
    // A visible row beats a hidden duplicate of the same ticker.
    if ((row as any).is_hidden === false) score += 500;
    const rowNorm = normalizeAssetClass(row.asset_class);
    if (prefNorm && rowNorm === prefNorm) score += 200;
    if (row.asset_class === 'US Stock') score += 50;
    else if (row.asset_class === 'Stock') score += 40;
    if (row.market_cap && Number(row.market_cap) > 0) score += 100;
    if (row.sector) score += 25;
    if (row.short_name) score += 10;
    if (row.pe_ratio != null || row.revenue_growth != null) score += 10;
    return score;
  };

  let best = rows[0];
  let bestScore = scoreRow(best);
  for (let i = 1; i < rows.length; i++) {
    const s = scoreRow(rows[i]);
    if (s > bestScore) {
      best = rows[i];
      bestScore = s;
    }
  }
  return best;
}

/** Deduplicates an array of DB snapshot rows by ticker, keeping canonical entries. */
export function deduplicateAssetRows<T extends Record<string, unknown>>(
  rows: T[] | null | undefined,
  maxCount?: number
): T[] {
  if (!rows || rows.length === 0) return [];
  const byTicker = new Map<string, T[]>();
  const order: string[] = [];

  for (const row of rows) {
    if (!row || typeof row.ticker !== 'string' || !row.ticker || isSyntheticTicker(row.ticker)) continue;
    if (!byTicker.has(row.ticker)) {
      byTicker.set(row.ticker, [row]);
      order.push(row.ticker);
    } else {
      byTicker.get(row.ticker)!.push(row);
    }
  }

  const out: T[] = [];
  for (const ticker of order) {
    const canonical = pickCanonicalAssetRow(byTicker.get(ticker));
    if (canonical) out.push(canonical);
    if (maxCount && out.length >= maxCount) break;
  }
  return out;
}

/**
 * Name to show for an asset. Yahoo cuts short names at 31 characters, which makes the share
 * classes of one fund read the same, so a cut (or missing) short name gives way to the full one.
 */
export function assetDisplayName(row: { ticker?: unknown; short_name?: unknown; long_name?: unknown }): string {
  const short = typeof row.short_name === 'string' ? row.short_name.trim() : '';
  const full = typeof row.long_name === 'string' ? row.long_name.trim() : '';
  const cut = typeof row.short_name === 'string' && row.short_name.length >= 30;
  return (full && (!short || cut) ? full : short) || String(row.ticker ?? '');
}

/**
 * Price-like number with enough decimals for its size: 2 at 1 and above,
 * 4 from 0.01, 6 below that, so sub-dollar assets never show "0.00".
 */
export function formatSmartNumber(v: unknown): string {
  const n = Number(v);
  if (v === null || v === undefined || !Number.isFinite(n)) return '-';
  const a = Math.abs(n);
  const d = a >= 1 ? 2 : a >= 0.01 ? 4 : 6;
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

/**
 * Free-text search made safe for PostgREST filters: keeps letters, digits and
 * the symbols tickers use (. - = ^ & / space), escapes LIKE wildcards, 64 chars.
 */
export function sanitizeSearchTerm(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N} .\-=^&/]/gu, ' ')
    // "=" only as in EURUSD=X or GC=F, and no "--": SQL-looking text such as
    // "or 1=1--" would otherwise trip Supabase's firewall.
    .replace(/=(?![A-Za-z])/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64)
    .replace(/[%_]/g, '\\$&');
}

/** True for a plain label such as an asset class or sector name. */
export function isPlainLabel(v: unknown, max = 60): v is string {
  return typeof v === 'string' && v.length > 0 && v.length <= max && /^[A-Za-z][A-Za-z &.\-]*$/.test(v);
}


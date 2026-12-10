// Shared rules for building and cleaning the asset universe: batched Yahoo
// quotes, currency handling, asset-class decisions and the rules that hide
// junk listings. Used by refresh-snapshots-dry-run.mjs and expand-universe.mjs.

import YahooFinance from 'yahoo-finance2';

export const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
let log = (...a) => console.log(`[${new Date().toISOString()}] ${a.join(' ')}`);
/** Lets a script route progress lines to its own log. */
export function setLogger(fn) { log = fn; }

export const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Size of a listing in its quote currency: market cap for shares; for a fund with no
 * market cap, Yahoo's net assets, used only for USD funds of at least $1M (for other
 * currencies Yahoo's unit is unclear, and money-market funds report nonsense like 1).
 */
export function listingSize(q) {
  if (num(q.marketCap) > 0) return q.marketCap;
  const fund = ['ETF', 'MUTUALFUND', 'MONEYMARKET'].includes(q.quoteType);
  if (fund && q.currency === 'USD' && num(q.netAssets) >= 1e6) return q.netAssets;
  return null;
}

// ─────────────────────────────────────────────────────────────
// 2. Live quotes, batched, with retry and per-symbol fallback
// ─────────────────────────────────────────────────────────────
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function quoteBatch(symbols, attempt = 1) {
  try {
    const res = await yf.quote(symbols, {}, { validateResult: false });
    return Array.isArray(res) ? res : [res];
  } catch (e) {
    const msg = String(e?.message || e);
    if (/429|Too Many|rate/i.test(msg) && attempt <= 6) {
      await sleep(2000 * attempt * attempt);
      return quoteBatch(symbols, attempt + 1);
    }
    if (symbols.length > 1 && attempt <= 2) {
      // One bad symbol can fail the batch: split and retry.
      const mid = Math.ceil(symbols.length / 2);
      const [a, b] = await Promise.all([quoteBatch(symbols.slice(0, mid), attempt + 1), quoteBatch(symbols.slice(mid), attempt + 1)]);
      return [...a, ...b];
    }
    return [];
  }
}

export async function quoteAll(symbols) {
  const quotes = new Map();
  const batches = [];
  for (let i = 0; i < symbols.length; i += 50) batches.push(symbols.slice(i, i + 50));
  let done = 0;
  const CONCURRENCY = 4;
  let next = 0;
  async function worker() {
    while (next < batches.length) {
      const b = batches[next++];
      const res = await quoteBatch(b);
      for (const q of res) if (q?.symbol) quotes.set(q.symbol, q);
      done++;
      if (done % 100 === 0 || done === batches.length) log(`quotes: ${done}/${batches.length} batches, ${quotes.size} symbols returned`);
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return quotes;
}

// ─────────────────────────────────────────────────────────────
// 3. Currency handling: minor units and live FX to USD
// ─────────────────────────────────────────────────────────────
// Yahoo quotes some markets in minor units: pence, agorot, cents.
export const MINOR_UNITS = { GBp: ['GBP', 100], GBX: ['GBP', 100], ILA: ['ILS', 100], ZAc: ['ZAR', 100], ZAC: ['ZAR', 100], USX: ['USD', 100] };

export function normCurrency(raw) {
  if (!raw) return { currency: null, divisor: 1 };
  if (MINOR_UNITS[raw]) return { currency: MINOR_UNITS[raw][0], divisor: MINOR_UNITS[raw][1] };
  return { currency: String(raw).toUpperCase(), divisor: 1 };
}

export async function liveUsdRates(currencies) {
  const rates = new Map([['USD', 1]]);
  const pairs = [...currencies].filter((c) => c && c !== 'USD').map((c) => `${c}USD=X`);
  const quotes = await quoteAll(pairs);
  for (const [sym, q] of quotes) {
    const p = q.regularMarketPrice;
    if (typeof p === 'number' && p > 0) rates.set(sym.replace('USD=X', ''), p);
  }
  return rates;
}

// ─────────────────────────────────────────────────────────────
// 4. Classification and hiding rules
// ─────────────────────────────────────────────────────────────
export const US_EXCHANGES = new Set(['NMS', 'NYQ', 'NGM', 'NCM', 'ASE', 'PCX', 'BTS', 'NAS', 'NYS', 'CXI']);
export const OTC_EXCHANGES = new Set(['PNK', 'OQX', 'OQB', 'OID', 'OBB', 'OEM', 'OGM']);
export const INDIAN_EXCHANGES = new Set(['NSI', 'BSE']);

// Yahoo exchange code -> country, used to find a company's home-market listing.
export const EXCHANGE_COUNTRY = {
  LSE: 'United Kingdom', IOB: 'United Kingdom', GER: 'Germany', FRA: 'Germany', DUS: 'Germany', MUN: 'Germany',
  STU: 'Germany', BER: 'Germany', HAM: 'Germany', HAN: 'Germany', PAR: 'France', AMS: 'Netherlands',
  BRU: 'Belgium', LIS: 'Portugal', MCE: 'Spain', MIL: 'Italy', EBS: 'Switzerland', VIE: 'Austria',
  STO: 'Sweden', CPH: 'Denmark', HEL: 'Finland', OSL: 'Norway', ISE: 'Ireland', WSE: 'Poland',
  JPX: 'Japan', HKG: 'Hong Kong', SHH: 'China', SHZ: 'China', TAI: 'Taiwan', TWO: 'Taiwan',
  KSC: 'South Korea', KOE: 'South Korea', SES: 'Singapore', ASX: 'Australia', NZE: 'New Zealand',
  TOR: 'Canada', VAN: 'Canada', CNQ: 'Canada', NEO: 'Canada', SAO: 'Brazil', MEX: 'Mexico',
  JNB: 'South Africa', SAU: 'Saudi Arabia', TLV: 'Israel', IST: 'Turkey', JKT: 'Indonesia',
  KLS: 'Malaysia', SET: 'Thailand', BUE: 'Argentina', SGO: 'Chile',
};

export function stockClass(q, ticker) {
  if (INDIAN_EXCHANGES.has(q.exchange) || /\.(NS|BO)$/.test(ticker)) return 'Indian Stock';
  if ((US_EXCHANGES.has(q.exchange) || OTC_EXCHANGES.has(q.exchange)) && !ticker.includes('.')) {
    // US-listed. OTC foreign ordinaries stay US-listed; duplicates are hidden separately.
    return 'US Stock';
  }
  return 'International';
}

export const isReitName = (row, q) =>
  /\bREIT\b|Real Estate Investment Trust/i.test(`${row.industry || ''} ${q.longName || ''} ${q.shortName || ''}`);
// Warrants, rights and SPAC units, by ticker structure or by a name that ends in
// (or dates) the instrument. "Unit Corporation" or "WT Microelectronics" do not match.
// "Units" is left out: Canadian and Australian trusts trade as units (EIT-UN.TO);
// SPAC units are caught by their ticker (5th letter U, or -U).
export const WARRANT_NAME = /\b(warrants?|rights?|wts?)\s*$|\b(warrants?|wts?|rights?)\s+(exp|\d)|\bwarrant\s+(to|on)\b/i;
export const isWarrantLike = (row, q) =>
  /-(WT|WS|U|R|RT|W)$/.test(row.ticker) && !row.ticker.includes('.') ||
  WARRANT_NAME.test((q.longName || '').trim()) || WARRANT_NAME.test((q.shortName || '').trim());
export const isIndicativeValue = (row, q) =>
  /-IV$|\.IV$/.test(row.ticker) || /\bi?NAV\b|IOPV|Indicative/i.test(`${q.longName || ''} ${q.shortName || ''} ${row.short_name || ''}`);

export const fundName = (row, q) => `${q.longName || ''} ${q.shortName || ''} ${row.short_name || ''}`;
export const BOND_FUND = /\bbonds?\b|treasur|fixed income|\bincome\b|credit|\byield\b|municipal|\bmuni\b|aggregate|duration|\btips\b|gilt|\bnotes?\b|money market|floating rate|loan/i;
export const COMMODITY_FUND = /gold|silver|platinum|palladium|commodit|\boil\b|crude|natural gas|metals?\b|copper|agricultur|bullion|uranium|lithium|carbon/i;
export const REIT_FUND = /\breit\b|real estate|property|properties/i;

// Futures by root symbol: rates go to Bond, currencies to Forex, equity indices to Index.
export const RATE_FUTURES = /^(ZT|ZF|ZN|ZB|UB|TN|ZQ|SR3|GE)=F$/;
export const FX_FUTURES = /^(6A|6B|6C|6E|6J|6M|6N|6S|DX|E7|J7|M6A|M6B|M6E)=F$/;
export const INDEX_FUTURES = /^(ES|NQ|YM|RTY|MES|MNQ|MYM|M2K|VX|NKD|EMD)=F$/;

export function decideClass(row, q) {
  const cur = row.asset_class;
  switch (q.quoteType) {
    case 'EQUITY':
      return isReitName(row, q) ? 'REIT' : stockClass(q, row.ticker);
    case 'MUTUALFUND':
    case 'MONEYMARKET':
      // Every mutual fund (equity, bond, money market) sits in Funds > Mutual Fund;
      // only a fund already filed under REIT or Commodity by name keeps that class.
      if (cur === 'Commodity' && COMMODITY_FUND.test(fundName(row, q))) return 'Commodity';
      if (cur === 'REIT' && REIT_FUND.test(fundName(row, q))) return 'REIT';
      return 'Mutual Fund';
    case 'ETF':
      // A fund keeps a thematic class only when its name says so.
      if (cur === 'Bond' && BOND_FUND.test(fundName(row, q))) return 'Bond';
      if (cur === 'Commodity' && COMMODITY_FUND.test(fundName(row, q))) return 'Commodity';
      if (cur === 'REIT' && REIT_FUND.test(fundName(row, q))) return 'REIT';
      return 'ETF';
    case 'CRYPTOCURRENCY':
      return 'Crypto';
    case 'CURRENCY':
      return 'Forex';
    case 'FUTURE':
      if (RATE_FUTURES.test(row.ticker)) return 'Bond';
      if (FX_FUTURES.test(row.ticker)) return 'Forex';
      if (INDEX_FUTURES.test(row.ticker)) return 'Index';
      return 'Commodity';
    case 'INDEX':
      return cur === 'Bond' || cur === 'REIT' ? cur : 'Index';
    default:
      return cur;
  }
}

// Nasdaq reserves a fifth letter W/R/U for warrants, rights and units.
export const NASDAQ_EXCHANGES = new Set(['NMS', 'NGM', 'NCM', 'NAS']);
export const isNasdaqDerivativeTicker = (ticker, q) =>
  NASDAQ_EXCHANGES.has(q.exchange) && /^[A-Z]{4}[WRU]$/.test(ticker);

// Hong Kong codes 10000-69999 are derivative warrants, debt securities, inline
// warrants and callable bull/bear contracts, never shares. Taiwan 6-digit codes
// 03xxxx-08xxxx are warrants (Taiwan ETFs start with 00).
export const isStructuredProduct = (ticker) =>
  /^[1-6]\d{4}\.HK$/.test(ticker) || /^0[3-9]\d{4}[A-Z]?\.(TW|TWO)$/.test(ticker);

// LSE international order book codes (0ABC.L / 0ABC.IL) trade foreign shares.
export const isLseOrderBookCode = (ticker) => /^0[A-Z0-9]{3}\.(L|IL)$/.test(ticker);

// Yahoo gives a real name for every company; some structured products only echo the code.
// A name that only repeats the ticker (e.g. "PB424.SW") does not count.
export const isNamed = (q) => {
  const name = ((q.longName || '').trim() || (q.shortName || '').trim()).toUpperCase();
  const code = String(q.symbol || '').toUpperCase();
  // US tickers without a suffix can legitimately be the company name (RH, VTEX).
  if (name && name === code && !code.includes('.') && !/\d/.test(code)) return true;
  return Boolean(name) && name !== code && name !== code.split('.')[0];
};

// A quote that has not moved for 30 days is a frozen feed (e.g. Moscow since July 2022).
export const isStaleQuote = (q) => {
  const t = q.regularMarketTime ? new Date(q.regularMarketTime).getTime() : NaN;
  return Number.isFinite(t) && Date.now() - t > 30 * 24 * 3600 * 1000;
};

// The largest listed company in the world is worth under $6T; anything above is bad data.
export const MAX_PLAUSIBLE_CAP_USD = 6e12;


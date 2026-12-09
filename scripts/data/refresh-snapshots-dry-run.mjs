// Dry run for the asset_snapshots refresh. READ-ONLY: this file contains no
// database write calls. It reads every row, fetches a live Yahoo quote for it,
// converts market caps to USD with live FX rates, decides the correct asset
// class and whether the row should be hidden (junk, delisted, duplicate), and
// writes the proposed changes to scripts/data/out/ for review.
//
// Usage: node scripts/data/refresh-snapshots-dry-run.mjs [--limit N]
//
// Requires SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY) in .env.
// Never prints keys.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import YahooFinance from 'yahoo-finance2';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });

const SUPABASE_URL = 'https://riszdsmtfijmwsylbmcf.supabase.co';
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!KEY) throw new Error('Service key missing from .env');

const args = process.argv.slice(2);
const LIMIT = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity;
const OUT_DIR = path.join(ROOT, 'scripts', 'data', 'out');
fs.mkdirSync(OUT_DIR, { recursive: true });

const db = createClient(SUPABASE_URL, KEY, { auth: { persistSession: false } });
const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

const log = (...a) => {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync(path.join(OUT_DIR, 'progress.log'), line + '\n');
};

// ─────────────────────────────────────────────────────────────
// 1. Read every row (read-only)
// ─────────────────────────────────────────────────────────────
async function readAllRows() {
  const cols = 'id, ticker, asset_class, short_name, sector, industry, country, price, market_cap, dividend_yield, pe_ratio, fetched_at';
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await db.from('asset_snapshots').select(cols).order('id').range(from, from + 999);
    if (error) throw new Error(`read failed at ${from}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000 || rows.length >= LIMIT) break;
  }
  return rows.slice(0, LIMIT);
}

// ─────────────────────────────────────────────────────────────
// 2. Live quotes, batched, with retry and per-symbol fallback
// ─────────────────────────────────────────────────────────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function quoteBatch(symbols, attempt = 1) {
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

async function quoteAll(symbols) {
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
const MINOR_UNITS = { GBp: ['GBP', 100], GBX: ['GBP', 100], ILA: ['ILS', 100], ZAc: ['ZAR', 100], ZAC: ['ZAR', 100], USX: ['USD', 100] };

function normCurrency(raw) {
  if (!raw) return { currency: null, divisor: 1 };
  if (MINOR_UNITS[raw]) return { currency: MINOR_UNITS[raw][0], divisor: MINOR_UNITS[raw][1] };
  return { currency: String(raw).toUpperCase(), divisor: 1 };
}

async function liveUsdRates(currencies) {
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
const US_EXCHANGES = new Set(['NMS', 'NYQ', 'NGM', 'NCM', 'ASE', 'PCX', 'BTS', 'NAS', 'NYS', 'CXI']);
const OTC_EXCHANGES = new Set(['PNK', 'OQX', 'OQB', 'OID', 'OBB', 'OEM', 'OGM']);
const INDIAN_EXCHANGES = new Set(['NSI', 'BSE']);

// Yahoo exchange code -> country, used to find a company's home-market listing.
const EXCHANGE_COUNTRY = {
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

function stockClass(q, ticker) {
  if (INDIAN_EXCHANGES.has(q.exchange) || /\.(NS|BO)$/.test(ticker)) return 'Indian Stock';
  if ((US_EXCHANGES.has(q.exchange) || OTC_EXCHANGES.has(q.exchange)) && !ticker.includes('.')) {
    // US-listed. OTC foreign ordinaries stay US-listed; duplicates are hidden separately.
    return 'US Stock';
  }
  return 'International';
}

const isReitName = (row, q) =>
  /\bREIT\b|Real Estate Investment Trust/i.test(`${row.industry || ''} ${q.longName || ''} ${q.shortName || ''}`);
// Warrants, rights and SPAC units, by ticker structure or by a name that ends in
// (or dates) the instrument. "Unit Corporation" or "WT Microelectronics" do not match.
// "Units" is left out: Canadian and Australian trusts trade as units (EIT-UN.TO);
// SPAC units are caught by their ticker (5th letter U, or -U).
const WARRANT_NAME = /\b(warrants?|rights?|wts?)\s*$|\b(warrants?|wts?|rights?)\s+(exp|\d)|\bwarrant\s+(to|on)\b/i;
const isWarrantLike = (row, q) =>
  /-(WT|WS|U|R|RT|W)$/.test(row.ticker) && !row.ticker.includes('.') ||
  WARRANT_NAME.test((q.longName || '').trim()) || WARRANT_NAME.test((q.shortName || '').trim());
const isIndicativeValue = (row, q) =>
  /-IV$|\.IV$/.test(row.ticker) || /\bi?NAV\b|IOPV|Indicative/i.test(`${q.longName || ''} ${q.shortName || ''} ${row.short_name || ''}`);

const fundName = (row, q) => `${q.longName || ''} ${q.shortName || ''} ${row.short_name || ''}`;
const BOND_FUND = /\bbonds?\b|treasur|fixed income|\bincome\b|credit|\byield\b|municipal|\bmuni\b|aggregate|duration|\btips\b|gilt|\bnotes?\b|money market|floating rate|loan/i;
const COMMODITY_FUND = /gold|silver|platinum|palladium|commodit|\boil\b|crude|natural gas|metals?\b|copper|agricultur|bullion|uranium|lithium|carbon/i;
const REIT_FUND = /\breit\b|real estate|property|properties/i;

// Futures by root symbol: rates go to Bond, currencies to Forex, equity indices to Index.
const RATE_FUTURES = /^(ZT|ZF|ZN|ZB|UB|TN|ZQ|SR3|GE)=F$/;
const FX_FUTURES = /^(6A|6B|6C|6E|6J|6M|6N|6S|DX|E7|J7|M6A|M6B|M6E)=F$/;
const INDEX_FUTURES = /^(ES|NQ|YM|RTY|MES|MNQ|MYM|M2K|VX|NKD|EMD)=F$/;

function decideClass(row, q) {
  const cur = row.asset_class;
  switch (q.quoteType) {
    case 'EQUITY':
      return isReitName(row, q) ? 'REIT' : stockClass(q, row.ticker);
    case 'MUTUALFUND':
      // Mutual funds and unit trusts in Bond are bond funds (names abbreviate: "Bd", "Fxd Inc").
      if (cur === 'Bond') return 'Bond';
      if (cur === 'Commodity' && COMMODITY_FUND.test(fundName(row, q))) return 'Commodity';
      if (cur === 'REIT' && REIT_FUND.test(fundName(row, q))) return 'REIT';
      return 'ETF';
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
const NASDAQ_EXCHANGES = new Set(['NMS', 'NGM', 'NCM', 'NAS']);
const isNasdaqDerivativeTicker = (ticker, q) =>
  NASDAQ_EXCHANGES.has(q.exchange) && /^[A-Z]{4}[WRU]$/.test(ticker);

// Hong Kong derivative warrants (10000-29999) and callable bull/bear contracts (50000-69999).
const isStructuredProduct = (ticker) => /^([12]d{4}|[56]d{4}).HK$/.test(ticker);

// LSE international order book codes (0ABC.L / 0ABC.IL) trade foreign shares.
const isLseOrderBookCode = (ticker) => /^0[A-Z0-9]{3}\.(L|IL)$/.test(ticker);

// Yahoo gives a real name for every company; some structured products only echo the code.
// A name that only repeats the ticker (e.g. "PB424.SW") does not count.
const isNamed = (q) => {
  const name = ((q.longName || '').trim() || (q.shortName || '').trim()).toUpperCase();
  const code = String(q.symbol || '').toUpperCase();
  // US tickers without a suffix can legitimately be the company name (RH, VTEX).
  if (name && name === code && !code.includes('.') && !/\d/.test(code)) return true;
  return Boolean(name) && name !== code && name !== code.split('.')[0];
};

// A quote that has not moved for 30 days is a frozen feed (e.g. Moscow since July 2022).
const isStaleQuote = (q) => {
  const t = q.regularMarketTime ? new Date(q.regularMarketTime).getTime() : NaN;
  return Number.isFinite(t) && Date.now() - t > 30 * 24 * 3600 * 1000;
};

// The largest listed company in the world is worth under $6T; anything above is bad data.
const MAX_PLAUSIBLE_CAP_USD = 6e12;

// ─────────────────────────────────────────────────────────────
// 5. Main
// ─────────────────────────────────────────────────────────────
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

async function main() {
  fs.writeFileSync(path.join(OUT_DIR, 'progress.log'), '');
  log('reading asset_snapshots (read-only)…');
  const rows = await readAllRows();
  log(`read ${rows.length} rows`);

  const symbols = [...new Set(rows.map((r) => r.ticker).filter((t) => t && t.trim() === t))];
  log(`quoting ${symbols.length} distinct symbols…`);
  const quotes = await quoteAll(symbols);

  const currencies = new Set();
  for (const q of quotes.values()) currencies.add(normCurrency(q.currency).currency);
  log(`fetching live FX for ${currencies.size} currencies…`);
  const fx = await liveUsdRates(currencies);

  // Duplicate detection inputs
  const rowsByTicker = new Map();
  for (const r of rows) {
    if (!rowsByTicker.has(r.ticker)) rowsByTicker.set(r.ticker, []);
    rowsByTicker.get(r.ticker).push(r);
  }
  const tickers = new Set(rows.map((r) => r.ticker));
  // A listing can stand in for its company only if it will itself stay visible.
  const isListable = (q) => {
    const r = rowsByTicker.get(q.symbol)?.[0];
    if (!r || !(num(q.regularMarketPrice) > 0)) return false;
    if (isStaleQuote(q) || isIndicativeValue(r, q) || isStructuredProduct(r.ticker) || isLseOrderBookCode(r.ticker)) return false;
    if (q.quoteType === 'EQUITY' && !isNamed(q)) return false;
    if (q.quoteType === 'EQUITY' && (isWarrantLike(r, q) || isNasdaqDerivativeTicker(r.ticker, q))) return false;
    return true;
  };
  // Primary (non-OTC) listing per company name, for OTC duplicate detection
  const primaryByName = new Map();
  for (const q of quotes.values()) {
    if (q.quoteType !== 'EQUITY' || OTC_EXCHANGES.has(q.exchange) || !q.longName || !isListable(q)) continue;
    const key = q.longName.toLowerCase().replace(/[^a-z0-9]/g, '');
    const prev = primaryByName.get(key);
    if (!prev || (q.marketCap || 0) > (prev.marketCap || 0)) primaryByName.set(key, q);
  }

  // Home listing per company: the listing with the highest USD traded value.
  const nameKey = (q) => (q.longName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const tradedUsd = (q) => {
    const { currency, divisor } = normCurrency(q.currency);
    const rate = fx.get(currency) || 0;
    return ((q.regularMarketPrice || 0) / divisor) * (q.regularMarketVolume || 0) * rate;
  };
  // Company country (from any of its rows) decides which exchanges are "home".
  const countryByTicker = new Map(rows.filter((r) => r.country).map((r) => [r.ticker, r.country]));
  const groups = new Map();
  for (const q of quotes.values()) {
    if (!['EQUITY', 'ETF'].includes(q.quoteType) || !q.longName || !tickers.has(q.symbol) || !isListable(q)) continue;
    const key = nameKey(q);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(q);
  }
  // Per company: the most-traded listing overall, and the set of listings to keep.
  const homeByName = new Map();
  const keepSymbols = new Set();
  for (const [key, list] of groups) {
    const venues = list.some((q) => !OTC_EXCHANGES.has(q.exchange)) ? list.filter((q) => !OTC_EXCHANGES.has(q.exchange)) : list;
    const best = venues.reduce((a, b) => (tradedUsd(b) > tradedUsd(a) ? b : a));
    homeByName.set(key, best);
    keepSymbols.add(best.symbol);
    const country = list.map((q) => countryByTicker.get(q.symbol)).find(Boolean);
    let bestHome = null;
    for (const q of list) {
      if (US_EXCHANGES.has(q.exchange) || q.exchange === 'NSI') keepSymbols.add(q.symbol);
      if (country && EXCHANGE_COUNTRY[q.exchange] === country && (!bestHome || tradedUsd(q) > tradedUsd(bestHome))) bestHome = q;
    }
    if (bestHome) keepSymbols.add(bestHome.symbol);
  }

  const proposals = [];
  const stats = { total: rows.length, quoted: 0, hidden: {}, classMoves: {}, capFilled: 0, capFixed: 0, missingFx: {} };
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };

  for (const r of rows) {
    const q = quotes.get(r.ticker);
    const p = { id: r.id, ticker: r.ticker, from_class: r.asset_class };
    const hide = (reason) => { if (!p.hidden_reason) p.hidden_reason = reason; };

    // Exact duplicate rows: keep the most recently fetched one
    const same = rowsByTicker.get(r.ticker);
    if (same.length > 1) {
      const keep = [...same].sort((a, b) => String(b.fetched_at).localeCompare(String(a.fetched_at)) || b.id - a.id)[0];
      if (keep.id !== r.id) { hide('duplicate_row'); p.canonical_ticker = r.ticker; }
    }

    if (!q || !(num(q.regularMarketPrice) > 0)) {
      hide('no_live_quote');
      p.to_class = r.asset_class === 'Certificate' ? 'Index' : r.asset_class;
    } else {
      stats.quoted++;
      const { currency, divisor } = normCurrency(q.currency);
      const rate = fx.get(currency);
      if (currency && !rate) bump(stats.missingFx, currency);
      const capLocal = num(q.marketCap) && q.marketCap > 0 ? q.marketCap : null;

      p.quote_type = q.quoteType || null;
      p.currency = currency;
      p.price = q.regularMarketPrice / divisor;
      p.market_cap = capLocal; // Yahoo reports cap in the major unit
      p.review_old_market_cap = r.market_cap ?? null; // for the preview only; never written
      p.market_cap_usd = capLocal && rate ? Math.round(capLocal * rate) : null;
      p.high_52_week = num(q.fiftyTwoWeekHigh) !== null ? q.fiftyTwoWeekHigh / divisor : undefined;
      p.low_52_week = num(q.fiftyTwoWeekLow) !== null ? q.fiftyTwoWeekLow / divisor : undefined;
      p.ma_50_day = num(q.fiftyDayAverage) !== null ? q.fiftyDayAverage / divisor : undefined;
      p.ma_200_day = num(q.twoHundredDayAverage) !== null ? q.twoHundredDayAverage / divisor : undefined;
      p.pe_ratio = num(q.trailingPE) ?? undefined;
      p.forward_pe = num(q.forwardPE) ?? undefined;
      p.price_to_book = num(q.priceToBook) ?? undefined;
      // Yahoo's dividendYield is already in percent points (0.45 = 0.45%).
      p.dividend_yield = num(q.dividendYield) ?? undefined;
      p.dividend_rate = num(q.trailingAnnualDividendRate) ?? undefined;
      p.trailing_eps = num(q.epsTrailingTwelveMonths) ?? undefined;
      p.forward_eps = num(q.epsForward) ?? undefined;
      p.long_name = q.longName || q.shortName || null;
      p.exchange = q.exchange || null;
      p.to_class = decideClass(r, q);

      if (!r.market_cap && capLocal) stats.capFilled++;
      if (r.market_cap && capLocal && Math.abs(r.market_cap - capLocal) / capLocal > 0.5) stats.capFixed++;

      // Hiding rules
      if (r.asset_class === 'Certificate' || isIndicativeValue(r, q)) hide('indicative_value_feed');
      if (q.quoteType === 'EQUITY' && isWarrantLike(r, q)) hide('warrant_right_or_unit');
      if (q.quoteType === 'CRYPTOCURRENCY') {
        if (/\(Derivatives\)/i.test(p.long_name || '')) hide('crypto_derivative_wrapper');
        else if (!(p.market_cap_usd >= 1_000_000)) hide('crypto_under_1m_cap');
      }
      if (!['EQUITY', 'ETF', 'MUTUALFUND', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE', 'INDEX'].includes(q.quoteType)) hide(`unsupported_type_${q.quoteType}`);
      const nseTwin = r.ticker.replace(/\.BO$/, '.NS');
      if (/\.BO$/.test(r.ticker) && quotes.has(nseTwin) && isListable(quotes.get(nseTwin))) {
        hide('secondary_listing_bse'); p.canonical_ticker = r.ticker.replace(/\.BO$/, '.NS');
      }
      if (q.quoteType === 'EQUITY' && OTC_EXCHANGES.has(q.exchange) && q.longName) {
        const primary = primaryByName.get(q.longName.toLowerCase().replace(/[^a-z0-9]/g, ''));
        if (primary && primary.symbol !== r.ticker && tickers.has(primary.symbol) && keepSymbols.has(primary.symbol)) {
          hide('otc_copy_of_primary_listing'); p.canonical_ticker = primary.symbol;
        }
      }
      if (q.quoteType === 'EQUITY' && isNasdaqDerivativeTicker(r.ticker, q)) hide('warrant_right_or_unit');
      if (q.quoteType === 'EQUITY' && !isNamed(q)) hide('unnamed_listing');
      if (p.market_cap_usd && p.market_cap_usd > MAX_PLAUSIBLE_CAP_USD) {
        hide('implausible_market_cap');
        p.market_cap_usd = null;
      }
      // Frozen feeds: e.g. Yahoo's Moscow quotes stopped in July 2022.
      if (isStaleQuote(q)) {
        hide('stale_quote');
        p.quote_time = new Date(q.regularMarketTime).toISOString();
      }
      if (isStructuredProduct(r.ticker)) hide('warrant_right_or_unit');
      // Some exchanges' feeds label a company's shares as INDEX (e.g. TRE.VI);
      // a company name on an INDEX row means it is a mislabelled cross-listing.
      if (q.quoteType === 'INDEX' && q.longName && homeByName.has(nameKey(q))) {
        hide('foreign_cross_listing'); p.canonical_ticker = homeByName.get(nameKey(q)).symbol;
      }
      // LSE international order book codes (0ABC.L / 0ABC.IL) trade foreign shares.
      if (isLseOrderBookCode(r.ticker) && q.longName && homeByName.has(nameKey(q))) {
        hide('foreign_cross_listing'); p.canonical_ticker = homeByName.get(nameKey(q)).symbol;
      }
      // Third-country cross-listings (e.g. Apple in Frankfurt, Vienna, Mexico).
      if (['EQUITY', 'ETF'].includes(q.quoteType) && q.longName) {
        const home = homeByName.get(nameKey(q));
        const keep = !home || keepSymbols.has(r.ticker);
        if (!keep) { hide('foreign_cross_listing'); p.canonical_ticker = home.symbol; }
      }
    }

    p.is_hidden = Boolean(p.hidden_reason);
    if (p.hidden_reason) bump(stats.hidden, p.hidden_reason);
    bump(stats.classMoves, `${r.asset_class} -> ${p.to_class}${p.is_hidden ? ' (hidden)' : ''}`);
    proposals.push(p);
  }

  // Visible counts per top-level class after the change
  const visible = {};
  for (const p of proposals) if (!p.is_hidden) bump(visible, p.to_class);
  stats.visibleByClass = visible;
  stats.visibleTotal = Object.values(visible).reduce((a, b) => a + b, 0);
  stats.fx = Object.fromEntries(fx);

  fs.writeFileSync(path.join(OUT_DIR, 'proposals.jsonl'), proposals.map((p) => JSON.stringify(p)).join('\n'));
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(stats, null, 2));
  log(`done. visible ${stats.visibleTotal} of ${stats.total}; outputs in scripts/data/out/`);
}

main().catch((e) => { log('FAILED:', e?.message || e); process.exit(1); });

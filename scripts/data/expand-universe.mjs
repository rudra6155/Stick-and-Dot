// Grows the asset universe with real, live-priced listings, using the same
// quality rules as the refresh (scripts/data/lib/universe-rules.mjs).
//
//   node scripts/data/expand-universe.mjs            harvest + dry run, READ-ONLY
//   node scripts/data/expand-universe.mjs --apply    write the plan from the last dry run
//
// Sources:
//   - Yahoo screener, per exchange (equities) and per region (ETFs, mutual funds)
//   - SEC company_tickers_mf.json: every US registered mutual fund share class
//   - Nasdaq Trader symbol directory: every US-listed ETF
//   - rows already in the table but hidden as foreign / BSE / OTC copies of a
//     company we list: shown again as secondary listings of that company
//
// Every candidate needs a price from the last 14 days, a real name, and must not be
// a warrant, right, unit, structured product or indicative-value feed. A listing
// of a company we already list on its home market becomes a secondary listing
// (listing_type = 'secondary', canonical_ticker = the primary).
//
// --apply backs up every existing row it changes, and tags inserted rows with
// source = 'expand-<date>', so the whole run can be undone:
//   delete from asset_snapshots where source = 'expand-<date>';
//   node scripts/data/refresh-snapshots-restore.mjs <backup file>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import {
  setLogger, num, sleep, quoteAll, normCurrency, liveUsdRates, US_EXCHANGES, OTC_EXCHANGES,
  EXCHANGE_COUNTRY, decideClass, isWarrantLike, isIndicativeValue, isNasdaqDerivativeTicker,
  isStructuredProduct, isLseOrderBookCode, isNamed, MAX_PLAUSIBLE_CAP_USD, listingSize,
} from './lib/universe-rules.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.SB_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!URL_ || !KEY) throw new Error('NEXT_PUBLIC_SUPABASE_URL and SB_SECRET are required in .env');

const APPLY = process.argv.includes('--apply');
const OUT = path.join(ROOT, 'scripts', 'data', 'out');
fs.mkdirSync(OUT, { recursive: true });
const PLAN = path.join(OUT, 'expand-plan.jsonl');
const SUMMARY = path.join(OUT, 'expand-summary.json');
const RUN_TAG = `expand-${new Date().toISOString().slice(0, 10)}`;
const FRESH_MS = 14 * 864e5;

const db = createClient(URL_, KEY, { auth: { persistSession: false } });
const log = (...a) => {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync(path.join(OUT, 'expand-progress.log'), line + '\n');
};
setLogger(log);

// ─────────────────────────────────────────────────────────────
// Yahoo screener (the same public endpoint finance.yahoo.com uses)
// ─────────────────────────────────────────────────────────────
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36';
let session = null;
async function yahooSession() {
  const r1 = await fetch('https://fc.yahoo.com', { headers: { 'User-Agent': UA }, redirect: 'manual' });
  const cookie = (r1.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
  const crumb = await (await fetch('https://query1.finance.yahoo.com/v1/test/getcrumb', { headers: { 'User-Agent': UA, cookie } })).text();
  if (!cookie || !crumb || crumb.length > 40) throw new Error('could not open a Yahoo session');
  session = { cookie, crumb };
}

async function screenPage(quoteType, operands, offset) {
  const body = { size: 250, offset, sortField: 'intradayprice', sortType: 'DESC', quoteType, query: { operator: 'AND', operands }, userId: '', userIdType: 'guid' };
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      const r = await fetch(`https://query1.finance.yahoo.com/v1/finance/screener?crumb=${encodeURIComponent(session.crumb)}&lang=en-US&region=US&formatted=false`, {
        method: 'POST', headers: { 'User-Agent': UA, cookie: session.cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      if (r.status === 401) { await yahooSession(); continue; }
      if (r.status === 429 || r.status >= 500) { await sleep(3000 * attempt); continue; }
      const j = await r.json();
      const res = j.finance?.result?.[0];
      if (!res) throw new Error(j.finance?.error?.description || `HTTP ${r.status}`);
      return { total: res.total || 0, quotes: res.quotes || [] };
    } catch (e) {
      if (attempt === 6) throw e;
      await sleep(2000 * attempt);
    }
  }
  return { total: 0, quotes: [] };
}

// Yahoo serves at most 10,000 results per query, so big markets are split by price band.
const BANDS = [[0, 0.5], [0.5, 1], [1, 2], [2, 5], [5, 10], [10, 20], [20, 50], [50, 100], [100, 200], [200, 500], [500, 1000], [1000, 5000], [5000, 50000], [50000, 1e15]];
async function screenAll(quoteType, base, sink, label) {
  const first = await screenPage(quoteType, base, 0);
  if (first.total <= 9750) {
    first.quotes.forEach((q) => sink(q, label));
    for (let off = 250; off < first.total; off += 250) (await screenPage(quoteType, base, off)).quotes.forEach((q) => sink(q, label));
    return first.total;
  }
  const split = async (lo, hi) => {
    const ops = [...base, { operator: 'btwn', operands: ['intradayprice', lo, hi] }];
    const p = await screenPage(quoteType, ops, 0);
    if (p.total > 9750 && hi - lo > 1e-6) {
      const mid = lo + (hi - lo) / 2;
      await split(lo, mid); await split(mid, hi); return;
    }
    p.quotes.forEach((q) => sink(q, label));
    for (let off = 250; off < Math.min(p.total, 10000); off += 250) (await screenPage(quoteType, ops, off)).quotes.forEach((q) => sink(q, label));
  };
  for (const [lo, hi] of BANDS) await split(lo, hi);
  return first.total;
}

const EQUITY_EXCHANGES = [
  'NMS', 'NYQ', 'NGM', 'NCM', 'ASE', 'PCX', 'BTS', // United States (OTC is left out on purpose)
  'TOR', 'VAN', 'CNQ', 'NEO', // Canada
  'LSE', 'GER', 'FRA', 'BER', 'DUS', 'HAM', 'HAN', 'MUN', 'STU', 'PAR', 'AMS', 'BRU', 'LIS', 'MCE', 'MIL',
  'EBS', 'VIE', 'STO', 'CPH', 'HEL', 'OSL', 'ICE', 'ISE', 'ATH', 'IST', 'WSE', 'PRA', 'BUD', // Europe
  'TLV', 'SAU', 'DOH', 'JNB', 'CAI', // Middle East and Africa
  'NSI', 'BSE', 'KSC', 'KOE', 'JPX', 'SHH', 'SHZ', 'HKG', 'TAI', 'TWO', 'SES', 'KLS', 'JKT', 'SET', 'VSE', 'ASX', 'NZE', // Asia-Pacific
  'SAO', 'BUE', 'MEX', 'SGO', // Latin America
];
const FUND_REGIONS = ['us', 'in', 'gb', 'de', 'ca', 'au', 'jp', 'hk', 'fr', 'ch', 'sg', 'br', 'mx', 'es', 'it', 'nl', 'se', 'kr', 'tw', 'cn',
  'no', 'dk', 'fi', 'at', 'be', 'ie', 'pt', 'za', 'il', 'tr', 'sa', 'nz', 'th', 'my', 'id', 'cl', 'ar', 'pl'];

// ─────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────
const quoteTimeMs = (q) => {
  const t = q.regularMarketTime;
  if (typeof t === 'number') return t < 1e12 ? t * 1000 : t;
  const ms = t ? new Date(t).getTime() : NaN;
  return Number.isFinite(ms) ? ms : NaN;
};
const isLive = (q) => num(q.regularMarketPrice) > 0 && Date.now() - quoteTimeMs(q) < FRESH_MS;

// Company key: the name without punctuation and depositary-receipt markers, so
// "Apple Inc. CDR (CAD Hedged)" and "Apple Inc." group together.
const nameKey = (name) => String(name || '').toLowerCase()
  .replace(/\(?\b(cad|usd|eur|gbp|chf)\s+hedged\)?/g, ' ')
  .replace(/\b(cdrs?|bdrs?|drcs?|adrs?|gdrs?|nvdr|depositary receipts?|depository receipts?)\b/g, ' ')
  .replace(/[^a-z0-9]/g, '');

// A new ETF keeps a thematic class only when its name is unambiguous.
const STRICT_BOND = /\bbonds?\b|treasur|fixed income|municipal|\bmuni\b|\btips\b|\bgilts?\b|floating rate|high yield|investment grade|t-bill|aggregate bond/i;
const STRICT_COMMODITY = /\b(gold|silver|platinum|palladium|bullion|crude oil|natural gas|commodit(y|ies))\b/i;
const STRICT_REIT = /\breits?\b|real estate/i;
// Yahoo types some new ETFs and ETNs as EQUITY; their names give them away.
const FUND_NAME = /\b(ETF|ETN|ETP|ETC)s?\b|exchange[- ]traded|\bindex fund\b|\bmutual fund\b/i;
/**
 * Class for an EQUITY-typed listing that is really a fund, or null. Shanghai 5xxxxx and
 * Shenzhen 15xxxx/16xxxx codes are exchange-traded funds; Shanghai 508xxx and Shenzhen
 * 18xxxx are infrastructure REITs.
 */
export function fundClassForEquity(name, ticker) {
  if (/^508\d{3}\.SS$/.test(ticker) || /^18\d{4}\.SZ$/.test(ticker)) return 'REIT';
  if (/^5\d{5}\.SS$/.test(ticker) || /^1[56]\d{4}\.SZ$/.test(ticker) || FUND_NAME.test(name)) return etfThemeClass(name);
  return null;
}
/** Asset class for a new listing; exported so a saved plan can be re-checked. */
export function classifyNewListing(q, ticker) {
  const name = q.longName || q.shortName || '';
  const fundClass = q.quoteType === 'EQUITY' ? fundClassForEquity(name, ticker) : null;
  if (fundClass) return fundClass;
  const guess = q.quoteType === 'ETF' ? etfThemeClass(name) : '';
  return decideClass({ asset_class: guess, ticker, industry: '' }, q);
}
export function etfThemeClass(name) {
  if (/\bmin(ers|ing)\b|equity|equities|stocks?\b/i.test(name)) return 'ETF';
  if (STRICT_BOND.test(name)) return 'Bond';
  if (STRICT_REIT.test(name)) return 'REIT';
  if (STRICT_COMMODITY.test(name)) return 'Commodity';
  return 'ETF';
}

// Which new listings are added. The harvest finds far more live listings than are
// useful (300,000+), most of them other countries' share classes of the same funds
// or foreign companies quoted on secondary venues. Kept:
//   - primary equity listings, except on venues that mostly quote foreign companies
//     (German regional exchanges, Frankfurt, Xetra, Vienna, B3 BDRs, Cboe Canada CDRs)
//   - primary ETF listings, except German regional venues and Cboe's pan-European
//     and Australian trading venues (mostly duplicate quotes)
//   - US registered mutual funds and money-market funds (SEC registry) and Indian
//     mutual funds; other countries' mutual funds are left out
//   - no new secondary listings: existing cross-listings are shown instead
const FOREIGN_HEAVY_EQUITY = new Set(['DUS', 'HAM', 'HAN', 'MUN', 'STU', 'BER', 'FRA', 'GER', 'VIE', 'SAO', 'NEO']);
const DUPLICATE_ETF_VENUES = new Set(['DUS', 'HAM', 'HAN', 'MUN', 'STU', 'BER', 'FRA', 'CXE', 'DXE', 'CXA']);
export function includeNewListing(p) {
  if (p.listing_type !== 'primary') return false;
  const [, kind, type, where] = p.source.split(':');
  if (kind === 'registry') return true;
  if (type === 'MUTUALFUND') return where === 'in';
  if (type === 'ETF') return !DUPLICATE_ETF_VENUES.has(p.exchange);
  if (type === 'EQUITY') return !FOREIGN_HEAVY_EQUITY.has(p.exchange);
  return false;
}

async function readAllRows() {
  const cols = 'id, ticker, asset_class, is_hidden, hidden_reason, canonical_ticker, country, market_cap_usd, quote_type, exchange, short_name, price';
  const rows = [];
  for (let last = 0; ;) {
    const { data, error } = await db.from('asset_snapshots').select(cols).gt('id', last).order('id').limit(1000);
    if (error) throw new Error(`read failed after id ${last}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  return rows;
}

function readNames() {
  // Names from the last full refresh (Yahoo longName per ticker).
  const file = path.join(OUT, 'proposals.jsonl');
  const names = new Map();
  if (!fs.existsSync(file)) return names;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    const p = JSON.parse(line);
    if (p.long_name) names.set(p.ticker, p.long_name);
  }
  return names;
}

async function fetchText(url) {
  const r = await fetch(url, { headers: { 'User-Agent': 'FinanceHub data script (research)' } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.text();
}

// ─────────────────────────────────────────────────────────────
// Dry run
// ─────────────────────────────────────────────────────────────
async function dryRun() {
  fs.writeFileSync(path.join(OUT, 'expand-progress.log'), '');
  log('reading asset_snapshots (read-only)…');
  const rows = await readAllRows();
  const byTicker = new Map();
  for (const r of rows) if (!byTicker.has(r.ticker) || !r.is_hidden) byTicker.set(r.ticker, r);
  const names = readNames();
  log(`read ${rows.length} rows, ${names.size} stored names`);

  // 1. Harvest candidates
  await yahooSession();
  const cand = new Map(); // symbol -> { q, sources:Set }
  const sink = (q, label) => {
    if (!q?.symbol) return;
    const c = cand.get(q.symbol) || { q, sources: new Set() };
    c.sources.add(label);
    cand.set(q.symbol, c);
  };
  const totals = {};
  for (const ex of EQUITY_EXCHANGES) {
    totals[`EQUITY ${ex}`] = await screenAll('EQUITY', [{ operator: 'eq', operands: ['exchange', ex] }], sink, `screener:EQUITY:${ex}`);
    log(`EQUITY ${ex}: ${totals[`EQUITY ${ex}`]} (candidates ${cand.size})`);
  }
  for (const qt of ['ETF', 'MUTUALFUND']) for (const rg of FUND_REGIONS) {
    if (qt === 'MUTUALFUND' && rg === 'us') continue; // US funds come from the SEC registry below
    totals[`${qt} ${rg}`] = await screenAll(qt, [{ operator: 'eq', operands: ['region', rg] }], sink, `screener:${qt}:${rg}`);
    log(`${qt} ${rg}: ${totals[`${qt} ${rg}`]} (candidates ${cand.size})`);
  }

  // Registries: SEC mutual funds and Nasdaq Trader ETFs, quoted directly.
  const registry = new Set();
  const sec = JSON.parse(await fetchText('https://www.sec.gov/files/company_tickers_mf.json'));
  for (const r of sec.data || []) if (r[3]) registry.add(String(r[3]).trim().toUpperCase());
  const secCount = registry.size;
  for (const file of ['nasdaqlisted.txt', 'otherlisted.txt']) {
    const lines = (await fetchText(`https://www.nasdaqtrader.com/dynamic/SymDir/${file}`)).split(/\r?\n/);
    const head = lines[0].split('|');
    const iSym = 0, iEtf = head.indexOf('ETF'), iTest = head.indexOf('Test Issue');
    for (const l of lines.slice(1)) {
      const f = l.split('|');
      if (f.length < head.length || f[iTest] === 'Y' || f[iEtf] !== 'Y') continue;
      registry.add(f[iSym].replace('.', '-'));
    }
  }
  log(`registries: ${secCount} SEC fund classes + ETFs = ${registry.size} symbols`);
  const toQuote = [...registry].filter((s) => !cand.has(s) && !byTicker.has(s) && /^[A-Z0-9.\-]+$/.test(s));
  const regQuotes = await quoteAll(toQuote);
  for (const q of regQuotes.values()) sink(q, OTC_EXCHANGES.has(q.exchange) ? 'registry:otc' : 'registry');

  // Existing hidden copies of a company we list, and hidden money-market funds.
  const REVIVE = new Set(['foreign_cross_listing', 'secondary_listing_bse', 'otc_copy_of_primary_listing', 'unsupported_type_MONEYMARKET']);
  const revive = rows.filter((r) => r.is_hidden && REVIVE.has(r.hidden_reason));
  const structuredVisible = rows.filter((r) => !r.is_hidden && isStructuredProduct(r.ticker));
  const reviveQuotes = await quoteAll([...new Set(revive.map((r) => r.ticker))]);
  log(`revive check: ${revive.length} hidden rows, ${reviveQuotes.size} quoted; ${structuredVisible.length} visible structured products to hide`);

  // FX for traded-value comparisons and USD caps
  const currencies = new Set();
  for (const { q } of cand.values()) currencies.add(normCurrency(q.currency).currency);
  for (const q of reviveQuotes.values()) currencies.add(normCurrency(q.currency).currency);
  const fx = await liveUsdRates(currencies);
  const tradedUsd = (q) => {
    const { currency, divisor } = normCurrency(q.currency);
    return ((q.regularMarketPrice || 0) / divisor) * (q.regularMarketVolume || 0) * (fx.get(currency) || 0);
  };

  // 2. Filter new candidates
  const reject = {};
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
  const fresh = [];
  for (const [sym, { q, sources }] of cand) {
    if (byTicker.has(sym)) { bump(reject, 'already_in_table'); continue; }
    const row = { ticker: sym, short_name: q.shortName || '' };
    if (!['EQUITY', 'ETF', 'MUTUALFUND', 'MONEYMARKET'].includes(q.quoteType)) { bump(reject, `type_${q.quoteType}`); continue; }
    if (OTC_EXCHANGES.has(q.exchange)) { bump(reject, 'otc_venue'); continue; }
    if (!isLive(q)) { bump(reject, 'no_price_in_14_days'); continue; }
    if (!isNamed(q)) { bump(reject, 'unnamed'); continue; }
    if (isStructuredProduct(sym)) { bump(reject, 'structured_product'); continue; }
    if (sym.startsWith('^')) { bump(reject, 'index_value_feed'); continue; }
    // Thai depositary-receipt codes (e.g. "OIL03_DR OIL#PI") carry no readable name.
    if (/_DR\b/.test(`${q.longName || ''} ${q.shortName || ''}`)) { bump(reject, 'coded_depositary_receipt'); continue; }
    if (isIndicativeValue(row, q)) { bump(reject, 'indicative_value'); continue; }
    if (q.quoteType === 'EQUITY' && (isWarrantLike(row, q) || isNasdaqDerivativeTicker(sym, q))) { bump(reject, 'warrant_right_unit'); continue; }
    fresh.push({ sym, q, sources: [...sources] });
  }
  log(`new candidates passing the rules: ${fresh.length}`);

  // 3. Primary or secondary: group new listings with the companies we already list.
  const existingPrimary = new Map(); // key -> row (largest USD cap among visible primaries)
  for (const r of rows) {
    if (r.is_hidden || r.canonical_ticker) continue;
    const key = nameKey(names.get(r.ticker) || '');
    if (!key || key.length < 3) continue;
    const prev = existingPrimary.get(key);
    if (!prev || (r.market_cap_usd || 0) > (prev.market_cap_usd || 0)) existingPrimary.set(key, r);
  }
  const groups = new Map();
  for (const f of fresh) {
    const key = nameKey(f.q.longName || f.q.shortName);
    f.key = key;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  for (const [key, list] of groups) {
    const existing = key.length >= 3 ? existingPrimary.get(key) : null;
    const venues = list.filter((f) => !OTC_EXCHANGES.has(f.q.exchange));
    const home = existing ? null : (venues.length ? venues : list).reduce((a, b) => (tradedUsd(b.q) > tradedUsd(a.q) ? b : a));
    for (const f of list) {
      const keepPrimary = (!existing && f === home) || US_EXCHANGES.has(f.q.exchange) || f.q.exchange === 'NSI';
      if (keepPrimary || key.length < 3) { f.listing_type = 'primary'; f.canonical = null; }
      else { f.listing_type = 'secondary'; f.canonical = existing ? existing.ticker : home.sym; }
    }
  }
  // LSE international order book codes only make sense as secondaries.
  const finalNew = fresh.filter((f) => !(isLseOrderBookCode(f.sym) && f.listing_type === 'primary'));

  // 4. Build the plan
  const plan = [];
  const add = {};
  const capOf = (q) => {
    const { currency } = normCurrency(q.currency);
    const cap = listingSize(q);
    const rate = fx.get(currency);
    const usd = cap && rate ? Math.round(cap * rate) : null;
    return { cap, usd: usd && usd <= MAX_PLAUSIBLE_CAP_USD ? usd : null };
  };
  const excluded = [];
  for (const f of finalNew) {
    const q = f.q;
    const name = q.longName || q.shortName;
    const assetClass = classifyNewListing(q, f.sym);
    const { currency, divisor } = normCurrency(q.currency);
    const { cap, usd } = capOf(q);
    const v = (x) => (num(x) !== null ? x / divisor : null);
    plan.push({
      op: 'insert', ticker: f.sym, asset_class: assetClass, short_name: name, quote_type: q.quoteType, exchange: q.exchange || null,
      currency, price: q.regularMarketPrice / divisor, market_cap: cap, market_cap_usd: usd,
      high_52_week: v(q.fiftyTwoWeekHigh), low_52_week: v(q.fiftyTwoWeekLow), ma_50_day: v(q.fiftyDayAverage), ma_200_day: v(q.twoHundredDayAverage),
      pe_ratio: num(q.trailingPE), forward_pe: num(q.forwardPE), price_to_book: num(q.priceToBook),
      dividend_yield: num(q.dividendYield), dividend_rate: num(q.trailingAnnualDividendRate),
      trailing_eps: num(q.epsTrailingTwelveMonths), forward_eps: num(q.epsForward),
      country: EXCHANGE_COUNTRY[q.exchange] || (US_EXCHANGES.has(q.exchange) ? 'United States' : q.exchange === 'NSI' || q.exchange === 'BSE' ? 'India' : null),
      listing_type: f.listing_type, canonical_ticker: f.canonical, source: `${RUN_TAG}:${f.sources[0]}`,
    });
    if (!includeNewListing(plan[plan.length - 1])) { excluded.push(plan.pop()); continue; }
    bump(add, `${assetClass} ${f.listing_type}`);
  }

  const upd = {};
  for (const r of revive) {
    const q = reviveQuotes.get(r.ticker);
    if (!q || !isLive(q)) { bump(upd, `stay_hidden ${r.hidden_reason}`); continue; }
    if (r.hidden_reason === 'unsupported_type_MONEYMARKET') {
      plan.push({ op: 'update', id: r.id, ticker: r.ticker, set: { is_hidden: false, hidden_reason: null, asset_class: 'Mutual Fund', listing_type: 'primary' } });
      bump(upd, 'money_market_shown');
      continue;
    }
    if (!r.canonical_ticker || !byTicker.has(r.canonical_ticker) || byTicker.get(r.canonical_ticker).is_hidden) { bump(upd, 'stay_hidden no_visible_primary'); continue; }
    plan.push({ op: 'update', id: r.id, ticker: r.ticker, set: { is_hidden: false, hidden_reason: null, listing_type: 'secondary' } });
    bump(upd, `secondary_shown ${r.hidden_reason}`);
  }
  for (const r of structuredVisible) {
    plan.push({ op: 'update', id: r.id, ticker: r.ticker, set: { is_hidden: true, hidden_reason: 'warrant_right_or_unit' } });
    bump(upd, 'structured_hidden');
  }
  // Every visible mutual fund moves to Funds > Mutual Fund.
  for (const r of rows) {
    if (r.is_hidden || !['MUTUALFUND', 'MONEYMARKET'].includes(r.quote_type) || ['Mutual Fund', 'REIT', 'Commodity'].includes(r.asset_class)) continue;
    plan.push({ op: 'update', id: r.id, ticker: r.ticker, set: { asset_class: 'Mutual Fund' } });
    bump(upd, `reclass ${r.asset_class} -> Mutual Fund`);
  }

  // Index-value feeds filed as funds (^BND is a NAV index, not a fund), and OTC shell
  // companies Yahoo types as funds, priced under one cent.
  for (const r of rows) {
    if (r.is_hidden || !['ETF', 'MUTUALFUND', 'MONEYMARKET'].includes(r.quote_type)) continue;
    if (r.ticker.startsWith('^')) {
      plan.push({ op: 'update', id: r.id, ticker: r.ticker, set: { is_hidden: true, hidden_reason: 'indicative_value_feed' } });
      bump(upd, 'index_value_feed_hidden');
    } else if (OTC_EXCHANGES.has(r.exchange) && Number(r.price) < 0.01) {
      plan.push({ op: 'update', id: r.id, ticker: r.ticker, set: { is_hidden: true, hidden_reason: 'otc_shell_not_a_fund' } });
      bump(upd, 'otc_shell_hidden');
    }
  }

  // Existing equity rows that are really funds (same rule as for new listings).
  for (const r of rows) {
    if (r.is_hidden || r.quote_type !== 'EQUITY' || !['US Stock', 'Indian Stock', 'International', 'Stock', 'Equity'].includes(r.asset_class)) continue;
    const cls = fundClassForEquity(names.get(r.ticker) || r.short_name || '', r.ticker);
    if (!cls || cls === r.asset_class) continue;
    plan.push({ op: 'update', id: r.id, ticker: r.ticker, set: { asset_class: cls } });
    bump(upd, `reclass ${r.asset_class} -> ${cls} (fund typed as equity)`);
  }

  // 5. Projected visible total
  const visibleNow = rows.filter((r) => !r.is_hidden).length;
  const shown = plan.filter((p) => p.op === 'update' && p.set.is_hidden === false).length;
  const hidden = plan.filter((p) => p.op === 'update' && p.set.is_hidden === true).length;
  const inserts = plan.filter((p) => p.op === 'insert');
  const summary = {
    run: RUN_TAG, visibleNow, inserts: inserts.length, shown, hidden,
    projectedVisible: visibleNow + inserts.length + shown - hidden,
    projectedPrimary: visibleNow - rows.filter((r) => !r.is_hidden && r.canonical_ticker).length - hidden + inserts.filter((p) => p.listing_type === 'primary').length + plan.filter((p) => p.op === 'update' && p.set.listing_type === 'primary').length,
    insertsByClass: add, updates: upd, rejected: reject, screenerTotals: totals,
    samples: Object.fromEntries(Object.keys(add).map((k) => [k, inserts.filter((p) => `${p.asset_class} ${p.listing_type}` === k).sort(() => Math.random() - 0.5).slice(0, 8).map((p) => `${p.ticker} | ${p.short_name} | ${p.exchange} | ${p.price} ${p.currency}${p.canonical_ticker ? ' -> ' + p.canonical_ticker : ''}`)])),
  };
  summary.excludedByPolicy = excluded.length;
  fs.writeFileSync(PLAN, plan.map((p) => JSON.stringify(p)).join('\n'));
  fs.writeFileSync(path.join(OUT, 'expand-excluded.jsonl'), excluded.map((p) => JSON.stringify(p)).join('\n'));
  fs.writeFileSync(SUMMARY, JSON.stringify(summary, null, 2));
  log(`plan: ${inserts.length} inserts, ${shown} shown, ${hidden} hidden; projected visible ${summary.projectedVisible}. See ${SUMMARY}`);
}

// ─────────────────────────────────────────────────────────────
// Apply
// ─────────────────────────────────────────────────────────────
async function apply() {
  if (!fs.existsSync(PLAN)) throw new Error('no plan: run the dry run first');
  const plan = fs.readFileSync(PLAN, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const updates = plan.filter((p) => p.op === 'update');
  const inserts = plan.filter((p) => p.op === 'insert');
  const now = new Date().toISOString();

  // Backup of every existing row the plan changes
  const cols = 'id, ticker, asset_class, is_hidden, hidden_reason, canonical_ticker, listing_type';
  const backup = [];
  const ids = updates.map((u) => u.id);
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await db.from('asset_snapshots').select(cols).in('id', ids.slice(i, i + 500));
    if (error) throw new Error(`backup read failed: ${error.message}`);
    backup.push(...data);
  }
  const backupFile = path.join(OUT, `backup-${now.replace(/[:.]/g, '-')}-expand.jsonl`);
  fs.writeFileSync(backupFile, backup.map((r) => JSON.stringify(r)).join('\n'));
  log(`backup of ${backup.length} rows: ${backupFile}`);

  // Updates, grouped by identical change so each group is one statement per 500 ids
  const groups = new Map();
  for (const u of updates) {
    const k = JSON.stringify(u.set);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(u.id);
  }
  let updated = 0;
  for (const [k, list] of groups) {
    const set = JSON.parse(k);
    for (let i = 0; i < list.length; i += 500) {
      const chunk = list.slice(i, i + 500);
      let error;
      for (let a = 1; a <= 4; a++) {
        ({ error } = await db.from('asset_snapshots').update(set).in('id', chunk));
        if (!error) break;
        await sleep(2000 * a);
      }
      if (error) throw new Error(`update failed (${k}): ${error.message}. Restore from ${backupFile}`);
      updated += chunk.length;
    }
    log(`updated ${updated}/${updates.length}`);
  }

  // Inserts, skipping any ticker that appeared since the dry run
  let inserted = 0;
  for (let i = 0; i < inserts.length; i += 500) {
    const chunk = inserts.slice(i, i + 500);
    const { data: exist, error: e1 } = await db.from('asset_snapshots').select('ticker').in('ticker', chunk.map((c) => c.ticker));
    if (e1) throw new Error(`pre-insert check failed: ${e1.message}`);
    const have = new Set(exist.map((r) => r.ticker));
    const rowsOut = chunk.filter((c) => !have.has(c.ticker)).map(({ op, ...r }) => ({ ...r, is_hidden: false, hidden_reason: null, fetched_at: now, refreshed_at: now }));
    if (!rowsOut.length) continue;
    let error;
    for (let a = 1; a <= 4; a++) {
      ({ error } = await db.from('asset_snapshots').insert(rowsOut));
      if (!error) break;
      await sleep(2000 * a);
    }
    if (error) throw new Error(`insert failed at ${i}: ${error.message}. Undo: delete rows with source like '${RUN_TAG}%'`);
    inserted += rowsOut.length;
    if (inserted % 10000 < 500) log(`inserted ${inserted}/${inserts.length}`);
  }
  log(`done: ${updated} updated, ${inserted} inserted. Backup ${backupFile}`);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) (APPLY ? apply() : dryRun()).catch((e) => { log('FAILED:', e?.message || e); process.exit(1); });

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
import { setLogger, num, sleep, quoteBatch, quoteAll, MINOR_UNITS, normCurrency, liveUsdRates, US_EXCHANGES, OTC_EXCHANGES, INDIAN_EXCHANGES, EXCHANGE_COUNTRY, stockClass, isReitName, WARRANT_NAME, isWarrantLike, isIndicativeValue, fundName, BOND_FUND, COMMODITY_FUND, REIT_FUND, RATE_FUTURES, FX_FUTURES, INDEX_FUTURES, decideClass, NASDAQ_EXCHANGES, isNasdaqDerivativeTicker, isStructuredProduct, isLseOrderBookCode, isNamed, isStaleQuote, MAX_PLAUSIBLE_CAP_USD } from './lib/universe-rules.mjs';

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

const log = (...a) => {
  const line = `[${new Date().toISOString()}] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync(path.join(OUT_DIR, 'progress.log'), line + '\n');
};
setLogger(log);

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
// 5. Main
// ─────────────────────────────────────────────────────────────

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
      if (!['EQUITY', 'ETF', 'MUTUALFUND', 'MONEYMARKET', 'CRYPTOCURRENCY', 'CURRENCY', 'FUTURE', 'INDEX'].includes(q.quoteType)) hide(`unsupported_type_${q.quoteType}`);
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

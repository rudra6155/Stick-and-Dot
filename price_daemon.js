require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const YahooFinance = require('yahoo-finance2').default;
const yahooFinance = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

// Keeps visible asset_snapshots rows current: price, local and USD market cap,
// 52-week range, moving averages. Same conventions as scripts/data/refresh-snapshots-*:
//  - price and ranges in the listing's major currency unit (pence -> pounds)
//  - market_cap in that currency; market_cap_usd at live Yahoo FX
//  - frozen feeds (no trade for 30 days) are skipped, never stamped as fresh
// Classification and hiding are not changed here; rerun the reviewed refresh for that.
//
// Usage: npm run daemon            (loops forever, a full pass then 30 s pause)
//        node price_daemon.js --once  (one pass, then exit)
//        node price_daemon.js --once --dry-run  (no writes; prints a sample)

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://riszdsmtfijmwsylbmcf.supabase.co';
const supabaseKey = process.env.SB_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!supabaseKey) {
  console.error('Missing Supabase service key: set SB_SECRET in .env locally, or as a repository secret for the GitHub workflow.');
  process.exit(1);
}
const supabase = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });

const ONCE = process.argv.includes('--once');
const DRY_RUN = process.argv.includes('--dry-run');
// --shard=i/n refreshes only rows with id % n === i, so n jobs can split a pass.
const SHARD = (() => {
  const a = process.argv.find((x) => x.startsWith('--shard='));
  if (!a) return null;
  const [i, n] = a.slice(8).split('/').map(Number);
  if (!Number.isInteger(i) || !Number.isInteger(n) || n < 1 || i < 0 || i >= n) throw new Error('--shard must be i/n with 0 <= i < n');
  return { i, n };
})();
const QUOTE_WORKERS = 3;
const STALE_MS = 30 * 24 * 3600 * 1000;
const MAX_PLAUSIBLE_CAP_USD = 6e12;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const MINOR_UNITS = {
  GBp: { currency: 'GBP', divisor: 100 },
  GBX: { currency: 'GBP', divisor: 100 },
  ILA: { currency: 'ILS', divisor: 100 },
  ZAc: { currency: 'ZAR', divisor: 100 },
  ZAC: { currency: 'ZAR', divisor: 100 },
  USX: { currency: 'USD', divisor: 100 },
};
const normCurrency = (raw) => {
  const c = String(raw || 'USD');
  return MINOR_UNITS[c] || { currency: c.toUpperCase(), divisor: 1 };
};

async function fetchQuotesWithRetry(batch, maxRetries = 3) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      const quotes = await yahooFinance.quote(batch, {}, { validateResult: false });
      return Array.isArray(quotes) ? quotes : quotes ? [quotes] : [];
    } catch (err) {
      const msg = String(err && err.message || err);
      const rateLimited = /429|too many requests|rate limit/i.test(msg);
      if (attempt === maxRetries) {
        console.error(`[Yahoo] batch failed after ${maxRetries} attempts: ${msg}`);
        return [];
      }
      const wait = rateLimited ? Math.min(2000 * 2 ** (attempt - 1), 60000) : 1000 * attempt;
      console.warn(`[Yahoo] attempt ${attempt} failed (${msg}); retrying in ${wait} ms`);
      await sleep(wait);
    }
  }
  return [];
}

/** USD per one unit of each currency, live from Yahoo. */
async function liveUsdRates(currencies) {
  const rates = new Map([['USD', 1]]);
  const pairs = [...currencies].filter((c) => c && c !== 'USD').map((c) => `${c}USD=X`);
  for (let i = 0; i < pairs.length; i += 50) {
    for (const q of await fetchQuotesWithRetry(pairs.slice(i, i + 50))) {
      const p = num(q && q.regularMarketPrice);
      if (p && p > 0) rates.set(String(q.symbol).slice(0, 3), p);
    }
  }
  return rates;
}

async function readVisibleRows() {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('asset_snapshots')
      .select('id, ticker, price, market_cap_usd')
      .eq('is_hidden', false)
      .order('id', { ascending: true })
      .range(from, from + 999);
    if (error) throw new Error(`read failed at ${from}: ${error.message}`);
    rows.push(...data.filter((r) => r.ticker && (!SHARD || r.id % SHARD.n === SHARD.i)));
    if (data.length < 1000) break;
  }
  return rows;
}

/** One row update from a quote, or null when the quote is unusable. */
function toPayload(id, q, rates, now) {
  const raw = num(q.regularMarketPrice);
  if (!raw || raw <= 0) return null;
  const t = q.regularMarketTime ? new Date(q.regularMarketTime).getTime() : NaN;
  if (Number.isFinite(t) && Date.now() - t > STALE_MS) return null; // frozen feed
  const { currency, divisor } = normCurrency(q.currency);
  // No currency from Yahoo: keep the stored one. Assuming dollars once showed Eli Lilly's
  // Santiago line at "$1,427,900".
  const rate = q.currency ? rates.get(currency) : undefined;
  // Shares: market cap. Funds have none; USD funds use net assets as their size
  // (other currencies' net-asset units are unreliable in Yahoo's data).
  const isFund = ['ETF', 'MUTUALFUND', 'MONEYMARKET'].includes(q.quoteType);
  const capLocal = num(q.marketCap) && q.marketCap > 0
    ? q.marketCap
    : isFund && q.currency === 'USD' && num(q.netAssets) >= 1e6 ? q.netAssets : null;
  const capUsd = capLocal && rate ? Math.round(capLocal * rate) : null;
  const scaled = (v) => (num(v) !== null ? v / divisor : undefined);
  const p = {
    id,
    ticker: q.symbol,
    price: raw / divisor,
    currency,
    market_cap: capLocal,
    market_cap_usd: capUsd && capUsd < MAX_PLAUSIBLE_CAP_USD ? capUsd : null,
    high_52_week: scaled(q.fiftyTwoWeekHigh),
    low_52_week: scaled(q.fiftyTwoWeekLow),
    ma_50_day: scaled(q.fiftyDayAverage),
    ma_200_day: scaled(q.twoHundredDayAverage),
    fetched_at: now,
    refreshed_at: now,
  };
  // No cap (funds, futures) or no FX rate this pass: keep the stored value.
  if (!q.currency) delete p.currency;
  if (p.market_cap === null) delete p.market_cap;
  if (p.market_cap_usd === null) delete p.market_cap_usd;
  return p;
}

/**
 * Market value guard. When the value jumps more than 3x overnight while the price moved
 * less than 50%, one of the two is a feed error (Yahoo once valued Uniper at $423B on a
 * wrong share count). Keep whichever value is closer to price x shares, so a glitch is
 * held back and a correction from Yahoo still gets through. Returns true when it held.
 */
function holdCapJump(p, stored, q) {
  const fresh = p.market_cap_usd, old = stored && stored.market_cap_usd;
  if (!fresh || !old || !stored.price || !p.market_cap) return false;
  const jump = Math.max(fresh, old) / Math.min(fresh, old);
  const move = Math.max(p.price, stored.price) / Math.min(p.price, stored.price);
  if (jump <= 3 || move >= 1.5) return false;
  const shares = num(q.sharesOutstanding);
  if (shares && shares > 0) {
    const psUsd = p.price * shares * (fresh / p.market_cap);
    if (Math.abs(Math.log(fresh / psUsd)) <= Math.abs(Math.log(old / psUsd))) return false;
  }
  delete p.market_cap;
  delete p.market_cap_usd;
  return true;
}

/** Share-type rows whose value is far from price x shares, for the nightly log only. */
function capOutliers(payloads, quoteBySymbol) {
  const out = [];
  for (const p of payloads) {
    const q = quoteBySymbol.get(p.ticker);
    const shares = q && q.quoteType === 'EQUITY' && num(q.sharesOutstanding);
    if (!shares || !p.market_cap) continue;
    const ratio = p.market_cap / (p.price * shares);
    if (ratio > 5 || ratio < 0.2) out.push({ ticker: p.ticker, ratio: +ratio.toFixed(1), usdB: Math.round((p.market_cap_usd || 0) / 1e9) });
  }
  return out.sort((a, b) => b.usdB - a.usdB);
}

async function runPass() {
  const rows = await readVisibleRows();
  const idsByTicker = new Map();
  const storedById = new Map(rows.map((r) => [r.id, r]));
  for (const r of rows) {
    if (!idsByTicker.has(r.ticker)) idsByTicker.set(r.ticker, []);
    idsByTicker.get(r.ticker).push(r.id);
  }
  const tickers = [...idsByTicker.keys()];
  console.log(`${tickers.length} visible tickers (${rows.length} rows)${SHARD ? ` in shard ${SHARD.i}/${SHARD.n}` : ''}`);
  // Quote everything first so FX can be fetched once for the whole pass.
  const quotes = [];
  const batches = [];
  for (let i = 0; i < tickers.length; i += 100) batches.push(tickers.slice(i, i + 100));
  let next = 0;
  let finished = 0;
  const worker = async () => {
    while (next < batches.length) {
      const b = batches[next++];
      quotes.push(...(await fetchQuotesWithRetry(b)));
      if (++finished % 100 === 0) console.log(`quoted ${finished}/${batches.length} batches`);
      await sleep(100);
    }
  };
  await Promise.all(Array.from({ length: QUOTE_WORKERS }, worker));
  const rates = await liveUsdRates(new Set(quotes.map((q) => normCurrency(q && q.currency).currency)));

  const now = new Date().toISOString();
  const payloads = [];
  let skipped = 0;
  const held = [];
  const quoteBySymbol = new Map();
  for (const q of quotes) {
    if (!q || !q.symbol) continue;
    quoteBySymbol.set(q.symbol, q);
    for (const id of idsByTicker.get(q.symbol) || []) {
      const p = toPayload(id, q, rates, now);
      if (!p) { skipped++; continue; }
      if (holdCapJump(p, storedById.get(id), q)) held.push(p.ticker);
      payloads.push(p);
    }
  }
  if (held.length) console.log(`market value jumps held back: ${held.length} (${held.slice(0, 15).join(', ')})`);
  const outliers = capOutliers(payloads, quoteBySymbol);
  console.log(`market value far from price x shares: ${outliers.length} share rows; largest ${JSON.stringify(outliers.slice(0, 10))}`);
  // Every row in a batch must carry the same keys, so a missing value is sent
  // as null only for columns that always come from the quote.
  for (const p of payloads) {
    for (const k of ['high_52_week', 'low_52_week', 'ma_50_day', 'ma_200_day']) if (p[k] === undefined) delete p[k];
  }

  if (DRY_RUN) {
    const sample = payloads.filter((p) => ['AAPL', 'RELIANCE.NS', 'SHEL.L', '7203.T', 'BTC-USD'].includes(p.ticker));
    console.log(`dry run: ${payloads.length} rows would update, ${skipped} skipped (frozen or no price)`);
    console.log(JSON.stringify(sample, null, 1));
    return;
  }

  // Group by key set so PostgREST never fills an absent column with null.
  const groups = new Map();
  for (const p of payloads) {
    const k = Object.keys(p).sort().join(',');
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(p);
  }
  let done = 0;
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i += 500) {
      const batch = list.slice(i, i + 500);
      const { error } = await supabase.from('asset_snapshots').upsert(batch, { onConflict: 'id' });
      if (error) console.error(`upsert error: ${error.message}`);
      else done += batch.length;
    }
  }
  console.log(`pass done: ${done} rows updated, ${skipped} skipped`);

  // Other-exchange listings carry their company's market value from the main listing;
  // Yahoo's per-exchange figure is often wrong. Safe to run from every shard.
  const { data: synced, error: syncErr } = await supabase.rpc('sync_secondary_market_caps');
  if (syncErr) console.error(`secondary market value sync failed: ${syncErr.message}`);
  else console.log(`secondary market values synced: ${synced} rows`);
}

async function runDaemon() {
  console.log('Live price daemon starting');
  do {
    try {
      await runPass();
    } catch (err) {
      console.error('Daemon pass failed:', err && err.message || err);
      if (ONCE) process.exitCode = 1;
      else await sleep(5000);
    }
    if (!ONCE) await sleep(30000);
  } while (!ONCE);
}

if (require.main === module) runDaemon();

module.exports = { runDaemon, fetchQuotesWithRetry, toPayload, normCurrency, holdCapJump };

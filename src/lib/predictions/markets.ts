import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { getCurrencySymbol } from '@/lib/asset-utils';
import { getLiveQuotes, type LiveQuote } from '@/lib/live-quotes';
import type { MarketCategory, PredictionEvent } from '@/utils/sportsData';
import {
  addDays, daysBetween, formatYmd, lastWeekdayOfMonth, lastWeekdayOfQuarter,
  weekday, ymdIn, zonedTime,
} from '@/lib/predictions/time';

/**
 * Prediction markets. Every market carries a rule the server can settle
 * automatically:
 *  - price markets settle on the asset's daily close from Yahoo Finance,
 *  - football in-play markets settle on the API-Football full-time score,
 *  - bookmaker markets settle on The Odds API final score.
 * Nothing here is curated by hand, and no market claims a news source.
 */

export type MarketRule =
  | { kind: 'price'; ticker: string; op: 'above' | 'below'; target: number; date: string }
  | { kind: 'football'; fixtureId: number; picks: Record<string, 'home' | 'draw' | 'away'> }
  | { kind: 'oddsapi'; sportKey: string; eventId: string; home: string; away: string };

export type ServerMarket = PredictionEvent & { rule: MarketRule };

const BOOK_MARGIN = 0.05;
const YEAR_MS = 365.25 * 24 * 3600 * 1000;

/** Decimal odds for a probability, with a 5% margin, capped to 1.01-50. */
export function oddsFor(p: number): number {
  if (!(p > 0)) return 50;
  return Math.min(50, Math.max(1.01, Number((1 / (p * (1 + BOOK_MARGIN))).toFixed(2))));
}

function normCdf(x: number): number {
  // Abramowitz & Stegun 7.1.26, max error 1.5e-7.
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

const SIGMA_BOUNDS: Record<MarketCategory, [number, number, number]> = {
  // [floor, ceiling, fallback] annualised volatility
  Crypto: [0.3, 2.0, 0.65],
  Forex: [0.03, 0.4, 0.08],
  Equities: [0.08, 1.5, 0.3],
  Macros: [0.05, 1.5, 0.2],
  Sports: [0.1, 1, 0.3],
};

/**
 * Annualised volatility estimated from the 52-week high and low (Parkinson
 * range estimator: sigma = ln(H/L) / (2 * sqrt(ln 2))), clamped per class.
 */
export function volatility(q: Pick<LiveQuote, 'high52Week' | 'low52Week'>, category: MarketCategory): number {
  const [lo, hi, fallback] = SIGMA_BOUNDS[category];
  const H = q.high52Week, L = q.low52Week;
  if (!H || !L || !(H > L) || !(L > 0)) return fallback;
  const s = Math.log(H / L) / (2 * Math.sqrt(Math.LN2));
  return Math.min(hi, Math.max(lo, s));
}

/** P(close above K at T) under a driftless lognormal model. */
export function probAbove(S: number, K: number, sigma: number, years: number): number {
  if (years <= 0) return S > K ? 1 : 0;
  const sd = sigma * Math.sqrt(years);
  const d2 = (Math.log(S / K) - (sd * sd) / 2) / sd;
  return normCdf(d2);
}

/** Rounds to `sig` significant figures. */
function roundSig(x: number, sig: number): number {
  if (!(x > 0)) return x;
  const step = Math.pow(10, Math.floor(Math.log10(x)) - (sig - 1));
  return Number((Math.round(x / step) * step).toPrecision(sig + 2));
}

function withImpliedProbabilities<T extends PredictionEvent>(e: T): T {
  const inv = e.outcomes.map((o) => (o.odds > 1 ? 1 / o.odds : 0));
  const total = inv.reduce((s, v) => s + v, 0);
  if (total <= 0) return e;
  const raw = inv.map((v) => (v / total) * 100);
  const floored = raw.map((v) => Math.floor(v));
  const remainder = 100 - floored.reduce((s, n) => s + n, 0);
  raw
    .map((v, i) => ({ i, frac: v - floored[i] }))
    .sort((a, b) => b.frac - a.frac)
    .slice(0, remainder)
    .forEach(({ i }) => { floored[i] += 1; });
  return { ...e, outcomes: e.outcomes.map((o, i) => ({ ...o, probability: floored[i] })) };
}

// ── Price markets ─────────────────────────────────────────────────────────
// id: px:<kind>:<ticker>:<op>:<target>:<date>
//   kind d = settles on the close of <date>, betting closes 24h before
//   kind s = US equity session market, betting closes 15:30 New York time
//   kind c = crypto daily close (00:00 UTC), betting closes 22:00 UTC

type PriceKind = 'd' | 's' | 'c';

export function priceMarketId(kind: PriceKind, ticker: string, op: 'above' | 'below', target: number, date: string) {
  return `px:${kind}:${ticker}:${op}:${target}:${date}`;
}

export function parsePriceMarketId(id: string) {
  const m = /^px:([dsc]):([^:]{1,32}):(above|below):([0-9.]+):(\d{4}-\d{2}-\d{2})$/.exec(id);
  if (!m) return null;
  const target = Number(m[4]);
  if (!(target > 0) || !Number.isFinite(target)) return null;
  return { kind: m[1] as PriceKind, ticker: m[2], op: m[3] as 'above' | 'below', target, date: m[5] };
}

function priceTimes(kind: PriceKind, date: string) {
  if (kind === 's') {
    return { resolvesAt: zonedTime(date, 16, 0, 'America/New_York'), closesAt: zonedTime(date, 15, 30, 'America/New_York') };
  }
  const resolvesAt = new Date(`${date}T23:59:00Z`);
  if (kind === 'c') return { resolvesAt, closesAt: new Date(`${date}T22:00:00Z`) };
  return { resolvesAt, closesAt: new Date(resolvesAt.getTime() - 24 * 3600 * 1000) };
}

function formatTarget(target: number, symbol: string): string {
  const digits = target >= 1000 ? 0 : target >= 1 ? 2 : 4;
  return `${symbol}${target.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}

export function buildPriceMarket(opts: {
  kind: PriceKind;
  ticker: string;
  name: string;
  category: MarketCategory;
  assetClass: string;
  op: 'above' | 'below';
  target: number;
  date: string;
  quote: LiveQuote;
  title?: string;
}): ServerMarket | null {
  const { kind, ticker, name, category, op, target, date, quote } = opts;
  const { resolvesAt, closesAt } = priceTimes(kind, date);
  const now = Date.now();
  if (closesAt.getTime() <= now) return null;
  const years = (resolvesAt.getTime() - now) / YEAR_MS;
  const sigma = volatility(quote, category);
  const pAbove = Math.min(0.98, Math.max(0.02, probAbove(quote.price, target, sigma, years)));
  const pYes = op === 'above' ? pAbove : 1 - pAbove;
  const symbol = getCurrencySymbol(quote.currency, opts.assetClass);
  const targetText = formatTarget(target, symbol);
  const when = kind === 's' ? "today's close" : kind === 'c' ? `the ${formatYmd(date)} daily close (UTC)` : `the ${formatYmd(date)} close`;
  const title = opts.title ?? `Will ${name} (${ticker}) close ${op} ${targetText} on ${kind === 'd' ? formatYmd(date) : kind === 's' ? 'today' : `${formatYmd(date)} (UTC day)`}?`;
  const market: ServerMarket = {
    id: priceMarketId(kind, ticker, op, target, date),
    title,
    category,
    status: kind === 'd' ? 'Open' : 'Live',
    resolvesAt: resolvesAt.toISOString(),
    closesAt: closesAt.toISOString(),
    resolution: `Settles Yes if ${ticker} closes ${op} ${targetText} at ${when}, using the Yahoo Finance daily close. If the market is shut that day, the last close before it counts.`,
    oddsSource: `Model: driftless lognormal, ${(sigma * 100).toFixed(0)}% annual volatility from the 52-week range, 5% margin. Price now ${formatTarget(quote.price, symbol)}.`,
    outcomes: [
      { label: 'Yes', odds: oddsFor(pYes), probability: 0 },
      { label: 'No', odds: oddsFor(1 - pYes), probability: 0 },
    ],
    rule: { kind: 'price', ticker, op, target, date },
  };
  return withImpliedProbabilities(market);
}

/** A target roughly half a standard deviation above the price at the horizon. */
function upsideTarget(price: number, sigma: number, years: number, sig: number): number {
  let t = roundSig(price * Math.exp(0.5 * sigma * Math.sqrt(Math.max(years, 1 / 365))), sig);
  if (t <= price) t = roundSig(price * 1.01, sig + 1);
  return t;
}

// ── Sports ────────────────────────────────────────────────────────────────

function poisson(k: number, lambda: number): number {
  let f = 1;
  for (let i = 2; i <= k; i++) f *= i;
  return (Math.exp(-lambda) * Math.pow(lambda, k)) / f;
}

/**
 * Full-time result probabilities for a match in progress: the current score
 * plus independent Poisson goals over the minutes left, at long-run
 * top-flight scoring rates (~1.45 home / ~1.15 away goals per 90 minutes).
 */
function liveMatchProbabilities(hGoals: number, aGoals: number, elapsed: number) {
  const remaining = Math.max(3, 90 - Math.min(elapsed, 90)) / 90;
  const lh = 1.45 * remaining, la = 1.15 * remaining;
  let home = 0, draw = 0, away = 0;
  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 10; j++) {
      const p = poisson(i, lh) * poisson(j, la);
      const diff = (hGoals + i) - (aGoals + j);
      if (diff > 0) home += p; else if (diff < 0) away += p; else draw += p;
    }
  }
  const total = home + draw + away || 1;
  return { home: home / total, draw: draw / total, away: away / total };
}

const feedCache = new Map<string, { at: number; data: any }>();
async function cachedJson(key: string, ttlMs: number, url: string, init?: RequestInit): Promise<any> {
  const hit = feedCache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.data;
  const res = await fetch(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`${key} HTTP ${res.status}`);
  const data = await res.json();
  feedCache.set(key, { at: Date.now(), data });
  return data;
}

async function footballLiveMarkets(): Promise<ServerMarket[]> {
  const key = process.env.API_SPORTS_KEY;
  if (!key) return [];
  const json = await cachedJson('apifootball-live', 60_000, 'https://v3.football.api-sports.io/fixtures?live=all', {
    headers: { 'x-apisports-key': key },
  });
  const out: ServerMarket[] = [];
  for (const f of (json?.response || []).slice(0, 80)) {
    const status = f?.fixture?.status?.short;
    const elapsed = Number(f?.fixture?.status?.elapsed) || 0;
    // Bets close at 80 minutes; extra time and penalties are not priced.
    if (!['1H', 'HT', '2H'].includes(status) || elapsed >= 80) continue;
    const home = f.teams?.home?.name, away = f.teams?.away?.name, id = Number(f.fixture?.id);
    if (!home || !away || !id || home === away) continue;
    const hGoals = Number(f.goals?.home ?? 0), aGoals = Number(f.goals?.away ?? 0);
    const pr = liveMatchProbabilities(hGoals, aGoals, elapsed);
    const kickoff = Date.parse(f.fixture?.date);
    const resolvesAt = new Date((Number.isFinite(kickoff) ? kickoff : Date.now()) + 135 * 60000);
    out.push(withImpliedProbabilities({
      id: `fb:${id}`,
      title: `${home} vs ${away}, ${hGoals}-${aGoals} at ${elapsed}' (${f.league?.name || 'Football'})`,
      category: 'Sports',
      status: 'Live',
      resolvesAt: resolvesAt.toISOString(),
      closesAt: new Date(Date.now() + Math.max(0, 80 - elapsed) * 60000).toISOString(),
      resolution: 'Settles on the 90-minute result (including stoppage time) reported by API-Football. Extra time and penalties do not count. Postponed or abandoned matches are void and stakes are returned.',
      oddsSource: 'Model: current score plus Poisson goals for the minutes left at league-average scoring rates, 5% margin.',
      outcomes: [
        { label: home, odds: oddsFor(pr.home), probability: 0 },
        { label: 'Draw', odds: oddsFor(pr.draw), probability: 0 },
        { label: away, odds: oddsFor(pr.away), probability: 0 },
      ],
      rule: { kind: 'football', fixtureId: id, picks: { [home]: 'home', Draw: 'draw', [away]: 'away' } },
    }));
  }
  return out;
}

async function bookmakerMarkets(): Promise<ServerMarket[]> {
  const key = process.env.ODDS_API_KEY;
  if (!key) return [];
  const games = await cachedJson(
    'oddsapi-upcoming',
    5 * 60_000,
    `https://api.the-odds-api.com/v4/sports/upcoming/odds/?regions=eu&markets=h2h&oddsFormat=decimal&apiKey=${encodeURIComponent(key)}`
  );
  const out: ServerMarket[] = [];
  for (const g of Array.isArray(games) ? games : []) {
    const start = Date.parse(g?.commence_time);
    // Pre-match only: once a game starts the line here is no longer current.
    if (!Number.isFinite(start) || start <= Date.now() + 5 * 60000) continue;
    const home = g.home_team, away = g.away_team;
    if (!home || !away) continue;
    const book = (g.bookmakers || []).find((b: any) => b?.markets?.[0]?.outcomes?.length >= 2);
    const lines: any[] = book?.markets?.[0]?.outcomes || [];
    const order = [home, 'Draw', away];
    const outcomes = order
      .map((name) => lines.find((o) => o?.name === name))
      .filter((o): o is { name: string; price: number } => !!o && typeof o.price === 'number' && o.price > 1)
      .map((o) => ({ label: o.name, odds: Number(o.price.toFixed(2)), probability: 0 }));
    // A line that is missing an outcome the sport has would misprice the rest.
    if (outcomes.length !== lines.length || outcomes.length < 2) continue;
    out.push(withImpliedProbabilities({
      id: `oa:${g.sport_key}:${g.id}`,
      title: `${home} vs ${away} (${g.sport_title || 'Sports'})`,
      category: 'Sports',
      status: 'Open',
      resolvesAt: new Date(start + 4 * 3600 * 1000).toISOString(),
      closesAt: new Date(start).toISOString(),
      resolution: 'Settles on the final score reported by The Odds API. A game with no result within three days is void and stakes are returned.',
      oddsSource: `Bookmaker line from ${book?.title || 'a European bookmaker'} via The Odds API.`,
      outcomes,
      rule: { kind: 'oddsapi', sportKey: g.sport_key, eventId: g.id, home, away },
    }));
    if (out.length >= 60) break;
  }
  return out;
}

// ── Asset markets ─────────────────────────────────────────────────────────

const FOREX: Array<[string, string]> = [
  ['EURUSD=X', 'EUR/USD'], ['GBPUSD=X', 'GBP/USD'], ['JPY=X', 'USD/JPY'], ['INR=X', 'USD/INR'],
  ['AUDUSD=X', 'AUD/USD'], ['CAD=X', 'USD/CAD'], ['CHF=X', 'USD/CHF'], ['CNY=X', 'USD/CNY'],
  ['NZDUSD=X', 'NZD/USD'], ['EURGBP=X', 'EUR/GBP'], ['EURJPY=X', 'EUR/JPY'], ['SGD=X', 'USD/SGD'],
];
const MACROS: Array<[string, string, string]> = [
  ['GC=F', 'Gold futures', 'Commodity'], ['SI=F', 'Silver futures', 'Commodity'],
  ['CL=F', 'WTI crude oil futures', 'Commodity'], ['BZ=F', 'Brent crude futures', 'Commodity'],
  ['NG=F', 'Natural gas futures', 'Commodity'], ['HG=F', 'Copper futures', 'Commodity'],
  ['^GSPC', 'S&P 500', 'Index'], ['^IXIC', 'Nasdaq Composite', 'Index'], ['^DJI', 'Dow Jones Industrial Average', 'Index'],
  ['^NSEI', 'Nifty 50', 'Index'], ['^FTSE', 'FTSE 100', 'Index'], ['^N225', 'Nikkei 225', 'Index'],
  ['^TNX', 'US 10-year Treasury yield (x10)', 'Index'], ['DX-Y.NYB', 'US Dollar Index', 'Index'], ['^VIX', 'CBOE Volatility Index', 'Index'],
];

function admin() {
  return createClient(getSupabaseUrl(), getSupabaseServiceKey(), { auth: { persistSession: false } });
}

/** First date with at least `minDays` to go, from a date-producing function. */
function horizon(today: string, pick: (from: string) => string, minDays: number): string {
  let d = pick(today);
  if (daysBetween(today, d) < minDays) d = pick(addDays(d, 7));
  return d;
}

async function assetMarkets(): Promise<ServerMarket[]> {
  const db = admin();
  const cols = 'ticker, short_name, asset_class, market_cap_usd';
  const [crypto, us, india, intl] = await Promise.all([
    db.from('asset_snapshots').select(cols).eq('is_hidden', false).in('asset_class', ['Crypto', 'Cryptocurrency'])
      .order('market_cap_usd', { ascending: false, nullsFirst: false }).limit(100),
    db.from('asset_snapshots').select(cols).eq('is_hidden', false).in('asset_class', ['US Stock', 'Stock', 'Equity'])
      .not('ticker', 'like', '%.%').order('market_cap_usd', { ascending: false, nullsFirst: false }).limit(200),
    db.from('asset_snapshots').select(cols).eq('is_hidden', false).eq('asset_class', 'Indian Stock')
      .order('market_cap_usd', { ascending: false, nullsFirst: false }).limit(120),
    db.from('asset_snapshots').select(cols).eq('is_hidden', false).eq('asset_class', 'International')
      .order('market_cap_usd', { ascending: false, nullsFirst: false }).limit(120),
  ]);
  const rows = (r: { data: any[] | null }) => (r.data || []).filter((x) => x?.ticker);
  const all = [...rows(crypto), ...rows(us), ...rows(india), ...rows(intl)];
  const quotes = await getLiveQuotes([...all.map((r) => r.ticker), ...FOREX.map((f) => f[0]), ...MACROS.map((m) => m[0])]);

  const nowUtc = new Date();
  const todayUtc = ymdIn(nowUtc, 'UTC');
  const todayNy = ymdIn(nowUtc, 'America/New_York');
  const out: ServerMarket[] = [];
  const seenNames = new Set<string>();
  const push = (m: ServerMarket | null) => { if (m) out.push(m); };

  // Crypto: next Friday's daily close, plus today's close for the top 8.
  const daysToFri = (5 - weekday(todayUtc) + 7) % 7;
  const friday = addDays(todayUtc, daysToFri < 2 ? daysToFri + 7 : daysToFri);
  rows(crypto).forEach((c, i) => {
    const q = quotes.get(c.ticker);
    if (!q) return;
    const name = c.short_name || c.ticker.replace(/-USD$/, '');
    const sigma = volatility(q, 'Crypto');
    const yrs = daysBetween(todayUtc, friday) / 365.25;
    push(buildPriceMarket({ kind: 'd', ticker: c.ticker, name, category: 'Crypto', assetClass: 'Crypto', op: 'above',
      target: upsideTarget(q.price, sigma, yrs, 3), date: friday, quote: q }));
    if (i < 8) {
      push(buildPriceMarket({ kind: 'c', ticker: c.ticker, name, category: 'Crypto', assetClass: 'Crypto', op: 'above',
        target: roundSig(q.price, 4), date: todayUtc, quote: q }));
    }
  });

  // US equities: quarter-end target; a same-day session market for the top 8
  // while the exchange is open.
  const quarterEnd = horizon(todayNy, lastWeekdayOfQuarter, 14);
  let sessionCount = 0;
  for (const s of rows(us)) {
    const q = quotes.get(s.ticker);
    if (!q) continue;
    const name = s.short_name || s.ticker;
    const company = name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 12);
    if (seenNames.has(company)) continue; // GOOG/GOOGL, BRK-A/BRK-B
    seenNames.add(company);
    const sigma = volatility(q, 'Equities');
    push(buildPriceMarket({ kind: 'd', ticker: s.ticker, name, category: 'Equities', assetClass: 'US Stock', op: 'above',
      target: upsideTarget(q.price, sigma, daysBetween(todayNy, quarterEnd) / 365.25, 3), date: quarterEnd, quote: q }));
    if (sessionCount < 8 && q.marketState === 'REGULAR' && q.previousClose && weekday(todayNy) >= 1 && weekday(todayNy) <= 5) {
      const target = roundSig(q.previousClose * 1.005, 5);
      const m = buildPriceMarket({ kind: 's', ticker: s.ticker, name, category: 'Equities', assetClass: 'US Stock', op: 'above',
        target, date: todayNy, quote: q,
        title: `${name} (${s.ticker}): will it close today at least 0.5% above yesterday's close (above $${target.toFixed(2)})?` });
      if (m) { out.push(m); sessionCount++; }
    }
  }

  // India and international: month-end targets.
  for (const [list, cls] of [[rows(india), 'Indian Stock'], [rows(intl), 'International']] as const) {
    for (const s of list) {
      const q = quotes.get(s.ticker);
      if (!q) continue;
      const tz = cls === 'Indian Stock' ? 'Asia/Kolkata' : 'UTC';
      const today = ymdIn(nowUtc, tz);
      const monthEnd = horizon(today, lastWeekdayOfMonth, 10);
      const sigma = volatility(q, 'Equities');
      const exch = s.ticker.endsWith('.BO') ? 'BSE' : s.ticker.endsWith('.NS') ? 'NSE' : '';
      const name = s.short_name || s.ticker;
      push(buildPriceMarket({ kind: 'd', ticker: s.ticker, name: exch ? `${name}, ${exch}` : name, category: 'Equities',
        assetClass: cls, op: 'above', target: upsideTarget(q.price, sigma, daysBetween(today, monthEnd) / 365.25, 3),
        date: monthEnd, quote: q }));
    }
  }

  // Forex and macro (commodities, indices, rates): 30 days out.
  const in30 = addDays(todayUtc, 30);
  const due = weekday(in30) === 6 ? addDays(in30, -1) : weekday(in30) === 0 ? addDays(in30, -2) : in30;
  for (const [ticker, name] of FOREX) {
    const q = quotes.get(ticker);
    if (!q) continue;
    push(buildPriceMarket({ kind: 'd', ticker, name, category: 'Forex', assetClass: 'Forex', op: 'above',
      target: upsideTarget(q.price, volatility(q, 'Forex'), 30 / 365.25, 4), date: due, quote: q }));
  }
  for (const [ticker, name, cls] of MACROS) {
    const q = quotes.get(ticker);
    if (!q) continue;
    push(buildPriceMarket({ kind: 'd', ticker, name, category: 'Macros', assetClass: cls, op: 'above',
      target: upsideTarget(q.price, volatility(q, 'Macros'), 30 / 365.25, 4), date: due, quote: q }));
  }
  return out;
}

// ── Assembly and cache ────────────────────────────────────────────────────

type MarketsCache = { at: number; markets: ServerMarket[]; byId: Map<string, ServerMarket> };
let cache: MarketsCache | null = null;
let building: Promise<MarketsCache> | null = null;
const TTL_MS = 60_000;

async function settled<T>(p: Promise<T[]>, label: string): Promise<T[]> {
  try {
    return await p;
  } catch (e: any) {
    console.warn(`markets: ${label} unavailable: ${e?.message || e}`);
    return [];
  }
}

export async function getMarkets(): Promise<MarketsCache> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache;
  if (!building) {
    building = (async () => {
      const [live, book, assets] = await Promise.all([
        settled(footballLiveMarkets(), 'API-Football'),
        settled(bookmakerMarkets(), 'The Odds API'),
        settled(assetMarkets(), 'asset markets'),
      ]);
      const now = Date.now();
      const markets = [...live, ...book, ...assets].filter((m) => Date.parse(m.closesAt) > now);
      const next: MarketsCache = { at: Date.now(), markets, byId: new Map(markets.map((m) => [m.id, m])) };
      cache = next;
      return next;
    })().finally(() => { building = null; });
  }
  return building!;
}

/** Public shape: the settlement rule stays on the server. */
export function toPublic(m: ServerMarket): PredictionEvent {
  const { rule: _rule, ...rest } = m;
  return rest;
}

/**
 * The current version of a market for a bet: price markets are re-priced from
 * a fresh quote (this also covers user-created price markets); sports markets
 * must be in the current feed.
 */
export async function resolveMarketForBet(id: string): Promise<ServerMarket | null> {
  const px = parsePriceMarketId(id);
  if (px) {
    const today = ymdIn(new Date(), px.kind === 's' ? 'America/New_York' : 'UTC');
    const ahead = daysBetween(today, px.date);
    if (ahead < 0 || ahead > 400) return null;
    const quote = (await getLiveQuotes([px.ticker])).get(px.ticker);
    if (!quote) return null;
    const db = admin();
    const { data } = await db.from('asset_snapshots').select('short_name, asset_class')
      .eq('ticker', px.ticker).eq('is_hidden', false).limit(1).maybeSingle();
    const listed = FOREX.find((f) => f[0] === px.ticker) || MACROS.find((m) => m[0] === px.ticker);
    if (!data && !listed) return null;
    const assetClass = data?.asset_class || (MACROS.find((m) => m[0] === px.ticker)?.[2] ?? 'Forex');
    const category: MarketCategory = /crypto/i.test(assetClass) ? 'Crypto'
      : assetClass === 'Forex' ? 'Forex'
      : ['Commodity', 'Index', 'Bond'].includes(assetClass) ? 'Macros' : 'Equities';
    const name = data?.short_name || listed?.[1] || px.ticker;
    const existing = (await getMarkets()).byId.get(id);
    return buildPriceMarket({ kind: px.kind, ticker: px.ticker, name, category, assetClass, op: px.op,
      target: px.target, date: px.date, quote, title: existing?.title });
  }
  return (await getMarkets()).byId.get(id) ?? null;
}

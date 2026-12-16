import { unstable_cache } from 'next/cache';
import { getCurrencySymbol } from '@/lib/asset-utils';
import { getLiveQuotes, type LiveQuote } from '@/lib/live-quotes';
import { serviceDb as admin } from '@/lib/predictions/feed-store';
import { liveGames, LIVE_SPORTS, type LiveGame, type LiveSport } from '@/lib/predictions/live-sports';
import { MAX_LINE_AGE_MS, readLines } from '@/lib/predictions/odds-lines';
import type { MarketCategory, PredictionEvent } from '@/utils/sportsData';
import {
  addDays, daysBetween, formatYmd, lastWeekdayOfMonth, lastWeekdayOfQuarter,
  weekday, ymdIn, zonedTime,
} from '@/lib/predictions/time';

/**
 * Prediction markets. Every market carries a rule the server can settle
 * automatically:
 *  - price markets settle on the asset's daily close from Yahoo Finance,
 *  - live games settle on the API-Sports score,
 *  - upcoming games carry bookmaker odds and settle on The Odds API final score.
 * The exception is a market a user writes themselves: it can ask anything, only
 * its creator sees it, and the creator settles it.
 */

export type MarketRule =
  | { kind: 'price'; ticker: string; op: 'above' | 'below'; target: number; date: string }
  | { kind: 'football'; fixtureId: number; picks: Record<string, 'home' | 'draw' | 'away'> }
  | { kind: 'apisports'; sport: LiveSport; gameId: number; picks: Record<string, 'home' | 'draw' | 'away'> }
  | { kind: 'oddsapi'; sportKey: string; eventId: string; home: string; away: string; draw?: boolean }
  | { kind: 'custom'; marketId: string };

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

type Result = { home: number; draw: number; away: number };

/** Current score plus independent Poisson goals over the time left. */
function goalsModel(g: LiveGame, homeRate: number, awayRate: number): Result {
  const lh = homeRate * Math.max(g.left, 0.03), la = awayRate * Math.max(g.left, 0.03);
  let home = 0, draw = 0, away = 0;
  for (let i = 0; i <= 12; i++) {
    for (let j = 0; j <= 12; j++) {
      const p = poisson(i, lh) * poisson(j, la);
      const diff = g.h + i - (g.a + j);
      if (diff > 0) home += p; else if (diff < 0) away += p; else draw += p;
    }
  }
  const total = home + draw + away || 1;
  return { home: home / total, draw: draw / total, away: away / total };
}

/** Final margin ~ Normal(lead + home edge x time left, sd x sqrt(time left)). */
function marginModel(g: LiveGame, homeEdge: number, sd: number, canDraw: boolean): Result {
  const left = Math.max(g.left, 0.03);
  const mean = g.h - g.a + homeEdge * left, s = sd * Math.sqrt(left);
  if (!canDraw) {
    const home = normCdf(mean / s);
    return { home, draw: 0, away: 1 - home };
  }
  const home = 1 - normCdf((0.5 - mean) / s), away = normCdf((-0.5 - mean) / s);
  return { home, draw: Math.max(0, 1 - home - away), away };
}

const LIVE: Record<LiveSport, { name: string; minutes: number; price: (g: LiveGame) => Result; settles: string; model: string }> = {
  football: {
    name: 'Football', minutes: 135, price: (g) => goalsModel(g, 1.45, 1.15),
    settles: 'Settles on the 90-minute result (including stoppage time). Extra time and penalties do not count.',
    model: 'the score now plus Poisson goals for the minutes left at average scoring rates',
  },
  basketball: {
    name: 'Basketball', minutes: 165, price: (g) => marginModel(g, 2.5, 12.5, false),
    settles: 'Settles on the final score, including overtime.',
    model: 'the score now plus a normal margin for the time left',
  },
  hockey: {
    name: 'Ice hockey', minutes: 180, price: (g) => goalsModel(g, 3.1, 2.8),
    settles: 'Settles on the score after three periods. Overtime and shootouts do not count.',
    model: 'the score now plus Poisson goals for the time left at average scoring rates',
  },
  handball: {
    name: 'Handball', minutes: 120, price: (g) => marginModel(g, 1.5, 5.5, true),
    settles: 'Settles on the score after 60 minutes. Extra time does not count.',
    model: 'the score now plus a normal margin for the time left',
  },
};

function liveMarket(sport: LiveSport, g: LiveGame, at: number): ServerMarket | null {
  const cfg = LIVE[sport];
  const p = cfg.price(g);
  // A decided game is not worth offering.
  if (Math.max(p.home, p.draw, p.away) > 0.985) return null;
  const start = Date.parse(g.start);
  const picks: Record<string, 'home' | 'draw' | 'away'> = { [g.home]: 'home', [g.away]: 'away' };
  const outcomes = [{ label: g.home, odds: oddsFor(p.home), probability: 0 }];
  if (sport !== 'basketball') {
    picks.Draw = 'draw';
    outcomes.push({ label: 'Draw', odds: oddsFor(p.draw), probability: 0 });
  }
  outcomes.push({ label: g.away, odds: oddsFor(p.away), probability: 0 });
  return withImpliedProbabilities<ServerMarket>({
    id: `lv:${sport}:${g.id}`,
    title: `${g.home} vs ${g.away}, ${g.h}-${g.a} (${g.clock})`,
    category: 'Sports',
    league: `${cfg.name}: ${g.league}`,
    status: 'Live',
    resolvesAt: new Date(Math.max(start + cfg.minutes * 60000, Date.now() + 20 * 60000)).toISOString(),
    closesAt: new Date(at + 25 * 60000).toISOString(),
    resolution: `${cfg.settles} Score from API-Sports. Postponed or abandoned games are void and stakes are returned.`,
    oddsSource: `Model: ${cfg.model}, 5% margin. The score is checked again when you place a bet.`,
    outcomes,
    rule: { kind: 'apisports', sport, gameId: g.id, picks },
  });
}

async function liveMarkets(): Promise<ServerMarket[]> {
  const feeds = await Promise.all(LIVE_SPORTS.map(async (sport) => ({ sport, ...(await liveGames(sport)) })));
  return feeds.flatMap(({ sport, games, at }) => games.map((g) => liveMarket(sport, g, at))).filter((m): m is ServerMarket => !!m);
}

const SPORT_NAMES: Record<string, string> = {
  americanfootball: 'American football', aussierules: 'Aussie rules', baseball: 'Baseball', basketball: 'Basketball',
  handball: 'Handball', icehockey: 'Ice hockey', rugbyleague: 'Rugby league', soccer: 'Football',
};

/**
 * Draw prices cover regulation time, but outside football and handball the
 * final score includes overtime. There the draw is split between the teams.
 */
function withoutDraw(odds: [string, number][]): [string, number][] {
  const draw = odds.find(([label]) => label === 'Draw')?.[1];
  if (!draw) return odds;
  return odds.filter(([label]) => label !== 'Draw')
    .map(([label, price]) => [label, Math.max(1.01, Number((1 / (1 / price + 0.5 / draw)).toFixed(2)))]);
}

async function upcomingMarkets(): Promise<ServerMarket[]> {
  const now = Date.now();
  const out: ServerMarket[] = [];
  for (const league of await readLines()) {
    const name = SPORT_NAMES[league.sport.split('_')[0]] || 'Sports';
    const drawCounts = /^(soccer|handball)_/.test(league.sport);
    const cup = /cup|coupe|copa|coppa|pokal|champs|europa|conference|nations/.test(league.sport);
    for (const l of league.lines) {
      const start = Date.parse(l.start), at = Date.parse(l.at);
      if (!(start > now + 2 * 60000) || !(now - at < MAX_LINE_AGE_MS)) continue;
      const odds = drawCounts ? l.odds : withoutDraw(l.odds);
      const split = odds.length < l.odds.length;
      const ties = drawCounts
        ? cup ? ' Extra time counts if it is part of that score.' : ''
        : ' Overtime counts. A tie is void.';
      out.push(withImpliedProbabilities<ServerMarket>({
        id: `oa:${league.sport}:${l.id}`,
        title: `${l.home} vs ${l.away}`,
        category: 'Sports',
        league: league.title.toLowerCase().includes(name.toLowerCase()) ? league.title : `${name}: ${league.title}`,
        status: 'Open',
        startsAt: new Date(start).toISOString(),
        resolvesAt: new Date(start + 4 * 3600 * 1000).toISOString(),
        closesAt: new Date(start).toISOString(),
        resolution: `Settles on the final score reported by The Odds API.${ties} A game with no result within three days is void and stakes are returned.`,
        oddsSource: `Median of ${l.n} bookmaker${l.n === 1 ? '' : 's'} via The Odds API, taken ${formatYmd(l.at.slice(0, 10))}.${split ? ' The draw price is split between the teams because overtime counts.' : ''}`,
        outcomes: odds.map(([label, odds]) => ({ label, odds, probability: 0 })),
        rule: { kind: 'oddsapi', sportKey: league.sport, eventId: l.id, home: l.home, away: l.away, draw: drawCounts },
      }));
    }
  }
  return out;
}

// ── Asset markets ─────────────────────────────────────────────────────────

const FOREX: Array<[string, string]> = [
  ['EURUSD=X', 'EUR/USD'], ['GBPUSD=X', 'GBP/USD'], ['JPY=X', 'USD/JPY'], ['INR=X', 'USD/INR'],
  ['AUDUSD=X', 'AUD/USD'], ['CAD=X', 'USD/CAD'], ['CHF=X', 'USD/CHF'], ['CNY=X', 'USD/CNY'],
  ['NZDUSD=X', 'NZD/USD'], ['EURGBP=X', 'EUR/GBP'], ['EURJPY=X', 'EUR/JPY'], ['SGD=X', 'USD/SGD'],
  ['GBPJPY=X', 'GBP/JPY'], ['EURCHF=X', 'EUR/CHF'], ['AUDJPY=X', 'AUD/JPY'], ['EURINR=X', 'EUR/INR'],
  ['GBPINR=X', 'GBP/INR'], ['MXN=X', 'USD/MXN'], ['ZAR=X', 'USD/ZAR'], ['BRL=X', 'USD/BRL'],
  ['KRW=X', 'USD/KRW'], ['SEK=X', 'USD/SEK'], ['NOK=X', 'USD/NOK'], ['TRY=X', 'USD/TRY'],
];
const MACROS: Array<[string, string, string]> = [
  ['GC=F', 'Gold futures', 'Commodity'], ['SI=F', 'Silver futures', 'Commodity'],
  ['CL=F', 'WTI crude oil futures', 'Commodity'], ['BZ=F', 'Brent crude futures', 'Commodity'],
  ['NG=F', 'Natural gas futures', 'Commodity'], ['HG=F', 'Copper futures', 'Commodity'],
  ['^GSPC', 'S&P 500', 'Index'], ['^IXIC', 'Nasdaq Composite', 'Index'], ['^DJI', 'Dow Jones Industrial Average', 'Index'],
  ['^NSEI', 'Nifty 50', 'Index'], ['^FTSE', 'FTSE 100', 'Index'], ['^N225', 'Nikkei 225', 'Index'],
  ['^TNX', 'US 10-year Treasury yield (x10)', 'Index'], ['DX-Y.NYB', 'US Dollar Index', 'Index'], ['^VIX', 'CBOE Volatility Index', 'Index'],
  ['PL=F', 'Platinum futures', 'Commodity'], ['PA=F', 'Palladium futures', 'Commodity'], ['ZC=F', 'Corn futures', 'Commodity'],
  ['ZW=F', 'Wheat futures', 'Commodity'], ['ZS=F', 'Soybean futures', 'Commodity'], ['KC=F', 'Coffee futures', 'Commodity'],
  ['CC=F', 'Cocoa futures', 'Commodity'], ['SB=F', 'Sugar futures', 'Commodity'],
  ['^RUT', 'Russell 2000', 'Index'], ['^BSESN', 'BSE Sensex', 'Index'], ['^NSEBANK', 'Nifty Bank', 'Index'], ['^GDAXI', 'DAX', 'Index'],
  ['^FCHI', 'CAC 40', 'Index'], ['^STOXX50E', 'Euro Stoxx 50', 'Index'], ['^HSI', 'Hang Seng', 'Index'], ['^KS11', 'KOSPI', 'Index'],
  ['^AXJO', 'S&P/ASX 200', 'Index'], ['^TYX', 'US 30-year Treasury yield', 'Index'], ['^FVX', 'US 5-year Treasury yield', 'Index'],
];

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

/**
 * Price markets are the slow part (hundreds of quotes), so the built list is
 * shared by all instances and rebuilt in the background every 10 minutes. Bets
 * are always priced from a fresh quote.
 */
const cachedAssetMarkets = unstable_cache(
  async () => {
    const list = await assetMarkets();
    // Throwing keeps the last good list when the quote feed is down.
    if (list.length < 50) throw new Error(`only ${list.length} price markets could be built`);
    return list;
  },
  ['price-markets-v2'],
  { revalidate: 600 }
);

// ── Markets written by users ──────────────────────────────────────────────

export type CustomRow = { id: string; question: string; category: string; yes_pct: number | string; closes_at: string; status: 'Open' | 'Yes' | 'No' | 'Void' };

export function customMarket(m: CustomRow): ServerMarket {
  const yes = Number(m.yes_pct);
  const odds = (pct: number) => Math.min(50, Math.max(1.01, Number((100 / pct).toFixed(2))));
  return {
    id: `cm:${m.id}`,
    title: m.question,
    category: m.category as PredictionEvent['category'],
    status: 'Open',
    resolvesAt: new Date(m.closes_at).toISOString(),
    closesAt: new Date(m.closes_at).toISOString(),
    resolution: 'You settle this market yourself as Yes, No or Void. If it is not settled within 30 days of closing it is void and stakes are returned.',
    oddsSource: `Your own price: ${yes}% chance of Yes, no margin.`,
    outcomes: [
      { label: 'Yes', odds: odds(yes), probability: yes },
      { label: 'No', odds: odds(100 - yes), probability: 100 - yes },
    ],
    custom: { id: m.id, status: m.status },
    rule: { kind: 'custom', marketId: m.id },
  };
}

export async function customMarketsOf(userId: string): Promise<CustomRow[]> {
  const { data, error } = await admin().from('prediction_custom_markets')
    .select('id, question, category, yes_pct, closes_at, status')
    .eq('creator_id', userId).order('created_at', { ascending: false }).limit(100);
  if (error) throw new Error(error.message);
  return (data || []) as CustomRow[];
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
        settled(liveMarkets(), 'live games'),
        settled(upcomingMarkets(), 'upcoming games'),
        settled(cachedAssetMarkets(), 'price markets'),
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
 * a fresh quote (this also covers user-created price markets), live games from a
 * fresh score, upcoming games from the stored bookmaker odds. A market a user
 * wrote can only be bet on by that user.
 */
export async function resolveMarketForBet(id: string, userId?: string): Promise<ServerMarket | null> {
  if (id.startsWith('cm:')) {
    const uuid = id.slice(3);
    if (!userId || !/^[0-9a-f-]{36}$/i.test(uuid)) return null;
    const { data } = await admin().from('prediction_custom_markets').select('id, question, category, yes_pct, closes_at, status')
      .eq('id', uuid).eq('creator_id', userId).eq('status', 'Open').maybeSingle();
    return data ? customMarket(data as CustomRow) : null;
  }
  const lv = /^lv:(football|basketball|hockey|handball):(\d+)$/.exec(id);
  if (lv) {
    const sport = lv[1] as LiveSport;
    const { games, at } = await liveGames(sport, 90);
    // Without a recent score the price would be wrong, so no bet is taken.
    if (Date.now() - at > 4 * 60000) return null;
    const g = games.find((x) => x.id === Number(lv[2]));
    return g ? liveMarket(sport, g, at) : null;
  }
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

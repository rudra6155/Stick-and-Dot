import { claimFeed, readFeed, readFeeds, writeFeed } from '@/lib/predictions/feed-store';

/**
 * Upcoming games and bookmaker odds from The Odds API.
 *
 * Listing sports and games is free; odds cost one credit per league, out of a
 * monthly allowance. Once a day this spends that day's share of what is left
 * on the leagues whose odds are most needed, and stores the result. Only
 * leagues for which the API also reports final scores are used, so every bet
 * can be settled.
 */

const API = 'https://api.the-odds-api.com/v4';
const LINES = 'odds:lines:';
const QUOTA = 'odds:quota';
const JOB = 'odds:daily';
/** Credits kept back each month for looking up final scores. */
const SCORE_RESERVE = 40;
/** Odds older than this are not offered. */
export const MAX_LINE_AGE_MS = 6 * 24 * 3600 * 1000;

const NO_SCORES = new Set(['soccer_africa_cup_of_nations', 'soccer_concacaf_gold_cup', 'soccer_fifa_world_cup_winner']);
const WITH_SCORES = new Set([
  'americanfootball_cfl', 'americanfootball_ncaaf', 'americanfootball_ncaaf_fcs', 'americanfootball_nfl', 'americanfootball_nfl_preseason', 'americanfootball_ufl',
  'aussierules_afl', 'baseball_mlb', 'baseball_mlb_preseason',
  'basketball_euroleague', 'basketball_nba', 'basketball_nba_preseason', 'basketball_nba_summer_league', 'basketball_wnba', 'basketball_ncaab', 'basketball_wncaab', 'basketball_nbl',
  'handball_germany_bundesliga', 'icehockey_nhl', 'icehockey_nhl_preseason', 'icehockey_sweden_hockey_league', 'icehockey_sweden_allsvenskan', 'rugbyleague_nrl',
]);
const hasScores = (key: string) => (key.startsWith('soccer_') ? !NO_SCORES.has(key) : WITH_SCORES.has(key));

/** [outcome, decimal odds] pairs; `n` bookmakers behind the median. */
export type Line = { id: string; start: string; home: string; away: string; odds: [string, number][]; n: number; at: string };
export type LeagueLines = { sport: string; title: string; lines: Line[] };
type Quota = { remaining: number };

async function call(path: string): Promise<{ json: any; remaining: number | null }> {
  const key = process.env.ODDS_API_KEY;
  if (!key) throw new Error('ODDS_API_KEY is not set');
  const res = await fetch(`${API}${path}${path.includes('?') ? '&' : '?'}apiKey=${encodeURIComponent(key)}`, { cache: 'no-store', signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`The Odds API HTTP ${res.status} on ${path.split('?')[0]}`);
  const left = Number(res.headers.get('x-requests-remaining') ?? NaN);
  return { json: await res.json(), remaining: Number.isFinite(left) ? left : null };
}

async function inParallel<T>(items: T[], n: number, fn: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift()!);
  }));
}

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Median price per outcome over all bookmakers that quote the full market. */
export function consensus(game: any): Pick<Line, 'odds' | 'n'> | null {
  const books = (game?.bookmakers || [])
    .map((b: any) => (b?.markets || []).find((m: any) => m?.key === 'h2h')?.outcomes || [])
    .filter((o: any[]) => o.length >= 2 && o.every((x) => typeof x?.name === 'string' && typeof x?.price === 'number' && x.price > 1));
  if (!books.length) return null;
  // Some bookmakers quote a draw and others do not; keep the larger group.
  const sizes = books.map((o: any[]) => o.length);
  const size = sizes.filter((s: number) => s === 3).length * 2 >= sizes.length ? 3 : 2;
  const same = books.filter((o: any[]) => o.length === size);
  const order = size === 3 ? [game.home_team, 'Draw', game.away_team] : [game.home_team, game.away_team];
  const odds: [string, number][] = [];
  for (const name of order) {
    const prices = same.map((o: any[]) => o.find((x) => x.name === name)?.price).filter((p: unknown): p is number => typeof p === 'number');
    if (!prices.length) return null;
    odds.push([name, Math.min(50, Math.max(1.01, Number(median(prices).toFixed(2))))]);
  }
  return { odds, n: same.length };
}

export async function readLines(): Promise<LeagueLines[]> {
  return (await readFeeds<LeagueLines>(LINES)).map((r) => r.data).filter((l) => Array.isArray(l?.lines));
}

/**
 * Refreshes the game list of every league (free) and the odds of up to `limit`
 * leagues. Without a limit it spends today's share of the monthly allowance.
 */
export async function refreshLines(limit?: number) {
  const { json: sports, remaining } = await call('/sports');
  let left = remaining ?? (await readFeed<Quota>(QUOTA))?.data.remaining ?? 0;
  const active: { key: string; title: string }[] = (Array.isArray(sports) ? sports : []).filter((s) => s?.active && !s.has_outrights && hasScores(s.key));

  const now = Date.now();
  const d = new Date(now);
  const daysLeft = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate() - d.getUTCDate() + 1;
  const budget = Math.max(0, Math.min(limit ?? Math.floor((left - SCORE_RESERVE) / daysLeft), left - SCORE_RESERVE));

  const stored = new Map((await readLines()).map((l) => [l.sport, l]));
  const games = new Map<string, Map<string, any>>();
  await inParallel(active, 5, async (s) => {
    try {
      const { json } = await call(`/sports/${s.key}/events`);
      games.set(s.key, new Map((Array.isArray(json) ? json : []).map((g: any) => [g.id, g])));
    } catch (e: any) {
      console.warn(`odds lines: ${e?.message || e}`);
    }
  });

  // A league needs odds if it has games soon with none, or with old ones.
  const need = (key: string) => {
    const known = new Map((stored.get(key)?.lines || []).map((l) => [l.id, l]));
    let score = 0;
    for (const [id, g] of games.get(key) || []) {
      const hours = (Date.parse(g.commence_time) - now) / 3600000;
      if (!(hours > 0)) continue;
      const line = known.get(id);
      const age = line ? Math.min(1, (now - Date.parse(line.at)) / MAX_LINE_AGE_MS) : 1;
      score += age * (hours < 72 ? 1 : hours < 168 ? 0.6 : 0.3);
    }
    return score;
  };
  const chosen = active.map((s) => ({ ...s, score: need(s.key) })).filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, budget);

  const fresh = new Map<string, Line[]>();
  await inParallel(chosen, 4, async (s) => {
    try {
      const region = /^(aussierules|rugbyleague|basketball_nbl|soccer_australia)/.test(s.key) ? 'au' : 'eu';
      const r = await call(`/sports/${s.key}/odds?regions=${region}&markets=h2h&oddsFormat=decimal`);
      if (r.remaining !== null) left = Math.min(left, r.remaining);
      const at = new Date().toISOString();
      fresh.set(s.key, (Array.isArray(r.json) ? r.json : []).flatMap((g: any) => {
        // Odds taken after the start are in-play prices and go stale at once.
        if (!g?.home_team || !g?.away_team || !(Date.parse(g.commence_time) > now)) return [];
        const c = consensus(g);
        return c ? [{ id: g.id, start: g.commence_time, home: g.home_team, away: g.away_team, at, ...c }] : [];
      }));
    } catch (e: any) {
      console.warn(`odds lines: ${e?.message || e}`);
    }
  });

  let total = 0;
  for (const s of active) {
    const list = games.get(s.key);
    if (!list) continue;
    const byId = new Map((stored.get(s.key)?.lines || []).map((l) => [l.id, l]));
    for (const l of fresh.get(s.key) || []) byId.set(l.id, l);
    // The free game list moves postponed games and drops cancelled ones.
    const lines = [...byId.values()]
      .filter((l) => list.has(l.id) && Date.parse(list.get(l.id).commence_time) > now)
      .map((l) => ({ ...l, start: list.get(l.id).commence_time }));
    total += lines.length;
    if (lines.length || stored.has(s.key)) await writeFeed(LINES + s.key, { sport: s.key, title: s.title, lines } satisfies LeagueLines);
  }
  await writeFeed(QUOTA, { remaining: left } satisfies Quota);
  return { leagues: active.length, refreshed: fresh.size, games: total, creditsLeft: left };
}

/** Runs the daily refresh if no instance has run it in the last 20 hours. */
export async function refreshLinesIfDue() {
  if (!process.env.ODDS_API_KEY || !(await claimFeed(JOB, 20 * 3600))) return null;
  try {
    return await refreshLines();
  } catch (e: any) {
    // Let a later visit try again in an hour rather than tomorrow.
    const { serviceDb } = await import('@/lib/predictions/feed-store');
    await serviceDb().from('feed_cache').update({ claimed_at: new Date(Date.now() - 19 * 3600 * 1000).toISOString() }).eq('key', JOB);
    throw e;
  }
}

/** Final scores of a league, looked up at most every `minAgeSeconds` (two credits each). */
export async function leagueScores(sport: string, minAgeSeconds: number): Promise<any[]> {
  const key = `odds:scores:${sport}`;
  if (await claimFeed(key, minAgeSeconds)) {
    const { json } = await call(`/sports/${encodeURIComponent(sport)}/scores/?daysFrom=3`);
    const done = (Array.isArray(json) ? json : []).filter((e: any) => e?.completed).map((e: any) => ({ id: e.id, scores: e.scores }));
    await writeFeed(key, done);
    return done;
  }
  return (await readFeed<any[]>(key))?.data ?? [];
}

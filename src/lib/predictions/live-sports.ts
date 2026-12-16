import { claimFeed, readFeed, writeFeed } from '@/lib/predictions/feed-store';

/**
 * Games in progress from API-Sports (football, basketball, ice hockey,
 * handball). Each sport has its own daily allowance on the same key, so the
 * refresh interval stretches with what is left of the day's requests.
 */

export type LiveSport = 'football' | 'basketball' | 'hockey' | 'handball';
export const LIVE_SPORTS: LiveSport[] = ['football', 'basketball', 'hockey', 'handball'];

export type LiveGame = {
  id: number;
  league: string;
  home: string;
  away: string;
  h: number;
  a: number;
  /** Share of regulation time left, 0-1. */
  left: number;
  clock: string;
  start: string;
};
type Feed = { games: LiveGame[]; quota: number };

const HOST: Record<LiveSport, string> = {
  football: 'https://v3.football.api-sports.io',
  basketball: 'https://v1.basketball.api-sports.io',
  hockey: 'https://v1.hockey.api-sports.io',
  handball: 'https://v1.handball.api-sports.io',
};
/** Requests kept back each day for settling bets. */
const RESERVE = 20;
/** Scores older than this are not shown as live. */
const MAX_AGE_MS = 25 * 60 * 1000;

export async function sportsApi(sport: LiveSport, path: string): Promise<{ rows: any[]; quota: number }> {
  const key = process.env.API_SPORTS_KEY;
  if (!key) throw new Error('API_SPORTS_KEY is not set');
  const res = await fetch(`${HOST[sport]}${path}`, { headers: { 'x-apisports-key': key }, cache: 'no-store', signal: AbortSignal.timeout(9000) });
  if (!res.ok) throw new Error(`API-Sports ${sport} HTTP ${res.status}`);
  const json = await res.json();
  // The API answers 200 with an `errors` object when a request is refused.
  const errors = json?.errors && !Array.isArray(json.errors) ? Object.values(json.errors) : json?.errors || [];
  if (errors.length) throw new Error(`API-Sports ${sport}: ${String(errors[0])}`);
  return { rows: json?.response || [], quota: Number(res.headers.get('x-ratelimit-requests-remaining') ?? 0) };
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

/** A game still open for bets, or null. Betting stops late in every game. */
function toLive(sport: LiveSport, g: any): LiveGame | null {
  const status = sport === 'football' ? g?.fixture?.status?.short : g?.status?.short;
  const base = {
    id: Number(sport === 'football' ? g?.fixture?.id : g?.id),
    league: String(g?.league?.name || ''),
    home: String(g?.teams?.home?.name || ''),
    away: String(g?.teams?.away?.name || ''),
    start: String(sport === 'football' ? g?.fixture?.date : g?.date),
  };
  const country = sport === 'football' ? g?.league?.country : g?.country?.name;
  if (country && country !== 'World' && !base.league.includes(country)) base.league = `${base.league}, ${country}`;
  let h: number, a: number, left: number, clock: string;
  if (sport === 'football') {
    const min = Number(g?.fixture?.status?.elapsed) || 0;
    if (!['1H', 'HT', '2H'].includes(status) || min >= 80) return null;
    [h, a, left, clock] = [Number(g?.goals?.home ?? 0), Number(g?.goals?.away ?? 0), clamp01((93 - min) / 93), status === 'HT' ? 'half time' : `${min}'`];
  } else if (sport === 'basketball') {
    const q = { Q1: 0, Q2: 1, BT: 1, HT: 2, Q3: 2 }[String(status)];
    if (q === undefined) return null;
    const played = /^Q/.test(status) ? clamp01((Number(g?.status?.timer) || 0) / (/^NBA/.test(String(g?.league?.name)) ? 12 : 10)) : 0;
    [h, a, left, clock] = [Number(g?.scores?.home?.total ?? 0), Number(g?.scores?.away?.total ?? 0), clamp01(1 - (q + played) / 4), status === 'HT' ? 'half time' : String(g?.status?.long || status)];
  } else if (sport === 'hockey') {
    const p = { P1: 0, P2: 1, BT: 1 }[String(status)];
    if (p === undefined) return null;
    const played = status === 'BT' ? 0 : clamp01((Number(g?.timer) || 0) / 20);
    [h, a, left, clock] = [Number(g?.scores?.home ?? 0), Number(g?.scores?.away ?? 0), clamp01(1 - (p + played) / 3), String(g?.status?.long || status)];
  } else {
    if (!['1H', 'HT'].includes(status)) return null;
    // No game clock in this feed: estimate from the kick-off time.
    const min = (Date.now() - Date.parse(base.start)) / 60000;
    [h, a, left, clock] = [Number(g?.scores?.home ?? 0), Number(g?.scores?.away ?? 0), status === 'HT' ? 0.5 : clamp01(Math.max(0.5, 1 - min / 80)), status === 'HT' ? 'half time' : 'first half'];
  }
  if (!base.id || !base.home || !base.away || base.home === base.away || !Number.isFinite(h) || !Number.isFinite(a) || !Number.isFinite(Date.parse(base.start))) return null;
  return { ...base, h, a, left, clock };
}

async function fetchLive(sport: LiveSport): Promise<Feed> {
  if (sport === 'football') {
    const { rows, quota } = await sportsApi(sport, '/fixtures?live=all');
    return { games: rows.map((g) => toLive(sport, g)).filter((g): g is LiveGame => !!g), quota };
  }
  // Games are filed under the UTC date they start on; just after midnight
  // yesterday's evening games are still running.
  const now = new Date();
  const days = [now, ...(now.getUTCHours() < 3 ? [new Date(now.getTime() - 86400000)] : [])].map((d) => d.toISOString().slice(0, 10));
  const rows: any[] = [];
  let quota = 0;
  for (const day of days) {
    const r = await sportsApi(sport, `/games?date=${day}`);
    rows.push(...r.rows);
    quota = r.quota;
  }
  return { games: rows.map((g) => toLive(sport, g)).filter((g): g is LiveGame => !!g), quota };
}

/**
 * Live games of one sport. `maxAgeSeconds` asks for fresher data than the
 * normal interval (used when a bet is placed).
 */
export async function liveGames(sport: LiveSport, maxAgeSeconds?: number): Promise<{ games: LiveGame[]; at: number }> {
  if (!process.env.API_SPORTS_KEY) return { games: [], at: 0 };
  const key = `live:${sport}`;
  const row = await readFeed<Feed>(key);
  const now = Date.now();
  const toMidnight = (Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1) - now) / 1000;
  const sameDay = row && new Date(row.at).toISOString().slice(0, 10) === new Date(now).toISOString().slice(0, 10);
  const spendable = (sameDay ? row.data.quota : 100) - RESERVE;
  const interval = maxAgeSeconds ?? (spendable <= 0 ? toMidnight : Math.min(1200, Math.max(120, toMidnight / spendable)));
  if (!row || now - row.at > interval * 1000) {
    if (await claimFeed(key, Math.max(20, interval * 0.9))) {
      try {
        const feed = await fetchLive(sport);
        await writeFeed(key, feed);
        return { games: feed.games, at: Date.now() };
      } catch (e: any) {
        console.warn(`live ${sport}: ${e?.message || e}`);
      }
    }
  }
  return row && now - row.at < MAX_AGE_MS ? { games: row.data.games, at: row.at } : { games: [], at: 0 };
}

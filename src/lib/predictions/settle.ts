import { claimFeed, readFeed, serviceDb as admin, writeFeed } from '@/lib/predictions/feed-store';
import { sportsApi, type LiveSport } from '@/lib/predictions/live-sports';
import { leagueScores } from '@/lib/predictions/odds-lines';
import { getDailyCloses } from '@/lib/yahoo-history';
import { addDays } from '@/lib/predictions/time';
import type { MarketRule } from '@/lib/predictions/markets';

/**
 * Settles pending bets whose market has resolved. Each bet is settled
 * once, atomically, by the pm_settle_bet database function, which also
 * credits the wallet. Bets whose result is not published yet stay pending;
 * after a 3-day grace period a bet with no result is void (stake returned).
 */

type PendingBet = { id: string; user_id: string; outcome_label: string; resolves_at: string; rule: MarketRule };
type Verdict = { result: 'Won' | 'Lost' | 'Void'; note: string } | null;

const GRACE_MS = 3 * 24 * 3600 * 1000;
const CUSTOM_GRACE_MS = 30 * 24 * 3600 * 1000;

const pastGrace = (b: PendingBet) => Date.now() > Date.parse(b.resolves_at) + GRACE_MS;

async function priceVerdicts(bets: PendingBet[]): Promise<Map<string, Verdict>> {
  const out = new Map<string, Verdict>();
  const groups = new Map<string, PendingBet[]>();
  for (const b of bets) {
    const r = b.rule as Extract<MarketRule, { kind: 'price' }>;
    const k = `${r.ticker}|${r.date}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(b);
  }
  for (const [k, list] of groups) {
    const [ticker, date] = k.split('|');
    const rows = await getDailyCloses(ticker, new Date(`${addDays(date, -10)}T00:00:00Z`), new Date(`${date}T00:00:00Z`), false);
    const onDay = rows.find((r) => r.date === date);
    const before = rows.filter((r) => r.date <= date).at(-1);
    for (const b of list) {
      const r = b.rule as Extract<MarketRule, { kind: 'price' }>;
      const grace = pastGrace(b);
      const bar = onDay ?? (grace ? before : undefined);
      if (!bar) {
        out.set(b.id, grace ? { result: 'Void', note: `No ${ticker} close found for ${date}` } : null);
        continue;
      }
      const yes = r.op === 'above' ? bar.close > r.target : bar.close < r.target;
      const won = (b.outcome_label === 'Yes') === yes;
      out.set(b.id, {
        result: won ? 'Won' : 'Lost',
        note: `${ticker} closed at ${bar.close.toPrecision(6)} on ${bar.date} (target ${r.op} ${r.target})`,
      });
    }
  }
  return out;
}

/** Lookups cost API allowance: look often at first, rarely once a result is late. */
const retryAfter = (bets: PendingBet[], soon: number, late: number) =>
  bets.some((b) => Date.now() - Date.parse(b.resolves_at) < 6 * 3600 * 1000) ? soon : late;

type GameRule = Extract<MarketRule, { kind: 'football' | 'apisports' }>;
type Final = { h: number; a: number } | 'void' | null;

/** Score that decides the bet, or 'void', or null while the game is not over. */
export function finalScore(sport: LiveSport, g: any): Final {
  const status = sport === 'football' ? g?.fixture?.status?.short : g?.status?.short;
  if (['PST', 'POST', 'CANC', 'ABD', 'AWD', 'WO', 'AW'].includes(status)) return 'void';
  if (!['FT', 'AET', 'PEN', 'AOT', 'AP'].includes(status)) return null;
  let h: unknown, a: unknown;
  if (sport === 'football') [h, a] = [g.score?.fulltime?.home ?? g.goals?.home, g.score?.fulltime?.away ?? g.goals?.away];
  else if (sport === 'basketball') [h, a] = [g.scores?.home?.total, g.scores?.away?.total];
  else if (status === 'FT') [h, a] = [g.scores?.home, g.scores?.away];
  // Hockey and handball go past regulation only when the score is level.
  else [h, a] = [0, 0];
  return typeof h === 'number' && typeof a === 'number' ? { h, a } : null;
}

async function gameVerdicts(bets: PendingBet[]): Promise<Map<string, Verdict>> {
  const out = new Map<string, Verdict>();
  const games = new Map<string, { sport: LiveSport; id: number; bets: PendingBet[] }>();
  for (const b of bets) {
    const r = b.rule as GameRule;
    const sport: LiveSport = r.kind === 'football' ? 'football' : r.sport;
    const id = r.kind === 'football' ? r.fixtureId : r.gameId;
    const k = `${sport}:${id}`;
    if (!games.has(k)) games.set(k, { sport, id, bets: [] });
    games.get(k)!.bets.push(b);
  }
  for (const [k, { sport, id, bets: list }] of games) {
    let final: Final = null;
    try {
      // One lookup per game (the free plan has no bulk lookup), at most every 15 minutes.
      const key = `result:${k}`;
      if (await claimFeed(key, retryAfter(list, 15 * 60, 6 * 3600))) {
        const { rows } = await sportsApi(sport, `/${sport === 'football' ? 'fixtures' : 'games'}?id=${id}`);
        final = rows[0] ? finalScore(sport, rows[0]) : null;
        if (final) await writeFeed(key, final);
      } else {
        final = (await readFeed<Final>(key))?.data ?? null;
      }
    } catch (e: any) {
      console.warn(`settle ${k}: ${e?.message || e}`); // Tried again on the next run.
    }
    for (const b of list) {
      const r = b.rule as GameRule;
      if (final === 'void') out.set(b.id, { result: 'Void', note: 'Game postponed or not completed' });
      else if (final) {
        const result = final.h > final.a ? 'home' : final.h < final.a ? 'away' : 'draw';
        const note = result === 'draw' && sport !== 'football' ? 'Level at the end of regulation' : `Final score ${final.h}-${final.a}`;
        out.set(b.id, { result: r.picks[b.outcome_label] === result ? 'Won' : 'Lost', note });
      } else out.set(b.id, pastGrace(b) ? { result: 'Void', note: 'No final result published within 3 days' } : null);
    }
  }
  return out;
}

async function oddsApiVerdicts(bets: PendingBet[]): Promise<Map<string, Verdict>> {
  const out = new Map<string, Verdict>();
  const bySport = new Map<string, PendingBet[]>();
  for (const b of bets) {
    const r = b.rule as Extract<MarketRule, { kind: 'oddsapi' }>;
    if (!bySport.has(r.sportKey)) bySport.set(r.sportKey, []);
    bySport.get(r.sportKey)!.push(b);
  }
  for (const [sport, list] of bySport) {
    const events = new Map<string, any>();
    try {
      for (const e of await leagueScores(sport, retryAfter(list, 3600, 12 * 3600))) events.set(e.id, e);
    } catch (e: any) {
      console.warn(`settle ${sport}: ${e?.message || e}`); // Tried again on the next run.
    }
    for (const b of list) {
      const r = b.rule as Extract<MarketRule, { kind: 'oddsapi' }>;
      const e = events.get(r.eventId);
      if (Array.isArray(e?.scores)) {
        const score = (name: string) => Number(e.scores.find((s: any) => s?.name === name)?.score);
        const h = score(r.home), a = score(r.away);
        if (Number.isFinite(h) && Number.isFinite(a)) {
          const note = `Final ${r.home} ${h} - ${a} ${r.away}`;
          // No draw was on offer, so a tie returns the stake.
          if (h === a && r.draw === false) {
            out.set(b.id, { result: 'Void', note: `${note}, tie` });
            continue;
          }
          const winner = h > a ? r.home : h < a ? r.away : 'Draw';
          out.set(b.id, { result: b.outcome_label === winner ? 'Won' : 'Lost', note });
          continue;
        }
      }
      out.set(b.id, pastGrace(b) ? { result: 'Void', note: 'No final result published within 3 days' } : null);
    }
  }
  return out;
}

export async function settleDueBets(opts: { userId?: string; limit?: number } = {}) {
  const db = admin();
  // Results are checked from one hour after the market resolves.
  let q = db.from('prediction_bets')
    .select('id, user_id, outcome_label, resolves_at, rule')
    .eq('status', 'Pending')
    // Custom markets wait for their creator until the 30 days are up.
    .or(`rule->>kind.neq.custom,resolves_at.lt.${new Date(Date.now() - CUSTOM_GRACE_MS).toISOString()}`)
    .lte('resolves_at', new Date(Date.now() - 3600 * 1000).toISOString())
    .order('resolves_at', { ascending: true })
    .limit(opts.limit ?? 200);
  if (opts.userId) q = q.eq('user_id', opts.userId);
  const { data, error } = await q;
  if (error) throw new Error(`settle: ${error.message}`);
  const bets = (data || []) as PendingBet[];
  const byKind = (k: MarketRule['kind']) => bets.filter((b) => b.rule?.kind === k);

  const verdicts = new Map<string, Verdict>([
    ...(await priceVerdicts(byKind('price'))),
    ...(await gameVerdicts([...byKind('football'), ...byKind('apisports')])),
    ...(await oddsApiVerdicts(byKind('oddsapi'))),
  ]);
  // Creators settle their own markets; one left open for 30 days is void.
  for (const b of byKind('custom')) {
    const { marketId } = b.rule as Extract<MarketRule, { kind: 'custom' }>;
    const { error: e } = await db.rpc('pm_resolve_market', { p_user: b.user_id, p_market: marketId, p_outcome: 'Void', p_note: 'Not settled within 30 days' });
    if (e && !e.message.includes('MARKET_NOT_OPEN')) console.error(`expire ${marketId}: ${e.message}`);
  }
  // A bet with an unknown rule can never settle: return the stake.
  for (const b of bets) {
    if (!verdicts.has(b.id) && !['price', 'football', 'apisports', 'oddsapi', 'custom'].includes(b.rule?.kind)) {
      verdicts.set(b.id, { result: 'Void', note: 'Unknown market rule' });
    }
  }

  let settled = 0;
  for (const [id, v] of verdicts) {
    if (!v) continue;
    const { data: res, error: err } = await db.rpc('pm_settle_bet', { p_bet: id, p_result: v.result, p_note: v.note });
    if (err) console.error(`settle ${id}: ${err.message}`);
    else if (res?.settled) settled++;
  }
  return { checked: bets.length, settled };
}

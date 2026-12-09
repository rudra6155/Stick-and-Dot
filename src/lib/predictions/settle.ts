import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { getDailyCloses } from '@/lib/yahoo-history';
import { addDays } from '@/lib/predictions/time';
import type { MarketRule } from '@/lib/predictions/markets';

/**
 * Settles pending bets whose market has resolved. Each bet is settled
 * once, atomically, by the pm_settle_bet database function, which also
 * credits the wallet. Bets whose result is not published yet stay pending;
 * after a 3-day grace period a bet with no result is void (stake returned).
 */

type PendingBet = { id: string; outcome_label: string; resolves_at: string; rule: MarketRule };
type Verdict = { result: 'Won' | 'Lost' | 'Void'; note: string } | null;

const GRACE_MS = 3 * 24 * 3600 * 1000;
const VOID_STATUSES = new Set(['PST', 'CANC', 'ABD', 'AWD', 'WO']);

function admin() {
  return createClient(getSupabaseUrl(), getSupabaseServiceKey(), { auth: { persistSession: false } });
}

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

async function footballVerdicts(bets: PendingBet[]): Promise<Map<string, Verdict>> {
  const out = new Map<string, Verdict>();
  const key = process.env.API_SPORTS_KEY;
  if (!key) return out;
  const ids = [...new Set(bets.map((b) => (b.rule as Extract<MarketRule, { kind: 'football' }>).fixtureId))];
  const fixtures = new Map<number, any>();
  for (let i = 0; i < ids.length; i += 20) {
    try {
      const res = await fetch(`https://v3.football.api-sports.io/fixtures?ids=${ids.slice(i, i + 20).join('-')}`, {
        headers: { 'x-apisports-key': key },
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) continue;
      for (const f of (await res.json())?.response || []) fixtures.set(Number(f?.fixture?.id), f);
    } catch {
      // Try again on the next run.
    }
  }
  for (const b of bets) {
    const r = b.rule as Extract<MarketRule, { kind: 'football' }>;
    const f = fixtures.get(r.fixtureId);
    const status = f?.fixture?.status?.short;
    if (status && VOID_STATUSES.has(status)) {
      out.set(b.id, { result: 'Void', note: `Match ${status === 'PST' ? 'postponed' : 'not completed'} (${status})` });
      continue;
    }
    if (f && ['FT', 'AET', 'PEN'].includes(status)) {
      const h = f.score?.fulltime?.home ?? f.goals?.home;
      const a = f.score?.fulltime?.away ?? f.goals?.away;
      if (typeof h === 'number' && typeof a === 'number') {
        const result = h > a ? 'home' : h < a ? 'away' : 'draw';
        const won = r.picks[b.outcome_label] === result;
        out.set(b.id, { result: won ? 'Won' : 'Lost', note: `Full time ${h}-${a}` });
        continue;
      }
    }
    out.set(b.id, pastGrace(b) ? { result: 'Void', note: 'No final result published within 3 days' } : null);
  }
  return out;
}

async function oddsApiVerdicts(bets: PendingBet[]): Promise<Map<string, Verdict>> {
  const out = new Map<string, Verdict>();
  const key = process.env.ODDS_API_KEY;
  if (!key) return out;
  const bySport = new Map<string, PendingBet[]>();
  for (const b of bets) {
    const r = b.rule as Extract<MarketRule, { kind: 'oddsapi' }>;
    if (!bySport.has(r.sportKey)) bySport.set(r.sportKey, []);
    bySport.get(r.sportKey)!.push(b);
  }
  for (const [sport, list] of bySport) {
    const events = new Map<string, any>();
    const ids = [...new Set(list.map((b) => (b.rule as Extract<MarketRule, { kind: 'oddsapi' }>).eventId))];
    try {
      const res = await fetch(
        `https://api.the-odds-api.com/v4/sports/${encodeURIComponent(sport)}/scores/?daysFrom=3&eventIds=${ids.map(encodeURIComponent).join(',')}&apiKey=${encodeURIComponent(key)}`,
        { cache: 'no-store', signal: AbortSignal.timeout(10000) }
      );
      if (res.ok) for (const e of (await res.json()) || []) events.set(e.id, e);
    } catch {
      // Try again on the next run.
    }
    for (const b of list) {
      const r = b.rule as Extract<MarketRule, { kind: 'oddsapi' }>;
      const e = events.get(r.eventId);
      if (e?.completed && Array.isArray(e.scores)) {
        const score = (name: string) => Number(e.scores.find((s: any) => s?.name === name)?.score);
        const h = score(r.home), a = score(r.away);
        if (Number.isFinite(h) && Number.isFinite(a)) {
          const winner = h > a ? r.home : h < a ? r.away : 'Draw';
          out.set(b.id, { result: b.outcome_label === winner ? 'Won' : 'Lost', note: `Final ${r.home} ${h} - ${a} ${r.away}` });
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
    .select('id, outcome_label, resolves_at, rule')
    .eq('status', 'Pending')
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
    ...(await footballVerdicts(byKind('football'))),
    ...(await oddsApiVerdicts(byKind('oddsapi'))),
  ]);
  // A bet with an unknown rule can never settle: return the stake.
  for (const b of bets) {
    if (!verdicts.has(b.id) && !['price', 'football', 'oddsapi'].includes(b.rule?.kind)) {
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

import { unstable_cache } from 'next/cache';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { normalizeAssetClass, pickCanonicalAssetRow } from '@/lib/asset-utils';
import { getLiveQuotes } from '@/lib/live-quotes';
import { daysAgo, getDailyClosesMany } from '@/lib/yahoo-history';
import { WINDOWS, type Board, type WindowId } from '@/lib/leaderboard-windows';

/**
 * Leaderboard data, read on the server with the service role. Users appear
 * under a display name they choose (never their email); their holdings are
 * visible to others only if they opt in on their profile.
 */

export type PickPerf = {
  ticker: string;
  assetClass: string;
  pickedAtPrice: number;
  currentPrice: number | null;
  live: boolean;
  roi: number | null;
  createdAt: string;
};

function admin() {
  return createClient(getSupabaseUrl(), getSupabaseServiceKey(), { auth: { persistSession: false } });
}

export function fallbackName(userId: string) {
  return `Investor ${userId.replace(/-/g, '').slice(0, 6).toUpperCase()}`;
}

/** Current price per ticker: live quote first, visible snapshot row second. */
async function currentPrices(tickers: string[]) {
  const live = await getLiveQuotes(tickers);
  const out = new Map<string, { price: number; live: boolean }>();
  for (const [t, q] of live) out.set(t, { price: q.price, live: true });
  const missing = tickers.filter((t) => !out.has(t));
  if (missing.length) {
    const { data } = await admin()
      .from('asset_snapshots')
      .select('ticker, asset_class, price, is_hidden, market_cap:market_cap_usd')
      .in('ticker', missing)
      .eq('is_hidden', false);
    const grouped = new Map<string, any[]>();
    (data || []).forEach((r) => grouped.set(r.ticker, [...(grouped.get(r.ticker) || []), r]));
    for (const [t, rows] of grouped) {
      const row = pickCanonicalAssetRow(rows);
      if (row && Number(row.price) > 0) out.set(t, { price: Number(row.price), live: false });
    }
  }
  return out;
}

function perf(p: any, prices: Map<string, { price: number; live: boolean }>): PickPerf {
  const now = prices.get(p.ticker);
  const picked = Number(p.picked_at_price);
  const roi = now && picked > 0 ? ((now.price - picked) / picked) * 100 : null;
  return {
    ticker: p.ticker,
    assetClass: normalizeAssetClass(p.asset_class),
    pickedAtPrice: picked,
    currentPrice: now?.price ?? null,
    live: now?.live ?? false,
    roi: roi !== null && Number.isFinite(roi) ? roi : null,
    createdAt: p.created_at,
  };
}

type Scores = Record<string, Partial<Record<WindowId, { picks: number; up: number; roi: number }>>>;

/**
 * Average pick return per investor for every period at once. A pick made
 * before the period starts counts from the last close before it; a newer pick
 * counts from its entry price. Shared by all instances and rebuilt in the
 * background, so opening the page never waits on price feeds after the first
 * time.
 */
const investorScores = unstable_cache(
  async (): Promise<Scores> => {
    const { data: picks, error } = await admin().from('user_picks').select('user_id, ticker, picked_at_price, created_at').limit(10000);
    if (error) throw new Error(error.message);
    const tickers = [...new Set((picks || []).map((p) => p.ticker))];
    const [prices, closes] = await Promise.all([currentPrices(tickers), getDailyClosesMany(tickers, daysAgo(45), new Date(), 20, false)]);

    const sums: Record<string, Partial<Record<WindowId, { picks: number; up: number; sum: number }>>> = {};
    for (const { id, days } of WINDOWS) {
      const from = days === null ? null : daysAgo(days);
      for (const p of picks || []) {
        const now = prices.get(p.ticker)?.price;
        const older = from !== null && new Date(p.created_at) < from;
        const base = older
          ? (closes.get(p.ticker) || []).filter((c) => c.date <= from.toISOString().slice(0, 10)).at(-1)?.close
          : Number(p.picked_at_price);
        if (!now || !base || !(base > 0)) continue;
        const roi = ((now - base) / base) * 100;
        if (!Number.isFinite(roi)) continue;
        const cell = ((sums[p.user_id] ??= {})[id] ??= { picks: 0, up: 0, sum: 0 });
        cell.picks++;
        cell.sum += roi;
        if (roi > 0) cell.up++;
      }
    }
    const out: Scores = {};
    for (const [user, cells] of Object.entries(sums)) {
      out[user] = {};
      for (const [id, c] of Object.entries(cells)) out[user][id as WindowId] = { picks: c.picks, up: c.up, roi: c.sum / c.picks };
    }
    return out;
  },
  ['leaderboard-scores-v1'],
  { revalidate: 120, tags: ['leaderboard'] }
);

/** Every period's board. Names and privacy are read fresh, so changes show at once. */
export async function loadLeaderboard(viewerId: string): Promise<Record<WindowId, Board>> {
  const [scores, { data: profiles }] = await Promise.all([
    investorScores(),
    admin().from('profiles').select('user_id, display_name, is_public'),
  ]);
  const prof = new Map((profiles || []).map((p) => [p.user_id, p]));
  const boards = {} as Record<WindowId, Board>;
  for (const { id } of WINDOWS) {
    boards[id] = Object.entries(scores).flatMap(([userId, cells]) => {
      const c = cells[id];
      if (!c) return [];
      const p = prof.get(userId);
      const isYou = userId === viewerId;
      return [{ userId, name: p?.display_name || fallbackName(userId), isYou, canOpen: isYou || Boolean(p?.is_public), ...c }];
    }).sort((a, b) => b.roi - a.roi);
  }
  return boards;
}

export async function loadProfile(userId: string) {
  const db = admin();
  const [{ data: profile }, { data: picks }] = await Promise.all([
    db.from('profiles').select('display_name, is_public').eq('user_id', userId).maybeSingle(),
    db.from('user_picks').select('ticker, asset_class, picked_at_price, created_at').eq('user_id', userId)
      .order('created_at', { ascending: false }).limit(100),
  ]);
  const prices = await currentPrices([...new Set((picks || []).map((p) => p.ticker))]);
  return {
    name: profile?.display_name || fallbackName(userId),
    isPublic: Boolean(profile?.is_public),
    picks: (picks || []).map((p) => perf(p, prices)),
  };
}

import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { normalizeAssetClass, pickCanonicalAssetRow } from '@/lib/asset-utils';
import { getLiveQuotes } from '@/lib/live-quotes';

/**
 * Leaderboard data, read on the server with the service role. Users appear
 * under a display name they choose (never their email); their holdings are
 * visible to others only if they opt in on their profile.
 */

export const MIN_PICKS = 3;
export const MIN_CLASSES = 2;

export type PickPerf = {
  ticker: string;
  assetClass: string;
  pickedAtPrice: number;
  currentPrice: number | null;
  live: boolean;
  roi: number | null;
  createdAt: string;
};

export type RankedUser = {
  userId: string;
  name: string;
  isPublic: boolean;
  picks: number;
  classes: number;
  avgRoi: number;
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

export async function loadLeaderboard(windowDays: number | null) {
  const db = admin();
  let q = db.from('user_picks').select('user_id, ticker, asset_class, picked_at_price, created_at');
  if (windowDays) q = q.gte('created_at', new Date(Date.now() - windowDays * 86400000).toISOString());
  const [{ data: picks, error }, { data: profiles }] = await Promise.all([
    q.limit(10000),
    db.from('profiles').select('user_id, display_name, is_public'),
  ]);
  if (error) throw new Error(error.message);
  const prof = new Map((profiles || []).map((p) => [p.user_id, p]));
  const prices = await currentPrices([...new Set((picks || []).map((p) => p.ticker))]);

  const byUser = new Map<string, PickPerf[]>();
  for (const p of picks || []) byUser.set(p.user_id, [...(byUser.get(p.user_id) || []), perf(p, prices)]);

  const ranked: RankedUser[] = [];
  let notEligible = 0;
  for (const [userId, list] of byUser) {
    const scored = list.filter((p) => p.roi !== null);
    const classes = new Set(scored.map((p) => p.assetClass)).size;
    if (scored.length < MIN_PICKS || classes < MIN_CLASSES) {
      notEligible++;
      continue;
    }
    const p = prof.get(userId);
    ranked.push({
      userId,
      name: p?.display_name || fallbackName(userId),
      isPublic: Boolean(p?.is_public),
      picks: scored.length,
      classes,
      avgRoi: scored.reduce((s, x) => s + (x.roi as number), 0) / scored.length,
    });
  }
  ranked.sort((a, b) => b.avgRoi - a.avgRoi);
  return { ranked, notEligible };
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

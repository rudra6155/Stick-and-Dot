export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/server';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { resolveMarketForBet, toPublic } from '@/lib/predictions/markets';
import { settleDueBets } from '@/lib/predictions/settle';

/**
 * Paper-trading wallet and bets. All balance changes run in database
 * functions with the service role; the browser can only read its own rows.
 *   GET                         wallet, recent bets (settles due bets first)
 *   POST {action:'bet', ...}    place a bet at the server's current odds
 *   POST {action:'cancel', id}  withdraw within 5 minutes of placing
 *   POST {action:'faucet'}      $10,000 once a day when balance < $1,000
 */

const ERRORS: Record<string, [number, string]> = {
  INSUFFICIENT_FUNDS: [400, 'Insufficient balance.'],
  STAKE_OUT_OF_RANGE: [400, 'Stake must be between $1 and $100,000.'],
  MARKET_CLOSED: [410, 'This market is closed.'],
  CANCEL_WINDOW_CLOSED: [409, 'This bet can no longer be withdrawn: it is already settled or withdrawn, or more than 5 minutes have passed.'],
  FAUCET_UNAVAILABLE: [409, 'Paper funds can be claimed once every 24 hours, when your balance is under $1,000.'],
};

function admin() {
  return createAdminClient(getSupabaseUrl(), getSupabaseServiceKey(), { auth: { persistSession: false } });
}

function rpcError(message: string) {
  const code = Object.keys(ERRORS).find((k) => message.includes(k));
  const [status, text] = code ? ERRORS[code] : [500, 'Something went wrong. Please try again.'];
  if (!code) console.error('predictions rpc error:', message);
  return NextResponse.json({ error: text }, { status });
}

async function currentUser() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  return user;
}

async function walletState(userId: string) {
  const db = admin();
  await db.rpc('pm_ensure_wallet', { p_user: userId });
  const [{ data: wallet }, { data: bets }] = await Promise.all([
    db.from('prediction_wallets').select('balance, last_faucet_at').eq('user_id', userId).maybeSingle(),
    db.from('prediction_bets')
      .select('id, market_id, market_title, category, outcome_label, odds, stake, status, resolves_at, placed_at, settled_at, payout, settle_note')
      .eq('user_id', userId)
      .order('placed_at', { ascending: false })
      .limit(200),
  ]);
  const balance = Number(wallet?.balance ?? 0);
  const last = wallet?.last_faucet_at ? Date.parse(wallet.last_faucet_at) : 0;
  return {
    balance,
    faucetAvailable: balance < 1000 && Date.now() - last > 24 * 3600 * 1000,
    bets: (bets || []).map((b) => ({ ...b, odds: Number(b.odds), stake: Number(b.stake), payout: b.payout === null ? null : Number(b.payout) })),
  };
}

export async function GET() {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in to use predictions.' }, { status: 401 });
  try {
    await settleDueBets({ userId: user.id, limit: 50 });
  } catch (e: any) {
    console.error('settle on load failed:', e?.message || e);
  }
  return NextResponse.json(await walletState(user.id), { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(req: NextRequest) {
  const user = await currentUser();
  if (!user) return NextResponse.json({ error: 'Sign in to use predictions.' }, { status: 401 });
  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 });
  }
  const db = admin();

  if (body?.action === 'faucet') {
    const { error } = await db.rpc('pm_claim_faucet', { p_user: user.id });
    if (error) return rpcError(error.message);
    return NextResponse.json(await walletState(user.id));
  }

  if (body?.action === 'cancel') {
    if (typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id)) {
      return NextResponse.json({ error: 'Invalid bet.' }, { status: 400 });
    }
    const { error } = await db.rpc('pm_cancel_bet', { p_user: user.id, p_bet: body.id });
    if (error) return rpcError(error.message);
    return NextResponse.json(await walletState(user.id));
  }

  if (body?.action === 'bet') {
    const marketId = typeof body.marketId === 'string' ? body.marketId.slice(0, 200) : '';
    const outcomeLabel = typeof body.outcome === 'string' ? body.outcome : '';
    const stake = Math.round(Number(body.stake) * 100) / 100;
    const expectedOdds = Number(body.expectedOdds);
    if (!marketId || !outcomeLabel || !Number.isFinite(stake)) {
      return NextResponse.json({ error: 'Invalid bet.' }, { status: 400 });
    }
    if (stake < 1 || stake > 100000) return NextResponse.json({ error: ERRORS.STAKE_OUT_OF_RANGE[1] }, { status: 400 });

    const market = await resolveMarketForBet(marketId);
    if (!market || Date.parse(market.closesAt) <= Date.now()) {
      return NextResponse.json({ error: 'This market is closed or no longer offered.' }, { status: 410 });
    }
    const outcome = market.outcomes.find((o) => o.label === outcomeLabel);
    if (!outcome) return NextResponse.json({ error: 'That outcome is not part of this market.' }, { status: 400 });
    // Odds are always the server's current price; if they moved, ask again.
    if (Number.isFinite(expectedOdds) && Math.abs(outcome.odds - expectedOdds) > Math.max(0.02, expectedOdds * 0.02)) {
      return NextResponse.json(
        { error: `Odds moved to ${outcome.odds.toFixed(2)}x. Review and place again.`, odds: outcome.odds, market: toPublic(market) },
        { status: 409 }
      );
    }
    const { error } = await db.rpc('pm_place_bet', {
      p_user: user.id,
      p_market_id: market.id,
      p_title: market.title,
      p_category: market.category,
      p_outcome: outcome.label,
      p_odds: outcome.odds,
      p_stake: stake,
      p_rule: market.rule,
      p_resolves_at: market.resolvesAt,
    });
    if (error) return rpcError(error.message);
    return NextResponse.json({ ...(await walletState(user.id)), placedOdds: outcome.odds });
  }

  return NextResponse.json({ error: 'Unknown action.' }, { status: 400 });
}

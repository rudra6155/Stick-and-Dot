export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { createClient as createAdminClient } from '@supabase/supabase-js';
import { createClient } from '@/utils/supabase/server';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { customMarket, customMarketsOf, resolveMarketForBet, toPublic } from '@/lib/predictions/markets';
import { settleDueBets } from '@/lib/predictions/settle';
import { CUSTOM_CATEGORIES } from '@/utils/sportsData';

/**
 * Paper-trading wallet and bets. All balance changes run in database
 * functions with the service role; the browser can only read its own rows.
 *   GET                         wallet, recent bets (settles due bets first)
 *   POST {action:'bet', ...}    place a bet at the server's current odds
 *   POST {action:'cancel', id}  withdraw within 5 minutes of placing
 *   POST {action:'faucet'}      $10,000 once a day when balance < $1,000
 *   POST {action:'create-market', question, category, yesPct, closesAt, side, stake}
 *   POST {action:'resolve-market', id, outcome}  creator only: Yes, No or Void
 */

const ERRORS: Record<string, [number, string]> = {
  INSUFFICIENT_FUNDS: [400, 'Insufficient balance.'],
  STAKE_OUT_OF_RANGE: [400, 'Stake must be between $1 and $100,000.'],
  MARKET_CLOSED: [410, 'This market is closed.'],
  CANCEL_WINDOW_CLOSED: [409, 'This bet can no longer be withdrawn: it is already settled or withdrawn, or more than 5 minutes have passed.'],
  TOO_MANY_MARKETS: [409, 'You have 50 open markets. Settle some before creating more.'],
  BAD_CLOSE_TIME: [400, 'Pick a closing time at least 5 minutes and at most 5 years from now.'],
  MARKET_NOT_OPEN: [409, 'This market is already settled.'],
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
  const [{ data: wallet }, { data: bets }, custom] = await Promise.all([
    db.from('prediction_wallets').select('balance, last_faucet_at').eq('user_id', userId).maybeSingle(),
    db.from('prediction_bets')
      .select('id, market_id, market_title, category, outcome_label, odds, stake, status, resolves_at, placed_at, settled_at, payout, settle_note')
      .eq('user_id', userId)
      .order('placed_at', { ascending: false })
      .limit(200),
    customMarketsOf(userId),
  ]);
  const balance = Number(wallet?.balance ?? 0);
  const last = wallet?.last_faucet_at ? Date.parse(wallet.last_faucet_at) : 0;
  return {
    balance,
    customMarkets: custom.map((m) => toPublic(customMarket(m))),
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

  if (body?.action === 'create-market') {
    const question = typeof body.question === 'string' ? body.question.replace(/\s+/g, ' ').trim() : '';
    const yesPct = Math.round(Number(body.yesPct) * 10) / 10;
    const closesAt = Date.parse(body.closesAt);
    const stake = Math.round(Number(body.stake || 0) * 100) / 100;
    const bad = (error: string) => NextResponse.json({ error }, { status: 400 });
    if (question.length < 5 || question.length > 200) return bad('Write a question between 5 and 200 characters.');
    if (!CUSTOM_CATEGORIES.includes(body.category)) return bad('Pick a category.');
    if (!(yesPct >= 2 && yesPct <= 98)) return bad('The chance of Yes must be between 2% and 98%.');
    if (!Number.isFinite(closesAt)) return bad(ERRORS.BAD_CLOSE_TIME[1]);
    if (!(stake === 0 || (stake >= 1 && stake <= 100000))) return bad(ERRORS.STAKE_OUT_OF_RANGE[1]);
    if (stake > 0 && body.side !== 'Yes' && body.side !== 'No') return bad('Pick a side for your stake.');
    const { error } = await db.rpc('pm_create_market', {
      p_user: user.id, p_question: question, p_category: body.category, p_yes_pct: yesPct,
      p_closes_at: new Date(closesAt).toISOString(), p_side: body.side === 'No' ? 'No' : 'Yes', p_stake: stake,
    });
    if (error) return rpcError(error.message);
    return NextResponse.json(await walletState(user.id));
  }

  if (body?.action === 'resolve-market') {
    if (typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.id) || !['Yes', 'No', 'Void'].includes(body.outcome)) {
      return NextResponse.json({ error: 'Invalid market.' }, { status: 400 });
    }
    const note = body.outcome === 'Void' ? 'Voided by you, stake returned' : `You settled this market as ${body.outcome}`;
    const { error } = await db.rpc('pm_resolve_market', { p_user: user.id, p_market: body.id, p_outcome: body.outcome, p_note: note });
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

    const market = await resolveMarketForBet(marketId, user.id);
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

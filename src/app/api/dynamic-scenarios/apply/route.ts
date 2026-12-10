export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js'
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { createClient as createServerClient } from '@/utils/supabase/server';
import { getLiveQuotes } from '@/lib/live-quotes';
import { classifyStockSubClass, normalizeAssetClass } from '@/lib/asset-utils';

const supabaseAdmin = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

export async function POST(req: NextRequest) {
  let body;
  try {
    body = await req.json();
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
    }
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }

  // Sign-in is checked before any input is looked at.
  const supabase = await createServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  const { scenario_id, total_amount } = body;

  if (!scenario_id || typeof scenario_id !== 'string') {
    return NextResponse.json({ error: 'scenario_id is required' }, { status: 400 });
  }

  const investAmount = Number(total_amount);
  if (!investAmount || investAmount <= 0 || investAmount > 1000000) {
    return NextResponse.json({ error: 'total_amount must be between $1 and $1,000,000' }, { status: 400 });
  }

  try {
    // Fetch the scenario
    const { data: scenario, error: scenarioErr } = await supabaseAdmin
      .from('dynamic_scenarios')
      .select('preset_portfolio')
      .eq('id', scenario_id)
      .single();

    if (scenarioErr || !scenario) {
      return NextResponse.json({ error: 'Scenario not found' }, { status: 404 });
    }

    const preset = scenario.preset_portfolio as Array<{
      ticker: string;
      name: string;
      asset_class: string;
      weight: number;
      price: number;
    }>;

    if (!Array.isArray(preset) || preset.length === 0) {
      return NextResponse.json({ error: 'Scenario has no preset portfolio' }, { status: 400 });
    }

    // Check which tickers user already has
    const { data: existingPicks, error: existingErr } = await supabaseAdmin
      .from('user_picks')
      .select('ticker')
      .eq('user_id', user.id);

    if (existingErr) {
      console.error('Failed to query existing user picks:', existingErr);
      return NextResponse.json({ error: 'Failed to verify existing holdings' }, { status: 500 });
    }

    const existingTickers = new Set((existingPicks || []).map((p: any) => p.ticker));

    // Prices: live quote in major units first, stored visible snapshot second.
    const presetTickers = Array.from(new Set(preset.map((p) => p?.ticker).filter((x): x is string => typeof x === 'string' && x.length > 0))).slice(0, 20);
    const [{ data: snapshotRows }, live] = await Promise.all([
      supabaseAdmin
        .from('asset_snapshots')
        .select('ticker, price, asset_class, market_cap_usd')
        .eq('is_hidden', false)
        .in('ticker', presetTickers)
        .order('market_cap_usd', { ascending: false, nullsFirst: false }),
      getLiveQuotes(presetTickers).catch(() => new Map()),
    ]);
    const snap: Record<string, { price: number; asset_class: string }> = {};
    (snapshotRows || []).forEach((row: any) => {
      if (row.ticker && !snap[row.ticker]) snap[row.ticker] = { price: Number(row.price) || 0, asset_class: row.asset_class };
    });

    const savedClassFor = (ticker: string, rawClass: string) => {
      if (normalizeAssetClass(rawClass) !== 'Stocks') return rawClass;
      const reg = classifyStockSubClass(rawClass, ticker);
      return reg === 'Indian' ? 'Indian Stock' : reg === 'International' ? 'International' : 'US Stock';
    };

    // Eligible = listed, not already held, priced, positive weight. Weights are
    // renormalised over exactly these, so the full amount is allocated.
    const skippedTickers: string[] = [];
    const eligible: { ticker: string; weight: number; price: number; asset_class: string }[] = [];
    for (const asset of preset) {
      const ticker = asset?.ticker;
      if (!ticker || !presetTickers.includes(ticker)) continue;
      const weight = Number(asset.weight);
      const listed = snap[ticker];
      const livePrice = live.get(ticker)?.price;
      const price = livePrice && livePrice > 0 ? livePrice : listed?.price || 0;
      if (existingTickers.has(ticker) || !listed || !(price > 0) || !(weight > 0) || !Number.isFinite(weight)) {
        skippedTickers.push(ticker);
        continue;
      }
      if (eligible.some((x) => x.ticker === ticker)) continue;
      eligible.push({ ticker, weight, price, asset_class: savedClassFor(ticker, listed.asset_class) });
    }
    const totalWeight = eligible.reduce((s, a) => s + a.weight, 0);

    const newPicks = eligible
      .map((a) => {
        const amount = Math.round(((investAmount * a.weight) / totalWeight) * 100) / 100;
        return {
          user_id: user.id,
          ticker: a.ticker,
          asset_class: a.asset_class,
          amount,
          quantity: amount / a.price,
          holding_period: 'Medium (Months)',
          picked_at_price: a.price,
        };
      })
      .filter((p) => p.amount >= 0.01);

    // Insert all new picks
    if (newPicks.length > 0) {
      const { error: insertErr } = await supabaseAdmin
        .from('user_picks')
        .insert(newPicks);

      if (insertErr) {
        console.error('Failed to insert preset picks:', insertErr);
        return NextResponse.json({ error: 'Failed to add assets to portfolio' }, { status: 500 });
      }
    }

    const totalInvested = newPicks.reduce((sum, p) => sum + p.amount, 0);

    return NextResponse.json({
      success: true,
      added: newPicks.length,
      skipped: skippedTickers.length,
      skipped_tickers: skippedTickers,
      total_invested: Math.round(totalInvested * 100) / 100,
    });
  } catch (err: any) {
    console.error('dynamic-scenarios/apply:', err?.message || err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

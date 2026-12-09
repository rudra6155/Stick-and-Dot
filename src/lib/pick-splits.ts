import YahooFinance from 'yahoo-finance2';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });
const DAY = 24 * 3600 * 1000;

type Pick = { id: string; ticker: string; created_at: string; split_checked_at: string | null; quantity: number; picked_at_price: number };
type Split = { date: number; factor: number };

export type SplitResult = { picks: number; tickers: number; adjusted: { ticker: string; factor: number }[]; failed: number; dryRun: boolean };

async function splitsFor(ticker: string, from: Date): Promise<Split[]> {
  const res: any = await yf.chart(ticker, { period1: from, period2: new Date(Date.now() + DAY), interval: '1d', events: 'split' });
  const raw: any[] = res?.events?.splits || [];
  return raw
    .map(s => ({ date: new Date(s.date).getTime(), factor: Number(s.numerator) / Number(s.denominator) }))
    .filter(s => Number.isFinite(s.date) && Number.isFinite(s.factor) && s.factor > 0 && s.factor !== 1);
}

/**
 * Keeps picks comparable across stock splits. For every split whose ex-date
 * falls after a pick was made (and after it was last checked), the pick's
 * quantity is multiplied and its entry price divided by the split ratio, so
 * the invested amount and the return stay correct. `split_checked_at` makes
 * this idempotent: a split is never applied twice.
 */
export async function applyPickSplits(opts: { dryRun?: boolean; deadlineMs?: number } = {}): Promise<SplitResult> {
  const dryRun = !!opts.dryRun;
  const stopAt = Date.now() + (opts.deadlineMs ?? 40_000);
  const supabase = createClient(getSupabaseUrl(), getSupabaseServiceKey(), { auth: { persistSession: false } });

  const { data, error } = await supabase
    .from('user_picks')
    .select('id, ticker, created_at, split_checked_at, quantity, picked_at_price');
  if (error) throw new Error(error.message);
  const picks = (data || []) as Pick[];

  const byTicker = new Map<string, Pick[]>();
  for (const p of picks) {
    if (!p.ticker) continue;
    const list = byTicker.get(p.ticker) || [];
    list.push(p);
    byTicker.set(p.ticker, list);
  }

  // Checked up to the start of yesterday (UTC), so a split Yahoo publishes
  // late on its ex-date is still picked up on the next run.
  const checkedThrough = new Date(Math.floor(Date.now() / DAY) * DAY - DAY);
  const result: SplitResult = { picks: picks.length, tickers: byTicker.size, adjusted: [], failed: 0, dryRun };
  const tickers = Array.from(byTicker.keys());

  let i = 0;
  const worker = async () => {
    while (i < tickers.length && Date.now() < stopAt) {
      const ticker = tickers[i++];
      const group = byTicker.get(ticker)!;
      const since = (p: Pick) => new Date(p.split_checked_at || p.created_at).getTime();
      const from = new Date(Math.min(...group.map(since)) - DAY);
      let splits: Split[];
      try {
        splits = await splitsFor(ticker, from);
      } catch {
        result.failed++;
        continue;
      }
      for (const p of group) {
        const due = splits.filter(s => s.date > since(p));
        const factor = due.reduce((f, s) => f * s.factor, 1);
        const qty = Number(p.quantity);
        const entry = Number(p.picked_at_price);
        if (factor !== 1 && qty > 0 && entry > 0) {
          // Never set the checkpoint before a split just applied, or it would apply again.
          const mark = new Date(Math.max(checkedThrough.getTime(), ...due.map(s => s.date)));
          if (dryRun) {
            result.adjusted.push({ ticker, factor });
          } else {
            const { error: e } = await supabase
              .from('user_picks')
              .update({ quantity: qty * factor, picked_at_price: entry / factor, split_checked_at: mark.toISOString() })
              .eq('id', p.id);
            if (e) {
              result.failed++;
              console.error('pick-splits update', ticker, e.message);
            } else {
              result.adjusted.push({ ticker, factor });
            }
          }
        } else if (!dryRun && (!p.split_checked_at || new Date(p.split_checked_at) < checkedThrough)) {
          const { error: e } = await supabase.from('user_picks').update({ split_checked_at: checkedThrough.toISOString() }).eq('id', p.id);
          if (e) {
            result.failed++;
            console.error('pick-splits checkpoint', ticker, e.message);
          }
        }
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return result;
}

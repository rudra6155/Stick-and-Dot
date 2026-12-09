import YahooFinance from 'yahoo-finance2';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';
import { normCurrency, getUsdRates } from '@/lib/live-quotes';

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });
const STALE_MS = 30 * 24 * 3600 * 1000;
const MAX_PLAUSIBLE_CAP_USD = 6e12;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Refreshes price, market cap (local and USD), 52-week range and moving
 * averages for the largest `limit` visible assets. Same rules as
 * price_daemon.js (which refreshes every visible row from GitHub Actions):
 * minor units converted, live FX, frozen feeds skipped. Fundamentals such as
 * P/E and dividends are not touched here.
 */
export async function refreshTopSnapshots(limit = 2000, deadlineMs = 50_000) {
  const started = Date.now();
  const admin = createClient(getSupabaseUrl(), getSupabaseServiceKey(), { auth: { persistSession: false } });

  const rows: { id: string; ticker: string }[] = [];
  for (let from = 0; from < limit; from += 1000) {
    const { data, error } = await admin
      .from('asset_snapshots')
      .select('id, ticker')
      .eq('is_hidden', false)
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .order('id', { ascending: true })
      .range(from, Math.min(from + 999, limit - 1));
    if (error) throw new Error(`read failed: ${error.message}`);
    rows.push(...(data || []).filter((r: any) => r.ticker));
    if (!data || data.length < 1000) break;
  }
  const idsByTicker = new Map<string, string[]>();
  for (const r of rows) idsByTicker.set(r.ticker, [...(idsByTicker.get(r.ticker) || []), r.id]);
  const tickers = [...idsByTicker.keys()];

  const quotes: any[] = [];
  const batches: string[][] = [];
  for (let i = 0; i < tickers.length; i += 100) batches.push(tickers.slice(i, i + 100));
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      while (next < batches.length && Date.now() - started < deadlineMs) {
        const batch = batches[next++];
        try {
          const res: any = await yf.quote(batch, {}, { validateResult: false });
          quotes.push(...(Array.isArray(res) ? res : res ? [res] : []));
        } catch {
          // Skip the batch; the next run or the full daily pass covers it.
        }
      }
    })
  );

  const rates = await getUsdRates(quotes.map((q) => normCurrency(q?.currency).currency));
  const now = new Date().toISOString();
  const groups = new Map<string, Record<string, unknown>[]>();
  let skipped = 0;
  for (const q of quotes) {
    const raw = num(q?.regularMarketPrice);
    const t = q?.regularMarketTime ? new Date(q.regularMarketTime).getTime() : NaN;
    if (!q?.symbol || !raw || raw <= 0 || (Number.isFinite(t) && Date.now() - t > STALE_MS)) { skipped++; continue; }
    const { currency, divisor } = normCurrency(q.currency);
    const rate = rates.get(currency);
    const capLocal = num(q.marketCap) && q.marketCap > 0 ? q.marketCap : null;
    const capUsd = capLocal && rate ? Math.round(capLocal * rate) : null;
    for (const id of idsByTicker.get(q.symbol) || []) {
      const p: Record<string, unknown> = { id, ticker: q.symbol, price: raw / divisor, currency, fetched_at: now, refreshed_at: now };
      if (capLocal) p.market_cap = capLocal;
      if (capUsd && capUsd < MAX_PLAUSIBLE_CAP_USD) p.market_cap_usd = capUsd;
      for (const [k, v] of [['high_52_week', q.fiftyTwoWeekHigh], ['low_52_week', q.fiftyTwoWeekLow], ['ma_50_day', q.fiftyDayAverage], ['ma_200_day', q.twoHundredDayAverage]] as const) {
        if (num(v) !== null) p[k] = (v as number) / divisor;
      }
      // Same key set per upsert batch, so PostgREST never nulls an absent column.
      const key = Object.keys(p).sort().join(',');
      groups.set(key, [...(groups.get(key) || []), p]);
    }
  }

  let updated = 0;
  for (const list of groups.values()) {
    for (let i = 0; i < list.length; i += 500) {
      const { error } = await admin.from('asset_snapshots').upsert(list.slice(i, i + 500), { onConflict: 'id' });
      if (error) console.error('refreshTopSnapshots upsert:', error.message);
      else updated += Math.min(500, list.length - i);
    }
  }
  return { tickers: tickers.length, quoted: quotes.length, updated, skipped, ms: Date.now() - started };
}

import YahooFinance from 'yahoo-finance2';
import { normCurrency } from '@/lib/live-quotes';

/**
 * Daily closing prices from Yahoo Finance, in the asset's major currency unit
 * (London pence become pounds). Results are cached in memory, so repeated
 * page views do not refetch.
 *
 * The `price_history` table stopped updating on 2026-08-11 and is no longer
 * read by the app: every history the app shows comes from here.
 */
export type DailyClose = { date: string; close: number };

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey', 'ripHistorical'] });
const cache = new Map<string, { at: number; rows: DailyClose[] }>();
const TTL_MS = 30 * 60_000;
const MAX_CACHE = 2000;

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Daily closes for one ticker between two dates (inclusive). Empty on failure.
 * `adjusted` uses dividend/split-adjusted closes (for returns); settlement of
 * price markets passes false to compare against the actual traded close.
 */
export async function getDailyCloses(
  ticker: string,
  from: Date,
  to: Date = new Date(),
  adjusted = true
): Promise<DailyClose[]> {
  const key = `${ticker}|${isoDay(from)}|${isoDay(to)}|${adjusted ? 'a' : 'r'}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.rows;
  try {
    const res: any = await yf.chart(ticker, {
      period1: from,
      period2: new Date(to.getTime() + 24 * 3600 * 1000),
      interval: '1d',
    });
    const { divisor } = normCurrency(res?.meta?.currency);
    const rows: DailyClose[] = [];
    for (const q of res?.quotes || []) {
      const c = adjusted ? q?.adjclose ?? q?.close : q?.close;
      if (!q?.date || typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
      rows.push({ date: isoDay(new Date(q.date)), close: c / divisor });
    }
    if (cache.size > MAX_CACHE) cache.clear();
    cache.set(key, { at: Date.now(), rows });
    return rows;
  } catch {
    return [];
  }
}

/** Daily closes for many tickers, at most `concurrency` requests at a time. */
export async function getDailyClosesMany(
  tickers: string[],
  from: Date,
  to: Date = new Date(),
  concurrency = 8,
  adjusted = true,
  /** Filled as answers arrive, so a caller with a time limit can use what is ready. */
  out = new Map<string, DailyClose[]>()
): Promise<Map<string, DailyClose[]>> {
  const queue = [...new Set(tickers.filter(Boolean))];
  await Promise.all(
    Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
      while (queue.length) {
        const t = queue.shift()!;
        out.set(t, await getDailyCloses(t, from, to, adjusted));
      }
    })
  );
  return out;
}

export const daysAgo = (n: number) => new Date(Date.now() - n * 24 * 3600 * 1000);

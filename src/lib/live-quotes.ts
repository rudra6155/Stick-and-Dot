import YahooFinance from 'yahoo-finance2';
import { FX_TO_USD_DIVISOR } from '@/lib/asset-utils';

/**
 * Server-side live quotes from Yahoo Finance, shared by every API route that
 * shows or reasons about a current price. Prices stay in the asset's own
 * currency (London pence converted to pounds); market cap is converted to USD.
 */
export type LiveQuote = {
  price: number;
  marketCapUsd: number | null;
  high52Week: number | null;
  low52Week: number | null;
  changePct: number | null;
};

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

const TTL_MS = 60_000;
const cache = new Map<string, { quote: LiveQuote; at: number }>();

function toLiveQuote(q: any): LiveQuote | null {
  const raw = q?.regularMarketPrice;
  if (!q?.symbol || typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  const isPence = q.currency === 'GBp';
  const scale = (v: unknown) =>
    typeof v === 'number' && Number.isFinite(v) ? (isPence ? v / 100 : v) : null;
  const price = isPence ? raw / 100 : raw;
  const curr = isPence ? 'GBP' : String(q.currency || 'USD').toUpperCase();
  const fxDiv = FX_TO_USD_DIVISOR[curr];
  // Yahoo reports market cap in the major unit of the trading currency.
  const cap = typeof q.marketCap === 'number' && q.marketCap > 0 ? q.marketCap : null;
  return {
    price,
    marketCapUsd: cap !== null && fxDiv ? Math.round(cap / fxDiv) : null,
    high52Week: scale(q.fiftyTwoWeekHigh),
    low52Week: scale(q.fiftyTwoWeekLow),
    changePct: typeof q.regularMarketChangePercent === 'number' ? q.regularMarketChangePercent : null,
  };
}

/** Live quotes keyed by ticker. Tickers Yahoo cannot quote are simply absent. */
export async function getLiveQuotes(tickers: string[]): Promise<Map<string, LiveQuote>> {
  const out = new Map<string, LiveQuote>();
  const now = Date.now();
  const missing: string[] = [];
  for (const t of new Set(tickers.filter((t) => typeof t === 'string' && t.trim() !== ''))) {
    const hit = cache.get(t);
    if (hit && now - hit.at < TTL_MS) out.set(t, hit.quote);
    else missing.push(t);
  }

  const store = (q: any) => {
    const quote = toLiveQuote(q);
    if (!quote) return;
    out.set(q.symbol, quote);
    cache.set(q.symbol, { quote, at: now });
  };

  const chunks: string[][] = [];
  for (let i = 0; i < missing.length; i += 50) chunks.push(missing.slice(i, i + 50));
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const res = await yf.quote(chunk);
        (Array.isArray(res) ? res : [res]).forEach(store);
      } catch {
        // One bad symbol can fail a whole batch; retry the batch one by one.
        const settled = await Promise.allSettled(chunk.map((t) => yf.quote(t)));
        settled.forEach((r) => {
          if (r.status === 'fulfilled') store(r.value);
        });
      }
    })
  );
  return out;
}

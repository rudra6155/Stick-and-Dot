import YahooFinance from 'yahoo-finance2';
import { FX_TO_USD_DIVISOR } from '@/lib/asset-utils';

/**
 * Server-side live quotes from Yahoo Finance, shared by every API route that
 * shows or reasons about a current price. Prices stay in the asset's own
 * currency (minor units such as London pence converted to the major unit);
 * market cap is converted to USD at live exchange rates.
 */
export type LiveQuote = {
  price: number;
  marketCapUsd: number | null;
  high52Week: number | null;
  low52Week: number | null;
  changePct: number | null;
  /** ISO currency of `price` after minor-unit conversion (pence -> GBP). */
  currency: string;
  previousClose: number | null;
  /** Yahoo market state: REGULAR while the exchange is in its main session. */
  marketState: string | null;
  /** Yahoo quote type: EQUITY, ETF, MUTUALFUND, CRYPTOCURRENCY... */
  quoteType: string | null;
  /** IANA zone of the exchange, e.g. America/New_York. */
  exchangeTimezone: string | null;
  volume: number | null;
  ma50Day: number | null;
  ma200Day: number | null;
  /** ISO time of the quote. */
  quoteTime: string | null;
};

const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });

const TTL_MS = 60_000;
const FX_TTL_MS = 60 * 60_000;
const MAX_QUOTE_AGE_MS = 7 * 24 * 3600 * 1000;
const cache = new Map<string, { quote: LiveQuote; at: number }>();
const fxCache = new Map<string, { usdPerUnit: number; at: number }>();

// Yahoo quotes some markets in minor units: pence, agorot, South African cents, US cents.
const MINOR_UNITS: Record<string, { currency: string; divisor: number }> = {
  GBp: { currency: 'GBP', divisor: 100 },
  GBX: { currency: 'GBP', divisor: 100 },
  ILA: { currency: 'ILS', divisor: 100 },
  ZAc: { currency: 'ZAR', divisor: 100 },
  ZAC: { currency: 'ZAR', divisor: 100 },
  USX: { currency: 'USD', divisor: 100 },
};

export const normCurrency = (raw: unknown) => {
  const c = String(raw || 'USD');
  return MINOR_UNITS[c] ?? { currency: c.toUpperCase(), divisor: 1 };
};

/** USD per one unit of each currency, live from Yahoo, cached for an hour. */
export async function getUsdRates(currencies: Iterable<string>): Promise<Map<string, number>> {
  return usdRates(new Set(Array.from(currencies, (c) => String(c || 'USD').toUpperCase())));
}

async function usdRates(currencies: Set<string>): Promise<Map<string, number>> {
  const rates = new Map<string, number>([['USD', 1]]);
  const now = Date.now();
  const need: string[] = [];
  for (const c of currencies) {
    if (c === 'USD') continue;
    const hit = fxCache.get(c);
    if (hit && now - hit.at < FX_TTL_MS) rates.set(c, hit.usdPerUnit);
    else need.push(c);
  }
  if (need.length) {
    try {
      const res = await yf.quote(need.map((c) => `${c}USD=X`));
      for (const q of Array.isArray(res) ? res : [res]) {
        const c = String(q?.symbol || '').slice(0, 3);
        const p = q?.regularMarketPrice;
        if (typeof p === 'number' && Number.isFinite(p) && p > 0) {
          rates.set(c, p);
          fxCache.set(c, { usdPerUnit: p, at: now });
        }
      }
    } catch {
      // Fall through to the static table below.
    }
  }
  for (const c of need) {
    if (!rates.has(c) && FX_TO_USD_DIVISOR[c]) rates.set(c, 1 / FX_TO_USD_DIVISOR[c]);
  }
  return rates;
}

function toLiveQuote(q: any, rates: Map<string, number>): LiveQuote | null {
  const raw = q?.regularMarketPrice;
  if (!q?.symbol || typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  // Some feeds are frozen (Yahoo's Moscow quotes stopped in July 2022). A quote
  // older than a week is not live, whatever the API returns.
  const at = q.regularMarketTime ? new Date(q.regularMarketTime).getTime() : NaN;
  if (Number.isFinite(at) && Date.now() - at > MAX_QUOTE_AGE_MS) return null;
  const { currency, divisor } = normCurrency(q.currency);
  const scale = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v / divisor : null);
  const rate = rates.get(currency);
  // Yahoo reports market cap in the major unit of the trading currency.
  const cap = typeof q.marketCap === 'number' && q.marketCap > 0 ? q.marketCap : null;
  return {
    price: raw / divisor,
    marketCapUsd: cap !== null && rate ? Math.round(cap * rate) : null,
    high52Week: scale(q.fiftyTwoWeekHigh),
    low52Week: scale(q.fiftyTwoWeekLow),
    changePct: typeof q.regularMarketChangePercent === 'number' ? q.regularMarketChangePercent : null,
    currency,
    previousClose: scale(q.regularMarketPreviousClose),
    marketState: typeof q.marketState === 'string' ? q.marketState : null,
    quoteType: typeof q.quoteType === 'string' ? q.quoteType : null,
    exchangeTimezone: typeof q.exchangeTimezoneName === 'string' ? q.exchangeTimezoneName : null,
    volume: typeof q.regularMarketVolume === 'number' ? q.regularMarketVolume : null,
    ma50Day: scale(q.fiftyDayAverage),
    ma200Day: scale(q.twoHundredDayAverage),
    quoteTime: Number.isFinite(at) ? new Date(at).toISOString() : null,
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

  const raws: any[] = [];
  const chunks: string[][] = [];
  for (let i = 0; i < missing.length; i += 50) chunks.push(missing.slice(i, i + 50));
  await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const res = await yf.quote(chunk);
        raws.push(...(Array.isArray(res) ? res : [res]));
      } catch {
        // One bad symbol can fail a whole batch; retry the batch one by one.
        const settled = await Promise.allSettled(chunk.map((t) => yf.quote(t)));
        settled.forEach((r) => {
          if (r.status === 'fulfilled') raws.push(r.value);
        });
      }
    })
  );

  const rates = await usdRates(new Set(raws.map((q) => normCurrency(q?.currency).currency)));
  for (const q of raws) {
    const quote = toLiveQuote(q, rates);
    if (!quote) continue;
    out.set(q.symbol, quote);
    cache.set(q.symbol, { quote, at: now });
  }
  return out;
}

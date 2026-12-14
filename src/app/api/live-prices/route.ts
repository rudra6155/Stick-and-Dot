export const dynamic = 'force-dynamic';
import { NextRequest, NextResponse } from 'next/server';
import { getLiveQuotes, getUsdRates } from '@/lib/live-quotes';

const MAX_TICKERS = 200;

/**
 * Live quotes for up to 200 tickers, from the shared quote layer
 * (lib/live-quotes.ts): minor units (pence, agorot, cents) converted, market
 * cap in USD at live exchange rates, frozen feeds dropped.
 *
 * `fx` gives USD per one unit of each currency involved (plus any listed in
 * `currencies`), so pages can total mixed-currency holdings at the same live
 * rates the server uses.
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || !Array.isArray(body.tickers)) {
    return NextResponse.json({ error: 'Tickers array is required' }, { status: 400 });
  }
  const tickers = Array.from(new Set(body.tickers as unknown[]))
    .filter((t): t is string => typeof t === 'string' && t.trim() !== '' && t.length <= 32)
    .slice(0, MAX_TICKERS);
  const extraCurrencies = (Array.isArray(body.currencies) ? body.currencies : [])
    .filter((c: unknown): c is string => typeof c === 'string' && /^[A-Za-z]{3}$/.test(c))
    .slice(0, 50);
  if (tickers.length === 0 && extraCurrencies.length === 0) {
    return NextResponse.json({ error: 'No valid tickers provided' }, { status: 400 });
  }

  try {
    const quotes = await getLiveQuotes(tickers);
    const data: Record<string, unknown> = {};
    for (const [symbol, q] of quotes) {
      const pct = q.changePct;
      data[symbol] = {
        price: q.price,
        currency: q.currency,
        marketCap: q.marketCapUsd,
        volume: q.volume,
        high52Week: q.high52Week,
        low52Week: q.low52Week,
        ma50Day: q.ma50Day,
        ma200Day: q.ma200Day,
        changePct: pct,
        change: pct !== null ? `${Math.abs(pct).toFixed(2)}%` : null,
        isUp: pct !== null ? pct >= 0 : true,
        quoteTime: q.quoteTime,
        marketState: q.marketState,
        quoteType: q.quoteType,
        exchangeTimezone: q.exchangeTimezone,
      };
    }
    const rates = await getUsdRates([...Array.from(quotes.values(), (q) => q.currency), ...extraCurrencies]);
    return NextResponse.json(
      { data, fx: Object.fromEntries(rates) },
      { headers: { 'Cache-Control': 'private, max-age=10' } }
    );
  } catch (error: any) {
    console.error('Error fetching live prices:', error?.message || error);
    return NextResponse.json({ error: 'Failed to fetch live prices' }, { status: 500 });
  }
}

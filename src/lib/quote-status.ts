/** What a quote's time and market state let us call it. Safe for client and server. */
export type QuoteTiming = {
  marketState?: string | null;
  quoteTime?: string | null;
  quoteType?: string | null;
  /** IANA zone of the exchange, so a close is dated by its own trading day. */
  exchangeTimezone?: string | null;
};

export type QuoteStatus = { kind: 'live' | 'delayed' | 'close'; label: string; title: string };

const LIVE_MAX_AGE_MS = 5 * 60_000;
// Past this, the feed did not trade today even if its market says it is open.
const DELAYED_MAX_AGE_MS = 12 * 3600_000;

function format(at: Date, options: Intl.DateTimeFormatOptions, timeZone?: string | null): string {
  try {
    return at.toLocaleString('en-US', { ...options, ...(timeZone ? { timeZone } : {}) });
  } catch {
    return at.toLocaleString('en-US', options);
  }
}

/**
 * "Live" only while the exchange is in its main session and the quote is minutes old.
 * An open market with an older quote is "Delayed"; everything else is the last close.
 */
export function getQuoteStatus(q: QuoteTiming | null | undefined, now = Date.now()): QuoteStatus | null {
  if (!q) return null;
  if (q.quoteType === 'MUTUALFUND') {
    return { kind: 'close', label: 'Daily NAV', title: 'Mutual funds are priced once a day, after the market closes.' };
  }
  const at = q.quoteTime ? new Date(q.quoteTime) : null;
  if (!at || !Number.isFinite(at.getTime())) {
    return { kind: 'delayed', label: 'Delayed', title: 'Latest available price; the exchange gave no time for it.' };
  }
  const age = now - at.getTime();
  const time = format(at, { hour: '2-digit', minute: '2-digit' });
  if (q.marketState === 'REGULAR' && age <= LIVE_MAX_AGE_MS) {
    return { kind: 'live', label: `Live · ${time}`, title: 'Market open. Time shown in your time zone.' };
  }
  if (q.marketState === 'REGULAR' && age <= DELAYED_MAX_AGE_MS) {
    return { kind: 'delayed', label: `Delayed · ${time}`, title: 'Market open, but this price is more than five minutes old. Time shown in your time zone.' };
  }
  const day = format(at, { month: 'short', day: 'numeric' }, q.exchangeTimezone);
  return { kind: 'close', label: `Last close · ${day}`, title: `Market closed. Price from ${format(at, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }, q.exchangeTimezone)}.` };
}

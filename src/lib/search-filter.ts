import { CANONICAL_SEARCH_ALIASES, sanitizeSearchTerm } from '@/lib/asset-utils';

/**
 * Text search for the database that ignores case, accents and punctuation, so
 * "loreal" finds L'Oréal, "mcdonalds" finds McDonald's and "coca cola" finds Coca-Cola.
 */

const ACCENTS: Record<string, string> = {
  a: 'aàáâãäåā', c: 'cçćč', e: 'eèéêëēę', i: 'iìíîïī', l: 'lł', n: 'nñńň',
  o: 'oòóôõöøō', s: 'sśšş', u: 'uùúûüū', y: 'yýÿ', z: 'zźžż',
};
const letter = (ch: string) => (ACCENTS[ch] ? `[${ACCENTS[ch]}]` : ch);
const GAP = '[^[:alnum:]]*';

/** Case-insensitive POSIX pattern for a search term; '' when nothing searchable is left. */
export function searchPattern(raw: unknown): string {
  const clean = sanitizeSearchTerm(raw);
  const words = clean
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(0, 8);
  if (words.length === 0) return '';
  const letters = words.join('').length;
  // The pattern travels in the request URL three times, which has a size limit (about 8 KB),
  // so accents are only matched in the first 20 letters.
  let seen = 0;
  const body = words
    // Inside a longer word, punctuation may be missing from what was typed. Short words
    // are kept whole: "gold" must not match "Gogo Ltd".
    .map((w) => Array.from(w).map((ch) => (seen++ < 20 ? letter(ch) : ch)).join(w.length >= 5 && letters <= 20 ? GAP : ''))
    .join(GAP);
  // "AT&T" would otherwise match the middle of "Great Tech".
  return clean.includes('&') ? `(^|[^[:alnum:]])${body}` : body;
}

/** PostgREST or() filter over the given columns. `alsoTickers` are matched exactly. */
export function searchOrFilter(
  pattern: string,
  alsoTickers: string[] = [],
  columns: string[] = ['ticker', 'short_name', 'long_name']
): string {
  return [
    ...alsoTickers.map((t) => `ticker.eq."${t}"`),
    ...columns.map((c) => `${c}.imatch."${pattern}"`),
  ].join(',');
}

/**
 * Tickers that should lead the results: the well-known asset behind a common name
 * ("google" -> GOOGL) and the exact ticker typed ("V", "BRK.B").
 */
export function leadingTickers(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  const q = raw.replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim().toUpperCase();
  if (!q) return [];
  const exact = /^[A-Z0-9^][A-Z0-9.\-=^]{0,19}$/.test(q) ? [q, q.replace(/^([A-Z]+)\.([A-Z])$/, '$1-$2')] : [];
  const alias = CANONICAL_SEARCH_ALIASES[q];
  return Array.from(new Set([...(alias ? [alias] : []), ...exact]));
}

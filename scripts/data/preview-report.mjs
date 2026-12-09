// Turns the dry-run output (scripts/data/out/proposals.jsonl) into a readable
// review document: scripts/data/out/PREVIEW.md. Read-only.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'out');
const P = fs.readFileSync(path.join(OUT, 'proposals.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const S = JSON.parse(fs.readFileSync(path.join(OUT, 'summary.json'), 'utf8'));

const TOP = { 'US Stock': 'Stocks', Equity: 'Stocks', Stock: 'Stocks', International: 'Stocks', 'Indian Stock': 'Stocks', Certificate: 'Certificate (not a class)' };
const top = (c) => TOP[c] || c;
const fmtB = (v) => (v ? `$${(v / 1e9).toLocaleString('en-US', { maximumFractionDigits: 1 })}B` : '—');
const fmtN = (n) => n.toLocaleString('en-US');
const name = (p) => (p.long_name || '').replace(/\|/g, '/').slice(0, 40);

const before = {}, after = {};
for (const p of P) {
  before[top(p.from_class)] = (before[top(p.from_class)] || 0) + 1;
  if (!p.is_hidden) after[top(p.to_class)] = (after[top(p.to_class)] || 0) + 1;
}

const REASONS = {
  no_live_quote: 'Yahoo has no current price (delisted, acquired or renamed)',
  stale_quote: 'Price feed frozen for over 30 days (e.g. Moscow since July 2022)',
  foreign_cross_listing: 'Copy of a company listed elsewhere (e.g. Apple in Frankfurt)',
  otc_copy_of_primary_listing: 'US over-the-counter copy of a primary listing',
  secondary_listing_bse: 'BSE copy of a company also listed on NSE',
  duplicate_row: 'Exact duplicate row for the same ticker',
  indicative_value_feed: 'Fund iNAV/indicative-value feed, not a tradable asset',
  crypto_under_1m_cap: 'Crypto token worth under $1M in total',
  crypto_derivative_wrapper: 'Crypto token that wraps a stock (e.g. LRCX-USD)',
  warrant_right_or_unit: 'Warrant, right or unit, not a share',
  unnamed_listing: 'Listing with no name at all',
  implausible_market_cap: 'Market cap above $6T: bad data from the feed',
  unsupported_type_MONEYMARKET: 'Money-market fund (always $1)',
  unsupported_type_ALTSYMBOL: 'Alternate symbol alias',
};

let md = `# asset_snapshots refresh: dry-run preview\n\n`;
md += `Generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC from a read-only run. **Nothing has been written to the database.**\n\n`;
md += `## Totals\n\n| | Rows |\n|---|---:|\n| Rows in the table | ${fmtN(S.total)} |\n| Rows with a live Yahoo quote | ${fmtN(S.quoted)} |\n| Rows visible after the refresh | **${fmtN(S.visibleTotal)}** |\n| Rows hidden (kept, not deleted) | ${fmtN(S.total - S.visibleTotal)} |\n| Missing market caps filled | ${fmtN(S.capFilled)} |\n\n`;

md += `## Visible rows per class, before and after\n\n| Class | Now | After |\n|---|---:|---:|\n`;
for (const c of ['Stocks', 'Crypto', 'ETF', 'REIT', 'Commodity', 'Bond', 'Forex', 'Index', 'Certificate (not a class)']) {
  md += `| ${c} | ${fmtN(before[c] || 0)} | ${fmtN(after[c] || 0)} |\n`;
}
const sub = (k) => P.filter((p) => !p.is_hidden && p.to_class === k).length;
md += `\nStocks after the refresh: US ${fmtN(sub('US Stock'))}, International ${fmtN(sub('International'))}, Indian ${fmtN(sub('Indian Stock'))}.\n\n`;

md += `## Why rows are hidden\n\nHidden rows stay in the table with \`is_hidden = true\` and a reason, so this can be reversed.\n\n| Reason | Rows | Examples |\n|---|---:|---|\n`;
for (const [r, n] of Object.entries(S.hidden).sort((a, b) => b[1] - a[1])) {
  const ex = P.filter((p) => p.hidden_reason === r).slice(0, 4).map((p) => `${p.ticker}${p.canonical_ticker ? ` (→ ${p.canonical_ticker})` : ''}`).join(', ');
  md += `| ${REASONS[r] || r} | ${fmtN(n)} | ${ex} |\n`;
}

md += `\n## Biggest class changes (visible rows)\n\n| From | To | Rows | Examples |\n|---|---|---:|---|\n`;
const moves = {};
for (const p of P) if (!p.is_hidden && p.from_class !== p.to_class) {
  const k = `${p.from_class}|${p.to_class}`;
  (moves[k] ||= []).push(p);
}
for (const [k, list] of Object.entries(moves).sort((a, b) => b[1].length - a[1].length).slice(0, 15)) {
  const [a, b] = k.split('|');
  md += `| ${a} | ${b} | ${fmtN(list.length)} | ${list.sort((x, y) => (y.market_cap_usd || 0) - (x.market_cap_usd || 0)).slice(0, 3).map((p) => `${p.ticker} ${name(p)}`).join('; ')} |\n`;
}

md += `\n## Largest market-cap corrections\n\nStored value (in the listing's own currency, shown as if dollars) against the USD value after the refresh.\n\n| Ticker | Company | Shown today | After |\n|---|---|---:|---:|\n`;
const corrections = P.filter((p) => !p.is_hidden && p.market_cap_usd && p.review_old_market_cap)
  .map((p) => ({ p, shown: p.review_old_market_cap }))
  .filter(({ p, shown }) => shown / p.market_cap_usd > 3)
  .sort((a, b) => b.shown - a.shown).slice(0, 15);
for (const { p, shown } of corrections) md += `| ${p.ticker} | ${name(p)} | ${fmtB(shown)} | ${fmtB(p.market_cap_usd)} |\n`;

for (const [label, cls] of [['US stocks', 'US Stock'], ['International stocks', 'International'], ['Indian stocks', 'Indian Stock'], ['Crypto', 'Crypto'], ['REITs', 'REIT'], ['ETFs (by price, no cap)', 'ETF']]) {
  const list = P.filter((p) => !p.is_hidden && p.to_class === cls).sort((a, b) => (b.market_cap_usd || 0) - (a.market_cap_usd || 0)).slice(0, 10);
  md += `\n### Top 10 ${label} after the refresh\n\n| # | Ticker | Company | Market cap (USD) |\n|---:|---|---|---:|\n`;
  list.forEach((p, i) => { md += `| ${i + 1} | ${p.ticker} | ${name(p)} | ${fmtB(p.market_cap_usd)} |\n`; });
}

md += `\n## Exchange rates used (USD per unit, live from Yahoo)\n\n`;
md += Object.entries(S.fx).filter(([c]) => ['INR', 'EUR', 'GBP', 'JPY', 'KRW', 'CNY', 'HKD', 'CAD', 'AUD', 'CHF', 'SAR', 'RUB'].includes(c)).map(([c, v]) => `${c} ${Number(v).toPrecision(4)}`).join(' · ');
md += `\n\nNo rate found for: ${Object.keys(S.missingFx).join(', ') || 'none'} (those rows keep a blank USD market cap).\n`;

fs.writeFileSync(path.join(OUT, 'PREVIEW.md'), md);
console.log('wrote scripts/data/out/PREVIEW.md');

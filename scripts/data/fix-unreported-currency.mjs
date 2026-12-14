// Listings for which Yahoo reports no currency were stored as US dollars, so a Santiago line
// of Eli Lilly read "$1,427,900". Finds them and, per row:
//   - inherits the currency of the same listing's ordinary line (BCI0.SN -> BCI.SN) when that
//     line trades at a similar price, and files it as another listing of it;
//   - otherwise hides it: a price without a known currency cannot be shown honestly.
// Indices are skipped: they are points and the site shows them without a currency.
// Dry run by default; --apply writes, after saving a backup to scripts/data/out/.
import 'dotenv/config';
import fs from 'node:fs';
import YahooFinance from 'yahoo-finance2';
import { createClient } from '@supabase/supabase-js';

const APPLY = process.argv.includes('--apply');
const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const COLS = 'id,asset_class,ticker,short_name,price,currency,listing_type,canonical_ticker,is_hidden,hidden_reason';

const rows = [];
for (let from = 0; ; from += 1000) {
  const { data, error } = await db.from('asset_snapshots').select(COLS).eq('is_hidden', false).eq('currency', 'USD').neq('asset_class', 'Index').like('ticker', '%.%').order('id').range(from, from + 999);
  if (error) throw error;
  rows.push(...data);
  if (data.length < 1000) break;
}
async function quotes(tickers) {
  const out = new Map();
  for (let i = 0; i < tickers.length; i += 150) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await yf.quote(tickers.slice(i, i + 150), { fields: ['symbol', 'regularMarketPrice', 'currency'] }, { validateResult: false });
        for (const q of r) out.set(q.symbol, q);
        break;
      } catch (e) {
        if (attempt === 3) throw e;
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
  }
  return out;
}
const q = await quotes(rows.map((r) => r.ticker));
const missing = rows.filter((r) => q.has(r.ticker) && !q.get(r.ticker).currency);
console.log(`USD-labelled rows on other exchanges: ${rows.length}; answered by Yahoo: ${q.size}; no currency reported: ${missing.length}`);

const siblingOf = (t) => (/[01]\.SN$/.test(t) ? t.replace(/[01]\.SN$/, '.SN') : null);
const sibs = [...new Set(missing.map((r) => siblingOf(r.ticker)).filter(Boolean))];
const sq = await quotes(sibs);
const sdb = new Map();
for (let i = 0; i < sibs.length; i += 100) {
  const { data, error } = await db.from('asset_snapshots').select(COLS).in('ticker', sibs.slice(i, i + 100));
  if (error) throw error;
  data.forEach((r) => sdb.set(r.ticker, r));
}
const plan = missing.map((r) => {
  const s = siblingOf(r.ticker);
  const sib = s && sq.get(s);
  const row = s && sdb.get(s);
  const ratio = sib?.regularMarketPrice ? r.price / sib.regularMarketPrice : null;
  if (sib?.currency && row && !row.is_hidden && ratio > 0.7 && ratio < 1.4) {
    return { r, set: { currency: sib.currency.toUpperCase(), listing_type: 'secondary', canonical_ticker: row.canonical_ticker || s } };
  }
  return { r, set: { is_hidden: true, hidden_reason: 'currency_not_reported' } };
});
const bySuffix = {};
for (const p of plan) { const k = `${p.r.ticker.split('.').pop()} ${p.set.is_hidden ? 'hide' : `-> ${p.set.currency}`}`; bySuffix[k] = (bySuffix[k] || 0) + 1; }
console.log(bySuffix);
for (const kind of [true, undefined]) for (const p of plan.filter((x) => x.set.is_hidden === kind).slice(0, 12)) console.log(p.r.ticker, '|', p.r.short_name, '|', p.r.price, '|', JSON.stringify(p.set));
if (!APPLY) { console.log('Dry run. Nothing written.'); process.exit(0); }

fs.mkdirSync('scripts/data/out', { recursive: true });
const file = `scripts/data/out/backup-${new Date().toISOString().replace(/[:.]/g, '-')}-currency.json`;
fs.writeFileSync(file, JSON.stringify(plan.map((p) => p.r)));
let n = 0;
for (const p of plan) {
  const { error } = await db.from('asset_snapshots').update(p.set).eq('id', p.r.id);
  if (error) throw error;
  n++;
}
console.log(`Updated ${n}. Backup: ${file}`);

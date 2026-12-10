// Fills missing sector, industry and country for visible stock rows from
// Yahoo's company profile. Only empty fields are written; existing values are
// never overwritten. Dry run by default: writes a preview to scripts/data/out/.
//
// Usage: node scripts/data/backfill-sectors.mjs [--limit N] [--apply]
// Needs NEXT_PUBLIC_SUPABASE_URL and SB_SECRET (or SUPABASE_SERVICE_ROLE_KEY) in .env.
import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import YahooFinance from 'yahoo-finance2';
import { createClient } from '@supabase/supabase-js';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const LIMIT = args.includes('--limit') ? Number(args[args.indexOf('--limit') + 1]) : Infinity;
const CONCURRENCY = 4;
const STOCK_CLASSES = ['US Stock', 'Stock', 'Equity', 'Indian Stock', 'International'];

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SB_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL or a service key in .env');
  process.exit(1);
}
const supabase = createClient(url, key, { auth: { persistSession: false } });
const yf = new YahooFinance({ suppressNotices: ['yahooSurvey'] });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const clean = v => (typeof v === 'string' && v.trim() && v.trim().length <= 80 ? v.trim() : null);

async function loadRows() {
  const rows = [];
  for (let from = 0; rows.length < LIMIT; from += 1000) {
    const { data, error } = await supabase
      .from('asset_snapshots')
      .select('id, ticker, sector, industry, country')
      .eq('is_hidden', false)
      .in('asset_class', STOCK_CLASSES)
      .or('sector.is.null,sector.eq.')
      .order('market_cap_usd', { ascending: false, nullsFirst: false })
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows.slice(0, LIMIT);
}

async function profile(ticker) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await yf.quoteSummary(ticker, { modules: ['assetProfile'] });
      return r?.assetProfile || null;
    } catch (e) {
      const msg = String(e?.message || e);
      if (/429|Too Many/i.test(msg)) { await sleep(5000 * (attempt + 1)); continue; }
      return null; // no profile for this listing
    }
  }
  return null;
}

const rows = await loadRows();
console.log(`${rows.length} visible stock rows without a sector${APPLY ? '' : ' (dry run)'}`);
const changes = [];
let done = 0, failed = 0;
let i = 0;
const t0 = Date.now();

async function worker() {
  while (i < rows.length) {
    const row = rows[i++];
    const p = await profile(row.ticker);
    done++;
    const patch = {};
    if (p) {
      if (!row.sector && clean(p.sector)) patch.sector = clean(p.sector);
      if (!row.industry && clean(p.industry)) patch.industry = clean(p.industry);
      if (!row.country && clean(p.country)) patch.country = clean(p.country);
    }
    if (Object.keys(patch).length) {
      changes.push({ id: row.id, ticker: row.ticker, ...patch });
      if (APPLY) {
        const { error } = await supabase.from('asset_snapshots').update(patch).eq('id', row.id);
        if (error) { failed++; console.error(row.ticker, error.message); }
      }
    }
    if (done % 500 === 0) console.log(`${done}/${rows.length} checked, ${changes.length} filled, ${Math.round((Date.now() - t0) / 1000)}s`);
  }
}
await Promise.all(Array.from({ length: CONCURRENCY }, worker));

const outDir = path.join('scripts', 'data', 'out');
fs.mkdirSync(outDir, { recursive: true });
const out = path.join(outDir, `backfill-sectors-${APPLY ? 'applied' : 'preview'}.json`);
fs.writeFileSync(out, JSON.stringify(changes, null, 1));
console.log(`checked ${done}, ${changes.length} rows ${APPLY ? 'updated' : 'would be updated'}, ${failed} write errors. Details: ${out}`);

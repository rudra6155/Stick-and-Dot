// Applies a reviewed dry-run (scripts/data/out/proposals.jsonl) to production.
// WRITES TO THE DATABASE. Run only after the preview has been approved and the
// 20261209_02 migration has been applied.
//
// Usage: node scripts/data/refresh-snapshots-apply.mjs --confirm
//
// Safety:
//  - refuses to run without --confirm
//  - refuses if the proposals look like a Yahoo outage (too many rows unquoted)
//  - writes a full backup of every column it changes before the first write
//  - every batch carries the complete column set, so no value is blanked by an
//    omitted key; a value the dry run did not produce keeps its current value
//  - undo with: node scripts/data/refresh-snapshots-restore.mjs <backup file>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!KEY) throw new Error('Service key missing from .env');
if (!process.argv.includes('--confirm')) {
  console.error('Refusing to write without --confirm.');
  process.exit(1);
}

const OUT_DIR = path.join(ROOT, 'scripts', 'data', 'out');
const db = createClient('https://riszdsmtfijmwsylbmcf.supabase.co', KEY, { auth: { persistSession: false } });

// Columns this script may change. Everything else is never touched.
const COLUMNS = [
  'asset_class', 'price', 'market_cap', 'high_52_week', 'low_52_week', 'ma_50_day', 'ma_200_day',
  'pe_ratio', 'forward_pe', 'price_to_book', 'dividend_yield', 'dividend_rate', 'trailing_eps', 'forward_eps',
  'currency', 'market_cap_usd', 'quote_type', 'exchange', 'is_hidden', 'hidden_reason', 'canonical_ticker',
  'refreshed_at', 'fetched_at',
];

const proposals = fs.readFileSync(path.join(OUT_DIR, 'proposals.jsonl'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const unquoted = proposals.filter((p) => p.hidden_reason === 'no_live_quote').length;
if (unquoted / proposals.length > 0.25) {
  console.error(`Aborting: ${unquoted} of ${proposals.length} rows had no live quote; rerun the dry run.`);
  process.exit(1);
}

async function readCurrent(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await db.from('asset_snapshots').select(['id', 'ticker', 'coin_id', ...COLUMNS].join(',')).in('id', ids.slice(i, i + 500));
    if (error) throw new Error(`backup read failed: ${error.message}`);
    for (const r of data) out.set(r.id, r);
  }
  return out;
}

async function main() {
  const now = new Date().toISOString();
  const ids = proposals.map((p) => p.id);
  console.log(`reading current values of ${ids.length} rows for backup…`);
  const current = await readCurrent(ids);
  const backupFile = path.join(OUT_DIR, `backup-${now.replace(/[:.]/g, '-')}.jsonl`);
  fs.writeFileSync(backupFile, [...current.values()].map((r) => JSON.stringify(r)).join('\n'));
  console.log(`backup written: ${backupFile}`);

  const rows = proposals.map((p) => {
    const cur = current.get(p.id);
    if (!cur) return null;
    const next = { id: p.id, ticker: cur.ticker };
    for (const c of COLUMNS) next[c] = cur[c];
    // Values the dry run produced replace the current ones; absent ones are kept.
    const set = (c, v) => { if (v !== undefined && v !== null) next[c] = v; };
    set('asset_class', p.to_class);
    for (const c of ['price', 'market_cap', 'high_52_week', 'low_52_week', 'ma_50_day', 'ma_200_day', 'pe_ratio',
      'forward_pe', 'price_to_book', 'dividend_yield', 'dividend_rate', 'trailing_eps', 'forward_eps',
      'currency', 'market_cap_usd', 'quote_type', 'exchange']) set(c, p[c]);
    next.is_hidden = Boolean(p.is_hidden);
    next.hidden_reason = p.hidden_reason || null;
    next.canonical_ticker = p.canonical_ticker || null;
    // A frozen feed's price is not fresh: keep its old timestamps.
    if (p.price && p.hidden_reason !== 'stale_quote') { next.refreshed_at = now; next.fetched_at = now; }
    return next;
  }).filter(Boolean);

  // UNIQUE (ticker, asset_class, coin_id): a hidden duplicate keeps its current class
  // so it never lands in the same class as the row it duplicates.
  for (const r of rows) {
    const p = proposals.find((x) => x.id === r.id && x.hidden_reason === 'duplicate_row');
    if (p) r.asset_class = current.get(r.id).asset_class;
  }
  const seen = new Map();
  const collisions = [];
  for (const r of rows) {
    const k = `${r.ticker}|${r.asset_class}|${current.get(r.id).coin_id ?? ''}`;
    if (seen.has(k)) collisions.push(`${r.ticker} (${r.asset_class}): ids ${seen.get(k)}, ${r.id}`);
    else seen.set(k, r.id);
  }
  if (collisions.length) {
    console.error(`Aborting before any write: ${collisions.length} rows would share ticker and class:\n${collisions.slice(0, 20).join('\n')}`);
    process.exit(1);
  }

  let done = 0;
  for (let i = 0; i < rows.length; i += 500) {
    const batch = rows.slice(i, i + 500);
    // Upserting the same rows again is harmless, so network blips are retried.
    let error;
    for (let attempt = 1; attempt <= 5; attempt++) {
      ({ error } = await db.from('asset_snapshots').upsert(batch, { onConflict: 'id' }));
      if (!error || !/fetch failed|timeout|ECONNRESET|socket/i.test(error.message)) break;
      console.log(`batch ${i / 500}: ${error.message}, retry ${attempt}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
    if (error) throw new Error(`write failed at batch ${i / 500}: ${error.message}. Restore with the backup file.`);
    done += batch.length;
    if (done % 10000 < 500) console.log(`updated ${done}/${rows.length}`);
  }
  console.log(`done: ${done} rows updated. Backup: ${backupFile}`);
}

main().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });

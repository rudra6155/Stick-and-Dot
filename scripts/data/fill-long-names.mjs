// Stores the full Yahoo name for visible assets whose short_name is missing or was cut at
// 31 characters. A missing short_name is filled too, so the asset can be found by name.
// Existing short names are never changed. Read-only unless --apply; --apply saves the ids of
// rows whose short_name it fills, so the change can be undone.
import 'dotenv/config';
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { quoteAll, setLogger } from './lib/universe-rules.mjs';

const APPLY = process.argv.includes('--apply');
const OUT = 'scripts/data/out/';
const PLAN = OUT + 'long-names-plan.json';
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SB_SECRET, { auth: { persistSession: false } });
setLogger(console.log);

async function buildPlan() {
  const rows = [];
  for (let last = 0; ; ) {
    const { data, error } = await db.from('asset_snapshots').select('id, ticker, short_name')
      .eq('is_hidden', false).gt('id', last).order('id').limit(1000);
    if (error) throw error;
    rows.push(...data.filter((r) => !r.short_name || r.short_name.length >= 30));
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  console.log(`rows needing a full name: ${rows.length}`);
  const quotes = await quoteAll(rows.map((r) => r.ticker));
  const clean = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : '');
  const plan = [];
  for (const r of rows) {
    const q = quotes.get(r.ticker);
    const full = clean(q?.longName) || (r.short_name ? '' : clean(q?.shortName));
    // Some feeds put the ticker or a one-letter stub in the name field.
    if (full.length < 3 || full.toUpperCase() === r.ticker) continue;
    plan.push({ id: r.id, ticker: r.ticker, old: r.short_name, long_name: full });
  }
  return { total: rows.length, plan };
}

const { total, plan } = APPLY ? JSON.parse(fs.readFileSync(PLAN, 'utf8')) : await buildPlan();
const fills = plan.filter((p) => !p.old);
console.log(`full name found: ${plan.length} of ${total}; missing short names filled: ${fills.length}`);
if (!APPLY) {
  fs.writeFileSync(PLAN, JSON.stringify({ total, plan }));
  const dup = (f) => { const m = new Map(); for (const p of plan) if (p.old) m.set(f(p), (m.get(f(p)) || 0) + 1); return [...m.values()].filter((n) => n > 1).reduce((a, b) => a + b, 0); };
  console.log(`rows sharing a name with another row: before ${dup((p) => p.old)}, after ${dup((p) => p.long_name)}`);
  const watch = new Set(['VSMPX', 'VTSAX', 'VSTSX', 'VTSMX', 'VITSX', '2222.SR', 'WELL', 'PLD', 'SPCX']);
  for (const p of plan) if (watch.has(p.ticker)) console.log(`  ${p.ticker}: ${p.old} -> ${p.long_name}`);
  console.log('random', plan.slice().sort(() => Math.random() - 0.5).slice(0, 12).map((p) => `${p.ticker}: ${p.old} -> ${p.long_name}`).join('\n  '));
} else {
  const bf = `${OUT}backup-${new Date().toISOString().replace(/[:.]/g, '-')}-long-names.json`;
  fs.writeFileSync(bf, JSON.stringify({ short_name_was_null: fills.map((p) => p.id) }));
  const groups = [
    plan.filter((p) => p.old).map((p) => ({ id: p.id, ticker: p.ticker, long_name: p.long_name })),
    fills.map((p) => ({ id: p.id, ticker: p.ticker, long_name: p.long_name, short_name: p.long_name })),
  ];
  let n = 0;
  for (const list of groups) {
    for (let i = 0; i < list.length; i += 500) {
      const { error } = await db.from('asset_snapshots').upsert(list.slice(i, i + 500), { onConflict: 'id' });
      if (error) throw error;
      n += Math.min(500, list.length - i);
    }
  }
  console.log(`applied: ${n} rows; undo list ${bf}`);
}

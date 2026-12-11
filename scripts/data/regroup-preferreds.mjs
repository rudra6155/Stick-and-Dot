// Makes US preferred shares (Yahoo tickers like WFC-PC) other listings of their common stock,
// so they stop ranking as separate companies with the whole company's value.
// Read-only unless --apply; --apply backs up the rows first.
import 'dotenv/config';
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';

const APPLY = process.argv.includes('--apply');
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SB_SECRET, { auth: { persistSession: false } });
const PREF = /^([A-Z.]+)-P[A-Z]?$/;

const rows = [];
for (let last = 0; ; ) {
  const { data, error } = await db.from('asset_snapshots')
    .select('id, ticker, listing_type, canonical_ticker, quote_type, market_cap, market_cap_usd, is_hidden, hidden_reason')
    .eq('is_hidden', false).like('ticker', '%-P%').gt('id', last).order('id').limit(1000);
  if (error) throw error;
  rows.push(...data);
  if (data.length < 1000) break;
  last = data[data.length - 1].id;
}
const prefs = rows.filter((r) => PREF.test(r.ticker) && r.listing_type === 'primary');
const roots = [...new Set(prefs.map((r) => r.ticker.match(PREF)[1]))];
const commons = new Map();
for (let i = 0; i < roots.length; i += 300) {
  const { data, error } = await db.from('asset_snapshots')
    .select('ticker, listing_type, canonical_ticker, quote_type').eq('is_hidden', false).in('ticker', roots.slice(i, i + 300));
  if (error) throw error;
  for (const c of data) commons.set(c.ticker, c);
}
const plan = [];
for (const r of prefs) {
  const c = commons.get(r.ticker.match(PREF)[1]);
  if (!c || c.quote_type !== 'EQUITY') continue;
  const home = c.listing_type === 'secondary' && c.canonical_ticker ? c.canonical_ticker : c.ticker;
  plan.push({ id: r.id, ticker: r.ticker, home, capB: Math.round((r.market_cap_usd || 0) / 1e9) });
}
console.log(`preferred main listings ${prefs.length}; with a common stock ${plan.length}; left alone ${prefs.length - plan.length}`);
console.log('sample', plan.slice().sort((a, b) => b.capB - a.capB).slice(0, 8).map((p) => `${p.ticker}(${p.capB}B)->${p.home}`).join(' | '));

if (APPLY) {
  const ids = new Set(plan.map((p) => p.id));
  const bf = `scripts/data/out/backup-${new Date().toISOString().replace(/[:.]/g, '-')}-preferreds.jsonl`;
  fs.writeFileSync(bf, rows.filter((r) => ids.has(r.id)).map((r) => JSON.stringify(r)).join('\n'));
  const byHome = new Map();
  for (const p of plan) byHome.set(p.home, [...(byHome.get(p.home) || []), p.id]);
  let n = 0;
  for (const [home, list] of byHome) {
    const { error } = await db.from('asset_snapshots').update({ listing_type: 'secondary', canonical_ticker: home }).in('id', list);
    if (error) throw error;
    n += list.length;
  }
  const { data: synced, error } = await db.rpc('sync_secondary_market_caps');
  if (error) throw error;
  console.log(`applied: ${n} preferred shares now under their common stock; values synced ${synced}; backup ${bf}`);
}

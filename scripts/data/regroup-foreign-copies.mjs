// Finds main (primary) share listings that are really copies of a company listed at home,
// e.g. 0RJ4.IL (Uniper on London's order book) of UN01.DE, and makes them other-exchange
// listings of the home listing. Read-only unless --apply.
//
// A listing is a copy only when all of these hold:
//   - same company name (ignoring legal suffixes and depositary markers), or the copy's ticker
//     root is a US ticker (BAC.SW -> BAC), and
//   - a confirming signal: Yahoo gives the same company country and the copy trades abroad or
//     on a minor venue, or the two market values are within 20% (Yahoo reports the company's
//     value on most copies; unrelated companies almost never match on both name and value).
// US-listed ADRs on the main US exchanges stay main listings (TSM, ASML, Toyota): investors
// browse them as US stocks and their values are already right.
// London order-book copies (0XXX.IL) with no home listing in the table are hidden: Yahoo's
// values for them are unreliable (0RJ4.IL Uniper showed $423B on 8.3B shares).
import 'dotenv/config';
import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import { EXCHANGE_COUNTRY, isLseOrderBookCode } from './lib/universe-rules.mjs';

const APPLY = process.argv.includes('--apply');
const OUT = 'scripts/data/out/';
const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SB_SECRET, { auth: { persistSession: false } });

const COUNTRY = {
  ...EXCHANGE_COUNTRY,
  NMS: 'United States', NYQ: 'United States', NGM: 'United States', NCM: 'United States', ASE: 'United States',
  PCX: 'United States', BTS: 'United States', PNK: 'United States', OQX: 'United States', OQB: 'United States',
  OEM: 'United States', OGM: 'United States', NSI: 'India', BSE: 'India',
};
// Venues that mostly carry copies of companies listed elsewhere in the same country.
const MINOR = new Set(['FRA', 'DUS', 'MUN', 'STU', 'BER', 'HAM', 'HAN', 'IOB', 'CNQ', 'NEO', 'PNK', 'OQX', 'OQB', 'OEM', 'OGM']);
const US_MAJOR = new Set(['NYQ', 'NMS', 'NGM', 'NCM', 'ASE', 'PCX', 'BTS']);
const COPY_VENUES = new Set(['EBS', 'WSE', 'BUE', 'SGO', 'MEX', 'SAO', 'VIE']);
const near = (a, b) => a > 0 && b > 0 && Math.max(a, b) / Math.min(a, b) <= 1.2;
const SUFFIX = /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|sa|se|ag|nv|bv|spa|ab|asa|oyj|as|kk|tbk|bhd|pcl|llc|the)\b/g;
const key = (name) => String(name || '').toLowerCase()
  .replace(/\(?\b(cad|usd|eur|gbp|chf)\s+hedged\)?/g, ' ')
  .replace(/\b(cdrs?|bdrs?|drcs?|adrs?|gdrs?|nvdr|depositary receipts?|depository receipts?|registered shares?|ordinary shares?)\b/g, ' ')
  .replace(/[.,&'()-]/g, ' ')
  .replace(SUFFIX, ' ')
  .replace(/[^a-z0-9]/g, '');

async function all(cols, filter) {
  const rows = [];
  for (let last = 0; ; ) {
    const { data, error } = await filter(db.from('asset_snapshots').select(cols)).gt('id', last).order('id').limit(1000);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  return rows;
}

const longNames = new Map();
if (fs.existsSync(OUT + 'proposals.jsonl')) {
  for (const l of fs.readFileSync(OUT + 'proposals.jsonl', 'utf8').split('\n')) {
    if (!l) continue;
    const p = JSON.parse(l);
    if (p.long_name) longNames.set(p.ticker, p.long_name);
  }
}

const rows = await all('id, ticker, short_name, exchange, country, market_cap_usd, asset_class', (q) =>
  q.eq('is_hidden', false).eq('listing_type', 'primary').eq('quote_type', 'EQUITY').in('asset_class', ['US Stock', 'International', 'Indian Stock', 'REIT'])
);
const groups = new Map();
for (const r of rows) {
  const k = key(longNames.get(r.ticker) || r.short_name);
  if (k.length < 4) continue;
  const g = groups.get(k);
  if (g) g.push(r);
  else groups.set(k, [r]);
}

const demote = []; // { id, ticker, home }
const taken = new Set();
const CHINA_HK = new Set(['SHH', 'SHZ', 'HKG']);
const push = (r, h, why) => {
  if (taken.has(r.id) || US_MAJOR.has(r.exchange) || r.ticker === h.ticker) return;
  // A and H shares of one Chinese company are both home listings, priced apart on purpose.
  if (CHINA_HK.has(r.exchange) && CHINA_HK.has(h.exchange)) return;
  taken.add(r.id);
  demote.push({ id: r.id, ticker: r.ticker, exchange: r.exchange, home: h.ticker, homeExchange: h.exchange, why, capB: Math.round((r.market_cap_usd || 0) / 1e9), homeCapB: Math.round((h.market_cap_usd || 0) / 1e9) });
};
for (const g of groups.values()) {
  if (g.length < 2) continue;
  const homes = g.filter((r) => r.country && COUNTRY[r.exchange] === r.country && !MINOR.has(r.exchange));
  if (homes.length === 0) continue;
  homes.sort((a, b) => (b.market_cap_usd || 0) - (a.market_cap_usd || 0) || a.ticker.length - b.ticker.length);
  for (const h of homes) {
    for (const r of g) {
      if (r === h || homes[0] !== h && r === homes[0]) continue;
      const sameCompanyCountry = r.country === h.country && (COUNTRY[r.exchange] !== h.country || MINOR.has(r.exchange));
      if (sameCompanyCountry) push(r, h, 'country');
      else if (near(r.market_cap_usd, h.market_cap_usd) && !homes.includes(r)) push(r, h, 'value');
    }
    break; // only the largest home listing collects copies
  }
}
// Ticker root: BAC.SW and SPCX.WA are copies of BAC and SPCX when the values agree. Only US
// companies: ASML.AS is ASML's home, not a copy of the ASML ADR.
const usByTicker = new Map(rows.filter((r) => US_MAJOR.has(r.exchange) && r.country === 'United States').map((r) => [r.ticker, r]));
for (const r of rows) {
  const root = r.ticker.split('.')[0];
  const h = r.ticker.includes('.') ? usByTicker.get(root) : null;
  // Only on venues that exist to carry foreign shares; elsewhere a shared ticker is often a
  // different company (RKT.L Reckitt vs RKT Rocket, EQT.ST vs EQT Corp).
  if (!h || !COPY_VENUES.has(r.exchange) || !near(r.market_cap_usd, h.market_cap_usd)) continue;
  // Names must agree too (SMG.SW Swiss Marketplace is not SMG Scotts), unless the copy's
  // name is only a code built from the ticker ("SPCX C.XGLO PLN").
  const rk = key(longNames.get(r.ticker) || r.short_name);
  const hk = key(longNames.get(h.ticker) || h.short_name);
  const sameName = rk.length >= 4 && hk.length >= 4 && rk.slice(0, 6) === hk.slice(0, 6);
  const codeName = !!r.short_name && r.short_name === r.short_name.toUpperCase() && rk.startsWith(root.toLowerCase());
  if (sameName || codeName) push(r, h, 'ticker');
}
const demotedIds = new Set(demote.map((d) => d.id));
const hide = rows.filter((r) => isLseOrderBookCode(r.ticker) && !demotedIds.has(r.id)).map((r) => ({ id: r.id, ticker: r.ticker, name: r.short_name, capB: Math.round((r.market_cap_usd || 0) / 1e9) }));

// Existing other-exchange listings that pointed at a row being demoted follow it to the home listing.
const demotedTo = new Map(demote.map((d) => [d.ticker, d.home]));
const followers = (await all('id, ticker, canonical_ticker', (q) => q.eq('is_hidden', false).eq('listing_type', 'secondary')))
  .filter((r) => demotedTo.has(r.canonical_ticker))
  .map((r) => ({ id: r.id, ticker: r.ticker, home: demotedTo.get(r.canonical_ticker) }));

const byExch = {};
for (const d of demote) byExch[d.exchange] = (byExch[d.exchange] || 0) + 1;
const watch = ['0RJ4.IL', 'BAC.SW', 'SPCX.WA'];
const why = {}; for (const d of demote) why[d.why] = (why[d.why] || 0) + 1;
console.log(`main listings scanned ${rows.length}; foreign copies found ${demote.length} ${JSON.stringify(why)}; other listings re-pointed ${followers.length}; order-book copies to hide ${hide.length}`);
console.log('hide', JSON.stringify(hide.map((h) => `${h.ticker} ${h.name} ${h.capB}B`)));
console.log('by exchange', JSON.stringify(Object.entries(byExch).sort((a, b) => b[1] - a[1]).slice(0, 15)));
console.log('watched', JSON.stringify(watch.map((t) => demote.find((d) => d.ticker === t) || `${t}: not matched`)));
console.log('largest', JSON.stringify(demote.slice().sort((a, b) => b.capB - a.capB).slice(0, 12).map((d) => `${d.ticker}(${d.capB}B)->${d.home}(${d.homeCapB}B)`)));
console.log('random', JSON.stringify(demote.slice().sort(() => Math.random() - 0.5).slice(0, 14).map((d) => `${d.ticker}->${d.home} (${d.why})`)));
fs.writeFileSync(OUT + 'regroup-plan.json', JSON.stringify({ demote, followers, hide }, null, 1));

if (APPLY) {
  const ids = [...demote.map((d) => d.id), ...followers.map((f) => f.id), ...hide.map((h) => h.id)];
  const backup = [];
  for (let i = 0; i < ids.length; i += 500) {
    const { data, error } = await db.from('asset_snapshots').select('id, ticker, listing_type, canonical_ticker, market_cap, market_cap_usd, is_hidden, hidden_reason').in('id', ids.slice(i, i + 500));
    if (error) throw error;
    backup.push(...data);
  }
  const bf = `${OUT}backup-${new Date().toISOString().replace(/[:.]/g, '-')}-regroup.jsonl`;
  fs.writeFileSync(bf, backup.map((r) => JSON.stringify(r)).join('\n'));
  const byHome = new Map();
  for (const d of [...demote, ...followers]) {
    const l = byHome.get(d.home) || [];
    l.push(d.id);
    byHome.set(d.home, l);
  }
  let n = 0;
  for (const [home, list] of byHome) {
    const { error } = await db.from('asset_snapshots').update({ listing_type: 'secondary', canonical_ticker: home }).in('id', list);
    if (error) throw error;
    n += list.length;
  }
  if (hide.length) {
    const { error } = await db.from('asset_snapshots').update({ is_hidden: true, hidden_reason: 'lse_order_book_copy' }).in('id', hide.map((h) => h.id));
    if (error) throw error;
  }
  const { data: synced, error: se } = await db.rpc('sync_secondary_market_caps');
  if (se) throw se;
  console.log(`applied: ${n} rows now point to their home listing; market values synced ${synced}; backup ${bf}`);
}

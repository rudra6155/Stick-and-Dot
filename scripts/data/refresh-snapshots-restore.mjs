// Restores asset_snapshots rows from a backup written by refresh-snapshots-apply.mjs.
// WRITES TO THE DATABASE.
//
// Usage: node scripts/data/refresh-snapshots-restore.mjs <backup.jsonl> --confirm

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
const file = process.argv[2];
if (!KEY || !file || !process.argv.includes('--confirm')) {
  console.error('Usage: node scripts/data/refresh-snapshots-restore.mjs <backup.jsonl> --confirm');
  process.exit(1);
}

const db = createClient('https://riszdsmtfijmwsylbmcf.supabase.co', KEY, { auth: { persistSession: false } });
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);

for (let i = 0; i < rows.length; i += 500) {
  const { error } = await db.from('asset_snapshots').upsert(rows.slice(i, i + 500), { onConflict: 'id' });
  if (error) { console.error(`restore failed at batch ${i / 500}: ${error.message}`); process.exit(1); }
}
console.log(`restored ${rows.length} rows from ${file}`);

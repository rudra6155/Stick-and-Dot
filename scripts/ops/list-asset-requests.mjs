// Lists the asset requests users submit from the Explore pages ("Request an
// asset"), newest first. Read-only.
//
// Usage: node scripts/ops/list-asset-requests.mjs [limit]
// Needs NEXT_PUBLIC_SUPABASE_URL and SB_SECRET (or SUPABASE_SERVICE_ROLE_KEY) in .env.
import 'dotenv/config';
import { createClient } from '@supabase/supabase-js';

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SB_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL or a service key in .env');
  process.exit(1);
}
const limit = Math.min(Number(process.argv[2]) || 50, 1000);
const supabase = createClient(url, key, { auth: { persistSession: false } });
const { data, error } = await supabase
  .from('asset_requests')
  .select('created_at, requested_name, note')
  .order('created_at', { ascending: false })
  .limit(limit);
if (error) {
  console.error(error.message);
  process.exit(1);
}
console.log(`${data.length} request(s)`);
for (const r of data) console.log(`${r.created_at}  ${r.requested_name}${r.note ? `  (${r.note})` : ''}`);

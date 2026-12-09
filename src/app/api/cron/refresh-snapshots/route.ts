export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { refreshTopSnapshots } from '@/lib/snapshot-refresh';
import { applyPickSplits } from '@/lib/pick-splits';

/**
 * Daily Vercel cron: refresh the 2,000 largest visible assets, then adjust
 * user picks for any stock splits since they were made.
 * `?only=splits&dry=1` previews the split adjustments without writing.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const sp = req.nextUrl.searchParams;
  const dryRun = sp.get('dry') === '1';
  try {
    if (sp.get('only') === 'splits') {
      return NextResponse.json({ splits: await applyPickSplits({ dryRun }) });
    }
    const t0 = Date.now();
    const snapshots = await refreshTopSnapshots(2000);
    // Whatever is left of the 60-second budget (the refresh stops itself at 50s).
    const splits = await applyPickSplits({ dryRun, deadlineMs: Math.max(3_000, 55_000 - (Date.now() - t0)) }).catch((e: any) => ({ error: String(e?.message || e) }));
    return NextResponse.json({ snapshots, splits });
  } catch (err: any) {
    console.error('cron/refresh-snapshots:', err?.message || err);
    return NextResponse.json({ error: 'Refresh failed' }, { status: 500 });
  }
}

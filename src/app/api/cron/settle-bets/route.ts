export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { settleDueBets } from '@/lib/predictions/settle';
import { refreshLinesIfDue } from '@/lib/predictions/odds-lines';

/** Daily settlement of every resolved prediction bet, then new bookmaker odds (Vercel Cron). */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    const result = await settleDueBets({ limit: 500 });
    const odds = await refreshLinesIfDue().catch((e) => ({ error: e?.message || 'failed' }));
    return NextResponse.json({ success: true, ...result, odds });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Settlement failed' }, { status: 500 });
  }
}

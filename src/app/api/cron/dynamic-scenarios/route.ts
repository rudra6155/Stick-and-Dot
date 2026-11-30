export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { syncLiveDynamicScenarios } from '@/lib/dynamic-scenarios-sync';

async function handler(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.get('authorization');

  const isAuthorized = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);
  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const result = await syncLiveDynamicScenarios({ force: true });
    if (result.error && !result.synced) {
      return NextResponse.json({ error: result.error, headlines_used: result.headlines_used }, { status: 503 });
    }

    return NextResponse.json({
      success: true,
      count: result.count,
      headlines_used: result.headlines_used,
      source: result.source,
      scenarios: (result.scenarios || []).map((r: any) => ({
        title: r.title,
        confidence: r.confidence,
        category: r.category,
        presetSize: r.preset_portfolio?.length || 0,
      })),
    });
  } catch (err: any) {
    console.error('Dynamic scenarios cron error:', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  return handler(req);
}

export async function POST(req: NextRequest) {
  return handler(req);
}

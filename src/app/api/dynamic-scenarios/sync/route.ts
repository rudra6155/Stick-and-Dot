export const dynamic = 'force-dynamic';
export const maxDuration = 60;

import { NextRequest, NextResponse } from 'next/server';
import { createClient as createServerClient } from '@/utils/supabase/server';
import { syncLiveDynamicScenarios } from '@/lib/dynamic-scenarios-sync';

export async function POST(req: NextRequest) {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const authHeader = req.headers.get('authorization');
    const isCronAdmin = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);

    if (!isCronAdmin) {
      const supabase = await createServerClient();
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) {
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
      }
    }

    const result = await syncLiveDynamicScenarios({ force: isCronAdmin });
    if (result.error && (!result.scenarios || result.scenarios.length === 0)) {
      return NextResponse.json(result, { status: 503 });
    }

    return NextResponse.json(result);
  } catch (err: any) {
    console.error('Dynamic scenarios sync error:', err);
    return NextResponse.json({ error: 'Failed to sync live news scenarios' }, { status: 500 });
  }
}

export const dynamic = 'force-dynamic';
import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';

const STALE_AFTER_MS = 4 * 60 * 60 * 1000; // 4 hours

const supabase = createClient(
  getSupabaseUrl(),
  getSupabaseServiceKey()
);

export async function GET() {
  try {
    const { data, error } = await supabase
      .from('dynamic_scenarios')
      .select('*')
      .eq('is_active', true)
      .order('created_at', { ascending: false })
      .limit(30);

    if (error) {
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }

    const scenarios = data || [];
    const lastSyncedAt = scenarios[0]?.created_at ?? null;
    const isStale =
      !lastSyncedAt || Date.now() - new Date(lastSyncedAt).getTime() > STALE_AFTER_MS;

    return NextResponse.json({
      scenarios,
      lastSyncedAt,
      isStale,
    });
  } catch {
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

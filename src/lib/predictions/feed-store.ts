import { createClient } from '@supabase/supabase-js';
import { getSupabaseUrl, getSupabaseServiceKey } from '@/lib/supabase-config';

/**
 * API results kept in the feed_cache table, shared by every server instance.
 * The sports APIs have small daily or monthly allowances, so a page view reads
 * from here and only the instance that wins `claimFeed` calls the API.
 */

export function serviceDb() {
  return createClient(getSupabaseUrl(), getSupabaseServiceKey(), { auth: { persistSession: false } });
}

export type FeedRow<T> = { key: string; data: T; at: number };

export async function readFeeds<T>(prefix: string): Promise<FeedRow<T>[]> {
  const { data, error } = await serviceDb().from('feed_cache').select('key, data, fetched_at').like('key', `${prefix}%`).not('fetched_at', 'is', null);
  if (error) throw new Error(`feed_cache: ${error.message}`);
  return (data || []).map((r) => ({ key: r.key, data: r.data as T, at: Date.parse(r.fetched_at) }));
}

export async function readFeed<T>(key: string): Promise<FeedRow<T> | null> {
  const { data } = await serviceDb().from('feed_cache').select('key, data, fetched_at').eq('key', key).not('fetched_at', 'is', null).maybeSingle();
  return data ? { key, data: data.data as T, at: Date.parse(data.fetched_at) } : null;
}

export async function writeFeed(key: string, data: unknown): Promise<void> {
  const { error } = await serviceDb().from('feed_cache').upsert({ key, data, fetched_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw new Error(`feed_cache write ${key}: ${error.message}`);
}

/** True for one caller every `minAgeSeconds`, across all instances. */
export async function claimFeed(key: string, minAgeSeconds: number): Promise<boolean> {
  const { data, error } = await serviceDb().rpc('feed_claim', { p_key: key, p_min_age: Math.round(minAgeSeconds) });
  if (error) throw new Error(`feed_claim: ${error.message}`);
  return data === true;
}

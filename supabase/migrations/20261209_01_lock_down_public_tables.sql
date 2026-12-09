-- Security: the anon/authenticated roles (the key every browser receives) can
-- currently INSERT, UPDATE and DELETE asset_snapshots and dynamic_scenarios,
-- which have Row Level Security disabled. Lock every public table to the access
-- the app actually needs. Server code and data scripts use the service role,
-- which bypasses RLS and is unaffected.

begin;

-- Market data: world-readable, never writable from a browser.
alter table public.asset_snapshots enable row level security;
drop policy if exists "Market data is public" on public.asset_snapshots;
create policy "Market data is public" on public.asset_snapshots
  for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.asset_snapshots from anon, authenticated;

-- AI scenarios: only ever read through server routes (service role).
alter table public.dynamic_scenarios enable row level security;
revoke insert, update, delete, truncate on public.dynamic_scenarios from anon, authenticated;

-- Price history: written only by server scripts.
revoke insert, update, delete, truncate on public.price_history from anon, authenticated;

-- Leaderboard is a read-only view.
revoke insert, update, delete, truncate on public.leaderboard_picks from anon, authenticated;

-- RLS does not apply to TRUNCATE, so remove it from the user tables too.
revoke truncate on public.user_picks, public.asset_requests from anon, authenticated;

commit;

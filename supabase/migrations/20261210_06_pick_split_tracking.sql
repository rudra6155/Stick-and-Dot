-- Applied 2026-12-10. Picks are adjusted for stock splits (lib/pick-splits.ts,
-- run by the daily refresh cron). This records how far each pick has been
-- checked so a split is never applied twice.
alter table public.user_picks add column if not exists split_checked_at timestamptz;

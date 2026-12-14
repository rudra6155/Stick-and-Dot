-- Yahoo cuts short names at 31 characters, so different share classes of one fund read the
-- same ("Vanguard Total Stock Market Ind" four times). Keep the full name beside it.
alter table public.asset_snapshots add column if not exists long_name text;
comment on column public.asset_snapshots.long_name is
  'Full name from Yahoo, stored where short_name is missing or cut at 31 characters.';

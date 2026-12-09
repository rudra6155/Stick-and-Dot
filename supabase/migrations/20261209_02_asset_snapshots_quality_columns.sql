-- Data quality columns for asset_snapshots. Additive only: no existing column
-- is changed or dropped, so the current app keeps working before and after.

begin;

alter table public.asset_snapshots
  add column if not exists currency text,              -- ISO code of the listing's trading currency
  add column if not exists market_cap_usd double precision, -- market cap converted at live FX on refresh
  add column if not exists quote_type text,            -- Yahoo quoteType (EQUITY, ETF, CRYPTOCURRENCY, ...)
  add column if not exists exchange text,
  add column if not exists is_hidden boolean not null default false, -- junk, delisted or duplicate listing
  add column if not exists hidden_reason text,
  add column if not exists canonical_ticker text,      -- primary listing when this row is a duplicate
  add column if not exists refreshed_at timestamptz;

-- Browse, search and screener all read visible rows ordered by USD size.
create index if not exists asset_snapshots_visible_cap_usd_idx
  on public.asset_snapshots (is_hidden, market_cap_usd desc nulls last);
create index if not exists asset_snapshots_class_visible_idx
  on public.asset_snapshots (asset_class, is_hidden);

commit;

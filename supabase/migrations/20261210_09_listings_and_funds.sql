-- Universe expansion (scripts/data/expand-universe.mjs).
--   listing_type: 'primary' for a company's or fund's main listing, 'secondary' for
--                 its listing on another exchange (canonical_ticker = the primary).
--   source:       which run and source added the row, so a run can be undone.
-- Mutual funds get their own asset_class 'Mutual Fund' (UI class Funds > Mutual Fund);
-- asset_class has no check constraint, so no change is needed for that.

alter table public.asset_snapshots
  add column if not exists listing_type text not null default 'primary',
  add column if not exists source text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'asset_snapshots_listing_type_check') then
    alter table public.asset_snapshots
      add constraint asset_snapshots_listing_type_check check (listing_type in ('primary', 'secondary'));
  end if;
end $$;

-- Rows already linked to another listing and visible are secondaries.
update public.asset_snapshots
   set listing_type = 'secondary'
 where canonical_ticker is not null and is_hidden = false and listing_type <> 'secondary';

-- Browse pages: class filter, primary listings first, then USD market cap.
create index if not exists asset_snapshots_browse_idx
  on public.asset_snapshots (asset_class, is_hidden, listing_type, market_cap_usd desc nulls last);
-- "Also listed on" lookups on the asset page.
create index if not exists asset_snapshots_canonical_idx
  on public.asset_snapshots (canonical_ticker) where canonical_ticker is not null;

-- Screener view: same definition, listing_type appended (new columns must go last).
create or replace view public.screener_rows with (security_invoker = on) as
 select id, ticker, asset_class, short_name, price, market_cap, pe_ratio, forward_pe, peg_ratio,
    price_to_book, price_to_sales, ev_to_ebitda, dividend_yield, dividend_rate, payout_ratio,
    earnings_growth, revenue_growth, profit_margins, gross_margins, operating_margins,
    return_on_equity, return_on_assets, total_revenue, ebitda, total_debt, free_cashflow,
    high_52_week, low_52_week, ma_50_day, ma_200_day, beta, recommendation_mean, target_mean_price,
    trailing_eps, forward_eps, held_percent_insiders, held_percent_institutions, sector, industry,
    country, fetched_at, coin_id, currency, market_cap_usd, quote_type, exchange, is_hidden,
    hidden_reason, canonical_ticker, refreshed_at,
    round(least(greatest(coalesce(revenue_growth, 0::real) * 100::double precision, 0::double precision), 40::double precision)
      + least(40::double precision, greatest(40::double precision - abs(coalesce(beta, 1::real)) * 20::double precision, 0::double precision))
      + least(10::double precision, greatest(coalesce(market_cap_usd, 0::double precision) / '100000000000'::numeric::double precision, 0::double precision))
      + case when pe_ratio > 0::double precision and pe_ratio < 30::double precision then 10 else 0 end::double precision)::integer as screen_score,
    listing_type
   from public.asset_snapshots s
  where is_hidden = false;

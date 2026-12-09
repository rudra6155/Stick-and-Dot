-- Applied 2026-12-10.

-- Pin the search_path of the class-count function (later dropped in _04).
alter function public.get_asset_class_counts() set search_path = public;

-- Screener rows with a database-computed "screen score", so the screener can
-- sort every matching row by it (not just a pre-cut sample). Visible rows only.
create or replace view public.screener_rows with (security_invoker = on) as
select s.*,
  round(
    least(greatest(coalesce(s.revenue_growth, 0) * 100, 0), 40)
    + least(40, greatest(40 - abs(coalesce(s.beta, 1)) * 20, 0))
    + least(10, greatest(coalesce(s.market_cap_usd, 0) / 1e11, 0))
    + case when s.pe_ratio > 0 and s.pe_ratio < 30 then 10 else 0 end
  )::int as screen_score
from public.asset_snapshots s
where s.is_hidden = false;
revoke all on public.screener_rows from anon, authenticated;
grant select on public.screener_rows to service_role;

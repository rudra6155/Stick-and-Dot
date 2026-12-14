-- Rows for the home and Explore lists, with sort keys that can be compared across
-- currencies and ignore meaningless values. Read-only; asset_snapshots is unchanged.
--   sort_price_usd   price in US dollars, approximate rates of 2026-12-14 (ordering only,
--                    never displayed). Null for indices and currency pairs: not prices.
--   sort_pe          P/E from 0.1 to 1,000. 0 means "no earnings data", above 1,000 is noise.
--   sort_div_yield   yield up to 50%.
--   sort_beta        beta within +/-10. 0 means "no data".
--   sort_rev_growth  revenue growth up to 1,000%.
--   sort_near_high   price as a share of its 52-week high, in whole percent.
create or replace view public.browse_rows with (security_invoker = on) as
select s.*,
  case when s.asset_class in ('Index', 'Forex') then null
    else s.price / case coalesce(s.currency, 'USD')
      when 'USD' then 1 when 'EUR' then 0.927 when 'INR' then 92.4 when 'CNY' then 6.68
      when 'CAD' then 1.44 when 'JPY' then 161.4 when 'KRW' then 1355 when 'HKD' then 7.83
      when 'TWD' then 33 when 'GBP' then 0.774 when 'AUD' then 1.53 when 'CHF' then 0.8625
      when 'MXN' then 19.8 when 'THB' then 33.9 when 'SEK' then 10.44 when 'MYR' then 4.17
      when 'BRL' then 5.74 when 'ILS' then 3.31 when 'IDR' then 18400 when 'TRY' then 51.2
      when 'DKK' then 6.93 when 'NOK' then 9.94 when 'PLN' then 4.14 when 'SGD' then 1.297
      when 'ZAR' then 17.4 when 'SAR' then 3.75 when 'VND' then 26085 when 'NZD' then 1.857
      when 'ARS' then 1629 when 'CLP' then 1023 when 'HUF' then 341 when 'QAR' then 3.64
      when 'CZK' then 22.7 when 'ISK' then 126.8 when 'RON' then 4.92
    end
  end as sort_price_usd,
  case when s.pe_ratio between 0.1 and 1000 then s.pe_ratio end as sort_pe,
  case when s.dividend_yield <= 50 then s.dividend_yield end as sort_div_yield,
  case when s.beta <> 0 and s.beta between -10 and 10 then s.beta end as sort_beta,
  case when s.revenue_growth <= 10 then s.revenue_growth end as sort_rev_growth,
  case when s.price > 0 and s.high_52_week > 0 and s.price <= s.high_52_week * 1.02
    then round((100 * least(s.price / s.high_52_week, 1))::numeric) end as sort_near_high
from public.asset_snapshots s
where s.is_hidden = false;

revoke all on public.browse_rows from anon, authenticated;
grant select on public.browse_rows to anon, authenticated, service_role;

-- Other-exchange listings (listing_type = 'secondary') of a company carry the company's
-- market value from its main listing. Yahoo's per-exchange figures were often wrong
-- (TRE.VI showed $5.6T against $2.8B on its main listing in Madrid).
-- Backup of every secondary row before this ran:
-- scripts/data/out/backup-2026-12-11-secondary-caps.jsonl (gitignored).

-- 1. Index feeds are not listings of a company: make them stand alone.
update public.asset_snapshots
   set listing_type = 'primary', canonical_ticker = null
 where listing_type = 'secondary' and not is_hidden and quote_type = 'INDEX';

-- 2. Share rows grouped under an unrelated fund: make them stand alone.
update public.asset_snapshots s
   set listing_type = 'primary', canonical_ticker = null
  from public.asset_snapshots p
 where p.ticker = s.canonical_ticker and not p.is_hidden
   and s.listing_type = 'secondary' and not s.is_hidden
   and s.quote_type = 'EQUITY' and p.quote_type = 'ETF';

-- 3. Two quotes that are plainly broken (price thousands of times the main listing's).
update public.asset_snapshots
   set is_hidden = true, hidden_reason = 'broken_quote'
 where ticker in ('TRE.VI', 'RTL.VI') and not is_hidden;

-- 4. Share listings take their main listing's USD market value; the local-currency
--    figure is rescaled with the listing's own conversion rate when one is known.
create or replace function public.sync_secondary_market_caps()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  n integer;
begin
  update public.asset_snapshots s
     set market_cap_usd = p.market_cap_usd,
         market_cap = case
           when s.market_cap > 0 and s.market_cap_usd > 0
             then (p.market_cap_usd * (s.market_cap::double precision / s.market_cap_usd))::real
           else null
         end
    from public.asset_snapshots p
   where s.listing_type = 'secondary' and not s.is_hidden
     and p.ticker = s.canonical_ticker and not p.is_hidden
     and s.quote_type = 'EQUITY' and p.quote_type = 'EQUITY'
     and p.market_cap_usd > 0
     and s.market_cap_usd is distinct from p.market_cap_usd;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.sync_secondary_market_caps() from public, anon, authenticated;
grant execute on function public.sync_secondary_market_caps() to service_role;

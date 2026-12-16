-- 1. Free-form markets: any question, the creator's own price, settled by the creator.
-- 2. feed_cache: API results shared by every server instance, so page views never spend API quota.

create table if not exists public.prediction_custom_markets (
  id uuid primary key default gen_random_uuid(),
  creator_id uuid not null references auth.users(id) on delete cascade,
  question text not null check (char_length(question) between 5 and 200),
  category text not null check (char_length(category) between 1 and 40),
  yes_pct numeric(4,1) not null check (yes_pct >= 2 and yes_pct <= 98),
  closes_at timestamptz not null,
  status text not null default 'Open' check (status in ('Open','Yes','No','Void')),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists prediction_custom_markets_creator_idx
  on public.prediction_custom_markets (creator_id, created_at desc);
create index if not exists prediction_bets_market_idx
  on public.prediction_bets (market_id) where status = 'Pending';

alter table public.prediction_custom_markets enable row level security;
revoke all on public.prediction_custom_markets from anon, authenticated;
grant select on public.prediction_custom_markets to authenticated;
grant all on public.prediction_custom_markets to service_role;
create policy "Users read own markets" on public.prediction_custom_markets
  for select to authenticated using ((select auth.uid()) = creator_id);

-- Creates the market and, if a stake is given, the creator's bet, or neither.
create or replace function public.pm_create_market(
  p_user uuid, p_question text, p_category text, p_yes_pct numeric,
  p_closes_at timestamptz, p_side text, p_stake numeric)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_pct numeric := round(p_yes_pct, 1); v_odds numeric;
begin
  perform pm_ensure_wallet(p_user);
  perform 1 from prediction_wallets where user_id = p_user for update;
  if (select count(*) from prediction_custom_markets where creator_id = p_user and status = 'Open') >= 50 then
    raise exception 'TOO_MANY_MARKETS';
  end if;
  if p_closes_at < now() + interval '5 minutes' or p_closes_at > now() + interval '5 years' then
    raise exception 'BAD_CLOSE_TIME';
  end if;
  insert into prediction_custom_markets (creator_id, question, category, yes_pct, closes_at)
  values (p_user, p_question, p_category, v_pct, p_closes_at) returning id into v_id;
  if coalesce(p_stake, 0) > 0 then
    if p_side not in ('Yes','No') then raise exception 'BAD_RESULT'; end if;
    v_odds := round(100 / case p_side when 'Yes' then v_pct else 100 - v_pct end, 2);
    perform pm_place_bet(p_user, 'cm:' || v_id, p_question, p_category, p_side, v_odds, p_stake,
      jsonb_build_object('kind', 'custom', 'marketId', v_id), p_closes_at);
  end if;
  return jsonb_build_object('id', v_id);
end $$;

-- The creator settles the market once; every open bet on it is paid in the same transaction.
create or replace function public.pm_resolve_market(p_user uuid, p_market uuid, p_outcome text, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare b record; n int := 0;
begin
  if p_outcome not in ('Yes','No','Void') then raise exception 'BAD_RESULT'; end if;
  update prediction_custom_markets set status = p_outcome, resolved_at = now()
   where id = p_market and creator_id = p_user and status = 'Open';
  if not found then raise exception 'MARKET_NOT_OPEN'; end if;
  for b in select id, outcome_label from prediction_bets
            where market_id = 'cm:' || p_market and status = 'Pending' loop
    perform pm_settle_bet(b.id,
      case when p_outcome = 'Void' then 'Void' when b.outcome_label = p_outcome then 'Won' else 'Lost' end, p_note);
    n := n + 1;
  end loop;
  return jsonb_build_object('settled', n);
end $$;

create table if not exists public.feed_cache (
  key text primary key,
  data jsonb,
  fetched_at timestamptz,
  claimed_at timestamptz not null default 'epoch'
);
alter table public.feed_cache enable row level security;
revoke all on public.feed_cache from anon, authenticated;
grant all on public.feed_cache to service_role;

-- True for exactly one caller per p_min_age seconds: whoever gets it does the refresh.
create or replace function public.feed_claim(p_key text, p_min_age integer)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  insert into feed_cache (key, claimed_at) values (p_key, now())
  on conflict (key) do update set claimed_at = now()
   where feed_cache.claimed_at < now() - make_interval(secs => p_min_age);
  return found;
end $$;

revoke all on function public.pm_create_market(uuid, text, text, numeric, timestamptz, text, numeric) from public, anon, authenticated;
revoke all on function public.pm_resolve_market(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.feed_claim(text, integer) from public, anon, authenticated;
grant execute on function public.pm_create_market(uuid, text, text, numeric, timestamptz, text, numeric) to service_role;
grant execute on function public.pm_resolve_market(uuid, uuid, text, text) to service_role;
grant execute on function public.feed_claim(text, integer) to service_role;

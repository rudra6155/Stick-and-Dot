-- 2026-12-10: privacy, server-only pick writes, server-side prediction wallet.
-- Audit findings #1-#4, #13, #18, #50, #61, #66, #75.

-- ── 1. Leaderboard privacy ────────────────────────────────────────────────
-- The view joined auth.users, ran with owner rights and was readable by anon:
-- it exposed every user's email local part. The leaderboard now reads picks
-- on the server with the service role and shows a chosen display name.
drop view if exists public.leaderboard_picks;

create table if not exists public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (display_name is null or display_name ~ '^[A-Za-z0-9_.-]{3,24}$'),
  is_public boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists profiles_display_name_key
  on public.profiles (lower(display_name)) where display_name is not null;

alter table public.profiles enable row level security;
revoke all on public.profiles from anon;
drop policy if exists "Users read own profile" on public.profiles;
drop policy if exists "Users create own profile" on public.profiles;
drop policy if exists "Users update own profile" on public.profiles;
create policy "Users read own profile" on public.profiles
  for select to authenticated using (auth.uid() = user_id);
create policy "Users create own profile" on public.profiles
  for insert to authenticated with check (auth.uid() = user_id);
create policy "Users update own profile" on public.profiles
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);

-- ── 2. Picks are written only by the server ───────────────────────────────
-- Owners could insert/update rows directly with the public key and set
-- picked_at_price, amount and quantity to anything.
drop policy if exists "Users can insert their own picks" on public.user_picks;
drop policy if exists "Users can update their own picks" on public.user_picks;
alter policy "Users can view their own picks" on public.user_picks to authenticated;
alter policy "Users can delete their own picks" on public.user_picks to authenticated;
revoke insert, update on public.user_picks from anon, authenticated;
revoke all on public.user_picks from anon;

alter table public.user_picks
  add constraint user_picks_amount_range check (amount > 0 and amount <= 1000000) not valid,
  add constraint user_picks_positive_values check (quantity > 0 and picked_at_price > 0) not valid;

-- One existing row had a quantity that did not match amount / price (the
-- client-supplied quantity bug): realign it so day-zero P&L is zero.
update public.user_picks
   set quantity = amount / picked_at_price
 where amount > 0 and picked_at_price > 0 and quantity > 0
   and abs(quantity * picked_at_price - amount) / amount > 0.02;

-- ── 3. Prediction wallet and bets (server-side) ───────────────────────────
create table if not exists public.prediction_wallets (
  user_id uuid primary key references auth.users(id) on delete cascade,
  balance numeric(14,2) not null default 10000 check (balance >= 0),
  last_faucet_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.prediction_bets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  market_id text not null,
  market_title text not null,
  category text not null,
  outcome_label text not null,
  odds numeric(8,2) not null check (odds >= 1.01 and odds <= 50),
  stake numeric(14,2) not null check (stake >= 1 and stake <= 100000),
  status text not null default 'Pending' check (status in ('Pending','Won','Lost','Void','Cancelled')),
  rule jsonb not null,
  resolves_at timestamptz not null,
  placed_at timestamptz not null default now(),
  settled_at timestamptz,
  payout numeric(14,2),
  settle_note text
);
create index if not exists prediction_bets_user_idx on public.prediction_bets (user_id, placed_at desc);
create index if not exists prediction_bets_pending_idx on public.prediction_bets (resolves_at) where status = 'Pending';

alter table public.prediction_wallets enable row level security;
alter table public.prediction_bets enable row level security;
revoke all on public.prediction_wallets from anon;
revoke all on public.prediction_bets from anon;
revoke insert, update, delete on public.prediction_wallets from authenticated;
revoke insert, update, delete on public.prediction_bets from authenticated;
drop policy if exists "Users read own wallet" on public.prediction_wallets;
drop policy if exists "Users read own bets" on public.prediction_bets;
create policy "Users read own wallet" on public.prediction_wallets
  for select to authenticated using (auth.uid() = user_id);
create policy "Users read own bets" on public.prediction_bets
  for select to authenticated using (auth.uid() = user_id);

-- Every balance change happens inside one of these functions, in one
-- statement, so two fast requests can never spend the same money twice.
create or replace function public.pm_ensure_wallet(p_user uuid)
returns numeric language plpgsql security definer set search_path = public as $$
declare v numeric;
begin
  insert into prediction_wallets (user_id) values (p_user) on conflict (user_id) do nothing;
  select balance into v from prediction_wallets where user_id = p_user;
  return v;
end $$;

create or replace function public.pm_place_bet(
  p_user uuid, p_market_id text, p_title text, p_category text, p_outcome text,
  p_odds numeric, p_stake numeric, p_rule jsonb, p_resolves_at timestamptz)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_balance numeric; v_id uuid; v_stake numeric := round(p_stake, 2);
begin
  if v_stake < 1 or v_stake > 100000 then raise exception 'STAKE_OUT_OF_RANGE'; end if;
  if p_resolves_at <= now() then raise exception 'MARKET_CLOSED'; end if;
  perform pm_ensure_wallet(p_user);
  update prediction_wallets set balance = balance - v_stake
   where user_id = p_user and balance >= v_stake
   returning balance into v_balance;
  if not found then raise exception 'INSUFFICIENT_FUNDS'; end if;
  insert into prediction_bets (user_id, market_id, market_title, category, outcome_label, odds, stake, rule, resolves_at)
  values (p_user, p_market_id, left(p_title, 300), p_category, left(p_outcome, 120), round(p_odds, 2), v_stake, p_rule, p_resolves_at)
  returning id into v_id;
  return jsonb_build_object('bet_id', v_id, 'balance', v_balance);
end $$;

-- A bet can be withdrawn only in the first five minutes and before its
-- market resolves; after that the result has to stand.
create or replace function public.pm_cancel_bet(p_user uuid, p_bet uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_stake numeric; v_balance numeric;
begin
  update prediction_bets
     set status = 'Cancelled', settled_at = now(), payout = stake, settle_note = 'Withdrawn by user'
   where id = p_bet and user_id = p_user and status = 'Pending'
     and placed_at > now() - interval '5 minutes' and resolves_at > now()
   returning stake into v_stake;
  if not found then raise exception 'CANCEL_WINDOW_CLOSED'; end if;
  update prediction_wallets set balance = balance + v_stake where user_id = p_user returning balance into v_balance;
  return jsonb_build_object('balance', v_balance);
end $$;

-- Paper funds: $10,000 at most once a day, and only when the balance is
-- below $1,000, so the balance cannot be inflated at will.
create or replace function public.pm_claim_faucet(p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_balance numeric;
begin
  perform pm_ensure_wallet(p_user);
  update prediction_wallets set balance = balance + 10000, last_faucet_at = now()
   where user_id = p_user and balance < 1000
     and (last_faucet_at is null or last_faucet_at < now() - interval '24 hours')
   returning balance into v_balance;
  if not found then raise exception 'FAUCET_UNAVAILABLE'; end if;
  return jsonb_build_object('balance', v_balance);
end $$;

create or replace function public.pm_settle_bet(p_bet uuid, p_result text, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_user uuid; v_payout numeric;
begin
  if p_result not in ('Won','Lost','Void') then raise exception 'BAD_RESULT'; end if;
  update prediction_bets
     set status = p_result, settled_at = now(), settle_note = left(p_note, 300),
         payout = case p_result when 'Won' then round(stake * odds, 2) when 'Void' then stake else 0 end
   where id = p_bet and status = 'Pending'
   returning user_id, payout into v_user, v_payout;
  if not found then return jsonb_build_object('settled', false); end if;
  if v_payout > 0 then
    update prediction_wallets set balance = balance + v_payout where user_id = v_user;
  end if;
  return jsonb_build_object('settled', true, 'payout', v_payout);
end $$;

revoke execute on function public.pm_ensure_wallet(uuid) from public, anon, authenticated;
revoke execute on function public.pm_place_bet(uuid, text, text, text, text, numeric, numeric, jsonb, timestamptz) from public, anon, authenticated;
revoke execute on function public.pm_cancel_bet(uuid, uuid) from public, anon, authenticated;
revoke execute on function public.pm_claim_faucet(uuid) from public, anon, authenticated;
revoke execute on function public.pm_settle_bet(uuid, text, text) from public, anon, authenticated;
grant execute on function public.pm_ensure_wallet(uuid) to service_role;
grant execute on function public.pm_place_bet(uuid, text, text, text, text, numeric, numeric, jsonb, timestamptz) to service_role;
grant execute on function public.pm_cancel_bet(uuid, uuid) to service_role;
grant execute on function public.pm_claim_faucet(uuid) to service_role;
grant execute on function public.pm_settle_bet(uuid, text, text) to service_role;

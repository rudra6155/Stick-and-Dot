-- Applied 2026-12-10. One legacy pick (made before the $1M cap) exceeded it.
-- It is scaled to the cap with quantity scaled in proportion, so its return
-- is unchanged; then both pick constraints are validated for all rows.
update public.user_picks
set quantity = quantity * (1000000 / amount), amount = 1000000
where amount > 1000000 and picked_at_price > 0;
alter table public.user_picks validate constraint user_picks_amount_range;
alter table public.user_picks validate constraint user_picks_positive_values;

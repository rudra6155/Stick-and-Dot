-- Data corrections applied 2026-12-10 (recorded here; already run on production).

-- 1. dividend_yield is stored in percent. 30 visible rows held a fraction
--    (consistent with dividend_rate / price); 21 were converted, the 9 that
--    were already percent were restored, and 22 rows whose value matched
--    neither unit (long fractional noise below 0.25) were cleared to null.
--    The app no longer guesses units at display time.

-- 2. AI scenarios no longer carry return projections, confidence grades or emoji.
update public.dynamic_scenarios
set emoji = '', projected_return_pct = null, projected_return_1k = null, confidence = 'Scenario';

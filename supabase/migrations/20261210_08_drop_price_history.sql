-- price_history stopped updating on 2026-08-11; the app reads history from Yahoo
-- (lib/yahoo-history.ts). Full backup: scripts/data/out/price_history-backup-2026-12-10.jsonl.gz
-- (3,086,154 rows, gitignored). Dropped with the owner's approval to fit the free-plan quota.
drop table if exists public.price_history;

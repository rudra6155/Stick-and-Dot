-- Applied 2026-12-10. get_asset_class_counts() had no callers, counted hidden
-- rows, and was SECURITY DEFINER and executable by anon (Supabase advisor).
-- The app reads class counts from asset_snapshots directly.
drop function if exists public.get_asset_class_counts();

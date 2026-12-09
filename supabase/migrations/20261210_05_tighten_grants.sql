-- Applied 2026-12-10. RLS already blocked these, but grants now match intent:
-- visitors write nothing; users can only create asset requests (not edit or
-- delete them) and cannot delete their profile row. Request text is bounded.
revoke insert, update, delete on public.asset_requests from anon;
revoke update, delete on public.asset_requests from authenticated;
revoke delete on public.profiles from authenticated;
alter table public.asset_requests
  add constraint asset_requests_name_len check (char_length(requested_name) between 1 and 120),
  add constraint asset_requests_note_len check (note is null or char_length(note) <= 500);

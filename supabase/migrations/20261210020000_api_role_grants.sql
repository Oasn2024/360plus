-- Newer Supabase projects no longer grant table privileges to the API roles by default.
-- Row-level security still decides which rows each user sees; these grants only open the tables.
grant usage on schema public to anon, authenticated, service_role;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to authenticated, service_role;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant all on tables to service_role;

-- Re-apply the column-level limits from the earlier migrations (a table-level revoke also clears column grants).
revoke update on public.profiles from authenticated, anon;
grant update (full_name) on public.profiles to authenticated;

revoke select on public.projects from authenticated, anon;
grant select (id, name, address, client_name, client_code, value, currency, timezone, site_lat, site_lng,
  checkin_radius_m, work_order_ref, work_order_approved_on, status, qr_active, created_by, created_at, closed_at,
  client_rep_name, client_rep_email, approval_doc_path)
  on public.projects to authenticated;

revoke update on public.notifications from authenticated, anon;
grant update (read_at) on public.notifications to authenticated;

-- The email queue is written only by server functions.
revoke insert, update, delete on public.outbound_emails from authenticated, anon;

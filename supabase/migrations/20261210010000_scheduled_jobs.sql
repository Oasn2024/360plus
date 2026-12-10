-- Scheduled jobs. The 5-minute email job calls the dispatch-notifications edge function with a
-- random secret kept in Vault; the function checks it with check_cron_secret(), so no service key
-- is stored anywhere but Supabase itself.
create extension if not exists pg_cron;
create extension if not exists pg_net;

create or replace function public.check_cron_secret(s text) returns boolean
language sql stable security definer set search_path = public, vault as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'cron_secret' and decrypted_secret = s)
$$;
revoke execute on function public.check_cron_secret(text) from public, anon, authenticated;
grant execute on function public.check_cron_secret(text) to service_role;

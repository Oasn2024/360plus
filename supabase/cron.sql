-- Run once in the Supabase SQL editor after the migration (Database > Extensions: enable pg_cron and pg_net).
-- Replace the two placeholders first. The service role key lives in Vault, not in this file.

select vault.create_secret('https://YOUR-PROJECT-REF.supabase.co', 'project_url');
select vault.create_secret('YOUR-SERVICE-ROLE-KEY', 'service_role_key');

-- 06:00 UTC daily: document expiry notices, archive projects closed 30+ days, close forgotten check-outs
select cron.schedule('360-daily', '0 6 * * *', $$ select public.daily_maintenance() $$);

-- hourly: Friday noon report reminder and Saturday overdue notice, in each project's local time
select cron.schedule('360-weekly-reminders', '0 * * * *', $$ select public.weekly_report_reminders() $$);

-- every 5 minutes: send pending notifications by push and email
select cron.schedule('360-dispatch', '*/5 * * * *', $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/dispatch-notifications',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key')),
    body := '{}'::jsonb)
$$);

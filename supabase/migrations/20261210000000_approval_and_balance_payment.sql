-- Project approval documents, client representative, completion report emails and
-- the 30-day balance payment window with reminders on day 14 and day 29.

-- ---------------------------------------------------------------- projects
alter table public.projects
  add column client_rep_name text,
  add column client_rep_email text,
  add column approval_doc_path text;   -- client-signed approval document, in the project-docs bucket

-- Required for every new project. NOT VALID leaves any older rows alone.
alter table public.projects add constraint projects_approval_doc_required
  check (approval_doc_path is not null and length(trim(approval_doc_path)) > 0) not valid;
alter table public.projects add constraint projects_client_rep_email_required
  check (client_rep_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$') not valid;
alter table public.projects add constraint projects_value_positive
  check (value > 0) not valid;

grant select (client_rep_name, client_rep_email, approval_doc_path) on public.projects to authenticated;

-- ---------------------------------------------------------------- client reports: balance payment
alter table public.client_reports
  add column pdf_path text,             -- generated completion report, in the project-docs bucket
  add column balance_due numeric(16, 2) check (balance_due is null or balance_due >= 0),
  add column issued_at timestamptz,     -- completion report emailed to the client rep
  add column payment_due_on date,       -- issued_at + 30 days
  add column balance_paid_at timestamptz,
  add column balance_paid_by uuid references public.profiles;

-- ---------------------------------------------------------------- outbound email queue
-- Emails to addresses that may not have an account (client representative), with admins cc'd.
-- Sent by the dispatch-notifications edge function.
create table public.outbound_emails (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  ref_id uuid,
  to_email text not null,
  cc text[] not null default '{}',
  subject text not null,
  body text not null,
  attachment_bucket text,
  attachment_path text,
  attachment_name text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  error text
);
create unique index outbound_emails_once on public.outbound_emails (kind, ref_id);
create index outbound_emails_pending on public.outbound_emails (created_at) where sent_at is null;
alter table public.outbound_emails enable row level security;
create policy outbound_emails_admin_read on public.outbound_emails for select using (is_admin());

create or replace function public.admin_emails() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(email order by created_at), '{}') from profiles where role = 'admin' and email is not null
$$;

-- Issue the completion report: store the PDF, start the 30-day payment window and email the
-- client representative with every Admin cc'd.
create or replace function public.issue_completion_report(report uuid, p_pdf_path text, p_balance numeric) returns void
language plpgsql security definer set search_path = public as $$
declare r client_reports; pr projects;
begin
  perform require(has_perm('reports'), 'No permission to issue reports');
  select * into r from client_reports where id = report for update;
  perform require(r.id is not null and r.kind = 'completion', 'Not a completion report');
  perform require(r.issued_at is null, 'Completion report already issued');
  perform require(coalesce(length(trim(p_pdf_path)), 0) > 0, 'Completion report PDF missing');
  perform require(p_balance is not null and p_balance >= 0, 'Enter the balance due');
  select * into pr from projects where id = r.project_id;
  perform require(pr.client_rep_email is not null, 'Add the client representative email to the project first');

  update client_reports set pdf_path = p_pdf_path, balance_due = p_balance, issued_at = now(),
    payment_due_on = current_date + 30 where id = report;

  insert into outbound_emails (kind, ref_id, to_email, cc, subject, body, attachment_bucket, attachment_path, attachment_name)
  values ('completion_report', report, pr.client_rep_email,
    array(select e from unnest(admin_emails()) e where lower(e) <> lower(pr.client_rep_email)),
    'Project completion report: ' || pr.name,
    'Dear ' || coalesce(pr.client_rep_name, pr.client_name) || ',' || E'\n\n' ||
    'Work on ' || pr.name || ' (' || pr.address || ') is complete. The project completion report is attached.' || E'\n\n' ||
    'Balance due: ' || pr.currency || ' ' || to_char(p_balance, 'FM999,999,999,990.00') || E'\n' ||
    'Payment due by: ' || to_char(current_date + 30, 'DD Mon YYYY') || ' (30 days)' || E'\n\n' ||
    'Please also sign the Job Completion Form in the 360+ client portal using access code ' || pr.client_code || '.' || E'\n\n' ||
    '— Gohit 360',
    'project-docs', p_pdf_path, 'Completion report - ' || pr.name || '.pdf')
  on conflict do nothing;
end $$;

-- Admin records that the client has paid the balance. Stops reminders.
create or replace function public.record_balance_paid(report uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(has_perm('payments'), 'No permission to record payments');
  update client_reports set balance_paid_at = now(), balance_paid_by = auth.uid()
  where id = report and issued_at is not null and balance_paid_at is null;
  perform require(found, 'Report is not issued or the balance is already recorded as paid');
end $$;

-- Day 14 and day 29 reminders for unpaid balances. Called from daily_maintenance().
create or replace function public.balance_payment_reminders() returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into outbound_emails (kind, ref_id, to_email, cc, subject, body, attachment_bucket, attachment_path, attachment_name)
  select 'balance_reminder_' || d.day, r.id, p.client_rep_email,
    array(select e from unnest(admin_emails()) e where lower(e) <> lower(p.client_rep_email)),
    case when d.day = 29 then 'Final reminder: balance due tomorrow for ' else 'Payment reminder: balance due for ' end || p.name,
    'Dear ' || coalesce(p.client_rep_name, p.client_name) || ',' || E'\n\n' ||
    'This is a reminder that the balance of ' || p.currency || ' ' || to_char(r.balance_due, 'FM999,999,999,990.00') ||
    ' for ' || p.name || ' is due on ' || to_char(r.payment_due_on, 'DD Mon YYYY') ||
    case when d.day = 29 then ' (tomorrow).' else ' (' || (r.payment_due_on - current_date) || ' days from today).' end || E'\n\n' ||
    'The completion report is attached again for your records. If you have already paid, thank you, and please ignore this email.' || E'\n\n' ||
    '— Gohit 360',
    'project-docs', r.pdf_path, 'Completion report - ' || p.name || '.pdf'
  from client_reports r
  join projects p on p.id = r.project_id
  cross join (values (14), (29)) d(day)
  where r.issued_at is not null and r.balance_paid_at is null and p.client_rep_email is not null
    and current_date = r.issued_at::date + d.day
  on conflict do nothing;
end $$;

create or replace function public.daily_maintenance() returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, kind, title, body, ref_id)
  select v.user_id, 'doc_expiring',
         case when d.expires_on < current_date then d.name || ' has expired'
              else d.name || ' expires in ' || (d.expires_on - current_date) || ' days' end,
         case when d.expires_on < current_date then 'Site check-in is blocked until you upload a valid replacement.'
              else 'Upload the renewal before ' || to_char(d.expires_on, 'DD Mon YYYY') || '.' end,
         d.id
  from vendor_documents d join vendors v on v.id = d.vendor_id
  where v.user_id is not null and d.status = 'approved'
    and (d.expires_on - current_date) in (30, 14, 7, 0, -1)
  on conflict do nothing;

  insert into notifications (user_id, kind, title, body, ref_id)
  select a.id, 'doc_expiring_admin', v.company || ': ' || d.name || ' expires ' || to_char(d.expires_on, 'DD Mon'),
         'Vendor document expiry.', d.id
  from vendor_documents d join vendors v on v.id = d.vendor_id
  cross join profiles a
  where a.role = 'admin' and (a.is_super_admin or coalesce((a.perms ->> 'vendors')::boolean, false))
    and d.status = 'approved' and (d.expires_on - current_date) in (14, 0)
  on conflict do nothing;

  perform balance_payment_reminders();

  update projects set status = 'archived' where status = 'closed' and closed_at <= now() - interval '30 days';

  update site_visits set check_out_at = check_in_at + interval '12 hours', auto_closed = true
  where check_out_at is null and check_in_at < now() - interval '14 hours';
end $$;

revoke execute on function public.admin_emails(), public.balance_payment_reminders(), public.daily_maintenance()
  from public, anon, authenticated;
revoke execute on function public.issue_completion_report(uuid, text, numeric), public.record_balance_paid(uuid) from public, anon;
grant execute on function public.issue_completion_report(uuid, text, numeric), public.record_balance_paid(uuid) to authenticated;

-- ---------------------------------------------------------------- storage: project documents
-- {project_id}/approval-...  (client-signed approval, uploaded at project creation)
-- {project_id}/completion-...pdf  (generated completion report)
insert into storage.buckets (id, name, public) values ('project-docs', 'project-docs', false)
on conflict (id) do nothing;

create policy "project docs: admins upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'project-docs' and (has_perm('projects') or has_perm('reports')));
create policy "project docs: admin or client reads" on storage.objects for select to authenticated
  using (bucket_id = 'project-docs' and (is_admin() or client_can_see(((storage.foldername(name))[1])::uuid)));

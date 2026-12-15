-- Weekly report review, and client reports sent in two steps (Dec 15).
--
-- Weekly reports: Admins with report access can edit or delete a contractor's weekly report, and
-- approve or reject it with a comment that says why. The contractor is notified with the comment.
-- A rejected report can be fixed and sent again by the contractor; Admins are told when it is.
-- Contractors can attach site photos to a weekly report.
--
-- Client reports: compiling makes a draft that only Admins see. "Send to client" shares it and
-- notifies the client. For a completion report, "Generate PDF" stores the PDF and balance first,
-- so it can be checked, and "Send to client" emails it with every Admin copied.

-- ---------------------------------------------------------------- weekly reports
alter table public.weekly_reports
  add column status text not null default 'submitted' check (status in ('submitted', 'approved', 'rejected')),
  add column review_comment text,
  add column reviewed_by uuid references public.profiles on delete set null,
  add column reviewed_at timestamptz,
  add column edited_by uuid references public.profiles on delete set null,
  add column edited_at timestamptz,
  add column resubmitted_at timestamptz;

-- Photos of a weekly report live in the site-photos bucket under {project_id}/{vendor_id}/.
create or replace function public.photos_in_folder(paths text[], pid uuid, vid uuid) returns boolean
language sql immutable as $$
  select coalesce(cardinality(paths), 0) <= 12
     and not exists (select 1 from unnest(coalesce(paths, '{}')) p
                     where p not like pid::text || '/' || vid::text || '/%' or p like '%..%')
$$;

-- Contractors insert new reports only as "submitted", with photos from their own folder.
drop policy weekly_insert on public.weekly_reports;
create policy weekly_insert on public.weekly_reports for insert with check (
  vendor_id = my_vendor_id()
  and status = 'submitted' and review_comment is null and reviewed_at is null and reviewed_by is null
  and edited_at is null and edited_by is null and resubmitted_at is null
  and photos_in_folder(photo_paths, project_id, vendor_id)
  and exists (select 1 from project_vendors pv join projects p on p.id = pv.project_id
              where pv.project_id = weekly_reports.project_id and pv.vendor_id = weekly_reports.vendor_id
                and pv.stage = 'mobilized' and p.status = 'active'));

-- Approve or reject, always with a comment the contractor can act on. Can be changed later.
create or replace function public.review_weekly_report(report uuid, approve boolean, p_comment text) returns void
language plpgsql security definer set search_path = public as $$
declare w weekly_reports; pname text;
begin
  perform require(has_perm('reports'), 'No permission to review weekly reports');
  perform require(approve is not null, 'Choose approve or reject');
  perform require(coalesce(length(trim(p_comment)), 0) > 0,
    case when approve then 'Write a comment on why you approve this report'
         else 'Write a comment on why you reject this report, so the contractor knows what to fix' end);
  select * into w from weekly_reports where id = report for update;
  perform require(w.id is not null, 'Weekly report not found');
  update weekly_reports set status = case when approve then 'approved' else 'rejected' end,
    review_comment = trim(p_comment), reviewed_by = auth.uid(), reviewed_at = now()
  where id = report;
  select name into pname from projects where id = w.project_id;
  perform notify((select user_id from vendors where id = w.vendor_id),
    case when approve then 'weekly_report_approved' else 'weekly_report_rejected' end,
    case when approve then 'Weekly report approved' else 'Weekly report rejected: please fix and resend' end,
    'Your report for ' || pname || ', week ending ' || to_char(w.week_ending, 'DD Mon YYYY') || ', was '
      || case when approve then 'approved' else 'rejected' end || '. Comment from Gohit 360: ' || trim(p_comment),
    report);
end $$;

-- Admin edits a report's content. Photos can be removed (not added), so p_photos must be a subset.
create or replace function public.admin_update_weekly_report(report uuid, p_percent integer, p_work_done text,
  p_issues text, p_next_week text, p_photos text[]) returns void
language plpgsql security definer set search_path = public as $$
declare w weekly_reports;
begin
  perform require(has_perm('reports'), 'No permission to edit weekly reports');
  select * into w from weekly_reports where id = report for update;
  perform require(w.id is not null, 'Weekly report not found');
  perform require(p_percent between 0 and 100, 'Percent complete must be between 0 and 100');
  perform require(coalesce(length(trim(p_work_done)), 0) > 0, 'Work done cannot be empty');
  perform require(coalesce(p_photos, '{}') <@ w.photo_paths, 'Photos can only be removed here');
  update weekly_reports set percent_complete = p_percent, work_done = trim(p_work_done),
    issues = nullif(trim(p_issues), ''), next_week = nullif(trim(p_next_week), ''),
    photo_paths = coalesce(p_photos, '{}'), edited_by = auth.uid(), edited_at = now()
  where id = report;
end $$;

-- Admin deletes a report. The contractor is told, and can then submit that week again.
create or replace function public.delete_weekly_report(report uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare w weekly_reports; pname text;
begin
  perform require(has_perm('reports'), 'No permission to delete weekly reports');
  select * into w from weekly_reports where id = report for update;
  perform require(w.id is not null, 'Weekly report not found');
  select name into pname from projects where id = w.project_id;
  delete from weekly_reports where id = report;
  perform notify((select user_id from vendors where id = w.vendor_id), 'weekly_report_deleted',
    'Weekly report removed',
    'Gohit 360 removed your report for ' || pname || ', week ending ' || to_char(w.week_ending, 'DD Mon YYYY') || '.'
      || coalesce(' Reason: ' || nullif(trim(p_reason), ''), '') || ' You can submit it again.',
    w.project_id);
end $$;

-- Contractor fixes a rejected report and sends it again for review.
create or replace function public.resubmit_weekly_report(report uuid, p_percent integer, p_work_done text,
  p_issues text, p_next_week text, p_photos text[]) returns void
language plpgsql security definer set search_path = public as $$
declare w weekly_reports; pname text; company text;
begin
  select * into w from weekly_reports where id = report for update;
  perform require(w.id is not null and w.vendor_id = my_vendor_id(), 'Weekly report not found');
  perform require(w.status = 'rejected', 'Only a rejected report can be sent again');
  perform require(exists (select 1 from project_vendors pv join projects p on p.id = pv.project_id
    where pv.project_id = w.project_id and pv.vendor_id = w.vendor_id and pv.stage = 'mobilized' and p.status = 'active'),
    'This project is not open for reports');
  perform require(p_percent between 0 and 100, 'Percent complete must be between 0 and 100');
  perform require(coalesce(length(trim(p_work_done)), 0) > 0, 'Describe the work done');
  perform require(photos_in_folder(p_photos, w.project_id, w.vendor_id), 'Photos must be uploaded from this portal (12 at most)');
  update weekly_reports set percent_complete = p_percent, work_done = trim(p_work_done),
    issues = nullif(trim(p_issues), ''), next_week = nullif(trim(p_next_week), ''),
    photo_paths = coalesce(p_photos, '{}'), status = 'submitted', resubmitted_at = now()
  where id = report;
  select p.name, v.company into pname, company from projects p, vendors v where p.id = w.project_id and v.id = w.vendor_id;
  perform notify_admins('reports', 'weekly_report_resubmitted', 'Weekly report sent again',
    company || ' fixed and resent the report for ' || pname || ', week ending ' || to_char(w.week_ending, 'DD Mon YYYY') || '.',
    report);
end $$;

-- Admin activity log entries for weekly report reviews, edits and deletions.
create or replace function public.log_weekly_report_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare r weekly_reports := coalesce(new, old); who text; pname text; company text; s text;
begin
  if pg_trigger_depth() > 1 or not is_admin() then return null; end if;
  -- Rows removed because their project was deleted: the deletion itself is the entry.
  if tg_op = 'DELETE' and not exists (select 1 from projects where id = r.project_id) then return null; end if;
  select p.name, v.company into pname, company from projects p, vendors v where p.id = r.project_id and v.id = r.vendor_id;
  s := case
    when tg_op = 'DELETE' then 'Deleted weekly report of ' || coalesce(company, 'a contractor')
    when old.status is distinct from new.status or old.review_comment is distinct from new.review_comment then
      case new.status when 'approved' then 'Approved' else 'Rejected' end || ' weekly report of ' || coalesce(company, 'a contractor')
      || ': ' || coalesce(new.review_comment, '')
    else 'Edited weekly report of ' || coalesce(company, 'a contractor') end
    || ' (week ending ' || to_char(r.week_ending, 'DD Mon YYYY') || ')';
  select coalesce(nullif(trim(full_name), ''), email) into who from profiles where id = auth.uid();
  insert into admin_activity (actor_id, actor_name, project_id, project_name, entity, entity_id, action, summary)
  values (auth.uid(), who, r.project_id, pname, 'weekly_reports', r.id::text, lower(tg_op), s);
  return null;
end $$;
create trigger weekly_reports_activity after update or delete on public.weekly_reports
  for each row execute function public.log_weekly_report_activity();

-- Client reports are compiled from each contractor's latest report that was not rejected.
-- Compiling makes a draft: the client is not notified and cannot see it until it is sent.
create or replace function public.compile_client_report(pid uuid, p_kind report_kind, p_summary text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare pct int; names text[]; auto_summary text; r_id uuid;
begin
  perform require(has_perm('reports'), 'No permission to compile reports');
  perform require(exists (select 1 from projects where id = pid and status = 'active'), 'Project is not active');
  with latest as (
    select distinct on (w.vendor_id) w.vendor_id, w.percent_complete, w.work_done
    from weekly_reports w where w.project_id = pid and w.status <> 'rejected'
    order by w.vendor_id, w.week_ending desc, w.submitted_at desc)
  select round(avg(l.percent_complete))::int, array_agg(v.company order by v.company),
         string_agg(v.company || ': ' || l.work_done, E'\n' order by v.company)
    into pct, names, auto_summary
  from latest l join vendors v on v.id = l.vendor_id;
  perform require(pct is not null, 'No weekly reports to compile yet');
  insert into client_reports (project_id, kind, percent_complete, summary, contractors, assigned_by)
  values (pid, p_kind, case when p_kind = 'completion' then 100 else pct end,
          coalesce(nullif(trim(p_summary), ''), auto_summary), names, auth.uid())
  returning id into r_id;
  return r_id;
end $$;

-- ---------------------------------------------------------------- client reports: two steps
alter table public.client_reports add column shared_at timestamptz;
update public.client_reports set shared_at = assigned_at;   -- reports before today were shared on compile

drop policy reports_select on public.client_reports;
create policy reports_select on public.client_reports for select
  using (is_admin() or (shared_at is not null and client_can_see(project_id)));

-- Step 1 for a completion report: keep the generated PDF and balance, without emailing anyone.
-- Can be repeated until the report is sent.
create or replace function public.save_completion_pdf(report uuid, p_pdf_path text, p_balance numeric) returns void
language plpgsql security definer set search_path = public as $$
declare r client_reports;
begin
  perform require(has_perm('reports'), 'No permission to generate reports');
  select * into r from client_reports where id = report for update;
  perform require(r.id is not null and r.kind = 'completion', 'Not a completion report');
  perform require(r.issued_at is null, 'Completion report already sent');
  perform require(p_pdf_path like r.project_id::text || '/%', 'Completion report PDF missing');
  perform require(p_balance is not null and p_balance >= 0, 'Enter the balance due');
  update client_reports set pdf_path = p_pdf_path, balance_due = p_balance where id = report;
end $$;

-- Issuing a completion report also shares it with the client.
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
    payment_due_on = current_date + 30, shared_at = coalesce(shared_at, now()) where id = report;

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

  insert into notifications (user_id, kind, title, body, ref_id)
  select pc.user_id, 'report_assigned', 'Completion report ready to sign', 'A report for your project is ready to view.', report
  from project_clients pc where pc.project_id = r.project_id
  on conflict do nothing;
end $$;

-- Step 2: send to the client. A completion report needs its PDF generated first and is emailed.
create or replace function public.send_client_report(report uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r client_reports;
begin
  perform require(has_perm('reports'), 'No permission to send reports');
  select * into r from client_reports where id = report for update;
  perform require(r.id is not null, 'Report not found');
  perform require(r.shared_at is null, 'Already sent to the client');
  if r.kind = 'completion' then
    perform require(r.pdf_path is not null and r.balance_due is not null, 'Generate the completion report PDF first');
    perform issue_completion_report(report, r.pdf_path, r.balance_due);
  else
    perform require(exists (select 1 from projects where id = r.project_id and status = 'active'), 'Project is not active');
    update client_reports set shared_at = now() where id = report;
    insert into notifications (user_id, kind, title, body, ref_id)
    select pc.user_id, 'report_assigned', 'New progress report', 'A report for your project is ready to view.', report
    from project_clients pc where pc.project_id = r.project_id
    on conflict do nothing;
  end if;
end $$;

-- A draft that was never sent can be discarded.
create or replace function public.discard_client_report(report uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(has_perm('reports'), 'No permission to discard reports');
  delete from client_reports where id = report and shared_at is null and issued_at is null;
  perform require(found, 'Only a report not yet sent to the client can be discarded');
end $$;

-- Clients can only sign a completion report that was sent to them.
create or replace function public.sign_jcf(report uuid, p_signer text, p_signature_path text) returns void
language plpgsql security definer set search_path = public as $$
declare r client_reports;
begin
  select * into r from client_reports where id = report for update;
  perform require(r.id is not null and r.shared_at is not null and client_can_see(r.project_id), 'Report not found');
  perform require(r.kind = 'completion', 'Only a completion report can be signed');
  perform require(r.jcf_signed_at is null, 'Already signed');
  perform require(coalesce(length(trim(p_signer)), 0) > 0 and p_signature_path is not null, 'Name and signature required');
  update client_reports set jcf_signed_at = now(), jcf_signer_name = trim(p_signer),
    jcf_signature_path = p_signature_path, jcf_signed_by = auth.uid() where id = report;
  update projects set status = 'closed', closed_at = now(), qr_active = false where id = r.project_id;
  update site_visits set check_out_at = now(), auto_closed = true where project_id = r.project_id and check_out_at is null;
  perform notify_admins('payments', 'jcf_signed', 'JCF signed: approve payment',
    (select name from projects where id = r.project_id) || ' is closed and waiting for payment approval.', report);
end $$;

-- ---------------------------------------------------------------- privileges
revoke execute on function public.review_weekly_report(uuid, boolean, text),
  public.admin_update_weekly_report(uuid, integer, text, text, text, text[]),
  public.delete_weekly_report(uuid, text),
  public.resubmit_weekly_report(uuid, integer, text, text, text, text[]),
  public.save_completion_pdf(uuid, text, numeric), public.send_client_report(uuid),
  public.discard_client_report(uuid), public.photos_in_folder(text[], uuid, uuid)
  from public, anon;
grant execute on function public.review_weekly_report(uuid, boolean, text),
  public.admin_update_weekly_report(uuid, integer, text, text, text, text[]),
  public.delete_weekly_report(uuid, text),
  public.resubmit_weekly_report(uuid, integer, text, text, text, text[]),
  public.save_completion_pdf(uuid, text, numeric), public.send_client_report(uuid),
  public.discard_client_report(uuid), public.photos_in_folder(text[], uuid, uuid)
  to authenticated;
revoke execute on function public.log_weekly_report_activity() from public, anon, authenticated;

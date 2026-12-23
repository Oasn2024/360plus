-- Local test of the migration against plain Postgres with a minimal stand-in for Supabase's auth and storage schemas.
-- Run: psql -v ON_ERROR_STOP=1 -f stub.sql -f ../migrations/*.sql -f test.sql
\set QUIET on
\pset format unaligned
\pset tuples_only on

create or replace function pg_temp.as_user(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(uid::text, ''), false);
  execute 'set role authenticated';
end $$;

create or replace function pg_temp.expect_error(q text, msg text) returns text language plpgsql as $$
begin
  execute q;
  raise exception 'EXPECTED ERROR "%" but query succeeded: %', msg, q;
exception when others then
  if sqlerrm not like '%' || msg || '%' then raise exception 'Wrong error for %: got "%"', q, sqlerrm; end if;
  return 'ok: ' || msg;
end $$;

-- users: super admin, admin with no perms, vendor, client
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-000000000001', 'tola@gohit360.example', now()),
  ('00000000-0000-0000-0000-000000000002', 'dayo@gohit360.example', now()),
  ('00000000-0000-0000-0000-000000000004', 'client@adeyemi.example', now());
update public.profiles set role = 'admin', is_super_admin = true where id = '00000000-0000-0000-0000-000000000001';
update public.profiles set role = 'admin' where id = '00000000-0000-0000-0000-000000000002';

-- super admin creates project
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$insert into public.projects (name, address, client_name, value, work_order_approved_on, client_rep_email)
  values ('X', 'Y', 'Z', 100, current_date, 'rep@adeyemi.example')$q$, 'projects_approval_doc_required');
select pg_temp.expect_error($q$insert into public.projects (name, address, client_name, value, work_order_approved_on, client_rep_email, approval_doc_path)
  values ('X', 'Y', 'Z', 0, current_date, 'rep@adeyemi.example', 'a/approval.pdf')$q$, 'projects_value_positive');
insert into public.projects (id, name, address, client_name, value, currency, work_order_approved_on, site_lat, site_lng,
  client_rep_name, client_rep_email, approval_doc_path)
values ('10000000-0000-0000-0000-000000000001', 'Lekki Office Block', '14 Admiralty Way', 'Adeyemi Holdings', 1250000, 'USD', current_date, 6.4413, 3.4722,
  'Bisi Adeyemi', 'rep@adeyemi.example', '10000000-0000-0000-0000-000000000001/approval.pdf');
select 'project created, code ' || client_code from public.projects;
select 'invite ' || (public.invite_vendor('10000000-0000-0000-0000-000000000001', 'Volt Line', 'ops@voltline.example', 'electrical') is not null);
reset role;

-- admin without perms is blocked
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.invite_vendor('10000000-0000-0000-0000-000000000001','X','x@x.example','hvac')$q$, 'No permission');
select pg_temp.expect_error($q$select public.set_admin_perms('00000000-0000-0000-0000-000000000002','{"vendors":true}')$q$, 'Super Admin only');
reset role;

-- vendor signs up with the invited email -> linked automatically
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-000000000003', 'OPS@voltline.example', now());
select 'vendor role: ' || role from public.profiles where id = '00000000-0000-0000-0000-000000000003';

select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error('select qr_token from public.projects', 'permission denied');
select 'vendor sees projects: ' || count(*) from public.projects;
select pg_temp.expect_error('select public.submit_vendor_profile()', 'Add your mobile number');
select pg_temp.expect_error($$select public.set_my_phone('0803 555')$$, 'country code');
select public.set_my_phone('+234 (803) 555-0142');
select 'vendor phone: ' || phone from public.profiles where id = '00000000-0000-0000-0000-000000000003';
insert into public.vendor_documents (vendor_id, kind, name, file_path, expires_on)
values (public.my_vendor_id(), 'certification', 'Electrical licence', 'x/cert.pdf', current_date + 200),
       (public.my_vendor_id(), 'government_id', 'NIN', 'x/nin.jpg', current_date + 900);
select pg_temp.expect_error('select public.submit_vendor_profile()', 'two valid government IDs');
insert into public.vendor_documents (vendor_id, kind, name, file_path, expires_on)
values (public.my_vendor_id(), 'government_id', 'Passport', 'x/pp.jpg', current_date + 1500);
select pg_temp.expect_error('select public.submit_vendor_profile()', 'utility bill');
insert into public.vendor_documents (vendor_id, kind, name, file_path, matches_ids)
values (public.my_vendor_id(), 'utility_bill', 'PHCN bill', 'x/bill.pdf', true);
select public.submit_vendor_profile();
select 'vendor status: ' || status from public.vendors;
select pg_temp.expect_error($q$select public.submit_boq((select id from public.project_vendors), 180000, null)$q$, 'not approved');
reset role;

-- admin approves; vendor submits BOQ; admin approves BOQ; vendor signs; admin mobilizes
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.review_vendor((select id from public.vendors), true);
select 'notifications for super admin: ' || count(*) from public.notifications;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select public.submit_boq((select id from public.project_vendors), 180000, null);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.review_boq((select id from public.project_vendors), true);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($q$select public.check_in((select qr_token from public.projects limit 1), 6.4413, 3.4722)$q$, 'permission denied');
select pg_temp.expect_error($q$select public.sign_contract((select id from public.project_vendors), 'Musa Bello', 'x/sig.png')$q$, 'not sent your contract');
select pg_temp.expect_error($q$select public.assign_contract((select id from public.project_vendors), 'Terms', 'a/b/c.pdf')$q$, 'No permission');
reset role;
-- admin generates and assigns the contract
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$select public.assign_contract((select id from public.project_vendors), 'Terms', 'wrong/path.pdf')$q$, 'Upload the contract file');
select public.assign_contract((select id from public.project_vendors), 'Scope: electrical works. Price: USD 180,000.',
  '10000000-0000-0000-0000-000000000001/' || (select id from public.project_vendors) || '/contract.pdf');
reset role;
select 'contract assigned notice: ' || count(*) from public.notifications where kind = 'contract_assigned';
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'vendor reads terms: ' || contract_terms from public.project_vendors;
select public.sign_contract((select id from public.project_vendors), 'Musa Bello', '00000000-0000-0000-0000-000000000003/sig.png');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.issue_mobilization((select id from public.project_vendors), 'Start Monday 7:30 am.');
select 'stage: ' || stage from public.project_vendors;
reset role;

-- check-in rules: wrong place, success, double check-in, check-out
create temp table qr as select qr_token, client_code from public.projects;
grant select on qr to authenticated, service_role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.60, 3.35)', 'not at the site');
select 'checked in: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null);
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'already checked in');
select 'checked out: ' || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'Conduit on level 3', '{}') is not null);
insert into public.weekly_reports (project_id, vendor_id, week_ending, percent_complete, work_done)
values ('10000000-0000-0000-0000-000000000001', public.my_vendor_id(), public.current_week_ending('10000000-0000-0000-0000-000000000001'), 100, 'All wiring complete');
reset role;

-- weekly report review: reject needs a comment, contractor fixes and resends, admin edits, approves, deletes
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($q$insert into public.weekly_reports (project_id, vendor_id, week_ending, percent_complete, work_done, status)
  values ('10000000-0000-0000-0000-000000000001', public.my_vendor_id(), current_date - 70, 10, 'x', 'approved')$q$, 'row-level security');
select pg_temp.expect_error($q$insert into public.weekly_reports (project_id, vendor_id, week_ending, percent_complete, work_done, photo_paths)
  values ('10000000-0000-0000-0000-000000000001', public.my_vendor_id(), current_date - 70, 10, 'x', '{other/folder/a.jpg}')$q$, 'row-level security');
select pg_temp.expect_error($q$select public.review_weekly_report((select id from public.weekly_reports), true, 'ok')$q$, 'No permission');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.review_weekly_report((select id from public.weekly_reports), false, 'Bad')$q$, 'No permission');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$select public.review_weekly_report((select id from public.weekly_reports), false, '  ')$q$, 'why you reject');
select public.review_weekly_report((select id from public.weekly_reports), false, 'Add photos of the panel');
select 'weekly after reject: ' || status || ' / ' || review_comment from public.weekly_reports;
reset role;
select 'vendor told of rejection: ' || count(*) from public.notifications
  where kind = 'weekly_report_rejected' and body like '%Add photos of the panel%' and user_id = '00000000-0000-0000-0000-000000000003';
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($q$select public.resubmit_weekly_report((select id from public.weekly_reports), 100, 'All wiring complete', null, null, '{elsewhere/x.jpg}')$q$, 'Photos must be uploaded');
select public.resubmit_weekly_report((select id from public.weekly_reports), 100, 'All wiring complete', null, null,
  array['10000000-0000-0000-0000-000000000001/' || public.my_vendor_id() || '/w1.jpg', '10000000-0000-0000-0000-000000000001/' || public.my_vendor_id() || '/w2.jpg']);
select pg_temp.expect_error($q$select public.resubmit_weekly_report((select id from public.weekly_reports), 100, 'x', null, null, '{}')$q$, 'Only a rejected report');
select 'vendor sees status: ' || status || ', photos ' || cardinality(photo_paths) from public.weekly_reports;
reset role;
select 'admins told of resend: ' || count(*) from public.notifications where kind = 'weekly_report_resubmitted';
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$select public.admin_update_weekly_report((select id from public.weekly_reports), 100, 'x', null, null, '{new/photo.jpg}')$q$, 'only be removed');
select public.admin_update_weekly_report((select id from public.weekly_reports), 100, ' All wiring complete ', ' ', 'Snag list',
  (select photo_paths[1:1] from public.weekly_reports));
select public.review_weekly_report((select id from public.weekly_reports), true, 'Good work, matches site visit');
select 'weekly after edit+approve: ' || status || ', ' || work_done || ', issues ' || coalesce(issues, 'none') || ', next ' || next_week
  || ', photos ' || cardinality(photo_paths) || ', edited ' || (edited_at is not null) from public.weekly_reports;
reset role;
insert into public.weekly_reports (project_id, vendor_id, week_ending, percent_complete, work_done)
  select '10000000-0000-0000-0000-000000000001', vendor_id, week_ending - 7, 40, 'Old week' from public.weekly_reports;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.delete_weekly_report((select id from public.weekly_reports where work_done = 'Old week'), 'Duplicate');
select 'weekly reports left: ' || count(*) from public.weekly_reports;
select 'weekly activity: ' || string_agg(summary, ' | ' order by id) from public.admin_activity where entity = 'weekly_reports';
reset role;
select 'vendor told of deletion: ' || count(*) from public.notifications where kind = 'weekly_report_deleted' and body like '%Reason: Duplicate%';

-- expired document blocks check-in
update public.vendor_documents set expires_on = current_date - 1 where name = 'Electrical licence';
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'expired');
reset role;
update public.vendor_documents set expires_on = current_date + 200 where name = 'Electrical licence';

-- an expired document with a valid approved replacement no longer blocks check-in
update public.vendor_documents set expires_on = current_date - 1 where name = 'Electrical licence';
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
insert into public.vendor_documents (vendor_id, kind, name, file_path, expires_on)
values (public.my_vendor_id(), 'certification', 'Electrical licence 2027', 'x/cert2.pdf', current_date + 365);
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'expired');
reset role;
select 'admins told about renewal: ' || count(*) from public.notifications where kind = 'doc_uploaded';
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.review_document((select id from public.vendor_documents where name = 'Electrical licence 2027'), true)$q$, 'No permission');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$select public.review_document((select id from public.vendor_documents where name = 'Electrical licence 2027'), false, ' ')$q$, 'Give a reason');
select public.review_document((select id from public.vendor_documents where name = 'Electrical licence 2027'), false, 'Photo is blurry');
reset role;
select 'vendor told of rejection: ' || count(*) from public.notifications where kind = 'doc_rejected' and user_id = '00000000-0000-0000-0000-000000000003';
select 'vendor still approved: ' || status from public.vendors;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'vendor sees reason: ' || review_note from public.vendor_documents where name = 'Electrical licence 2027';
delete from public.vendor_documents where name = 'Electrical licence 2027';
select 'rejected file removed: ' || not exists (select 1 from public.vendor_documents where name = 'Electrical licence 2027');
delete from public.vendor_documents where name = 'NIN';
select 'approved file kept: ' || exists (select 1 from public.vendor_documents where name = 'NIN');
insert into public.vendor_documents (vendor_id, kind, name, file_path, expires_on)
values (public.my_vendor_id(), 'certification', 'Electrical licence 2027b', 'x/cert3.pdf', current_date + 365);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.review_document((select id from public.vendor_documents where name = 'Electrical licence 2027b'), true);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'check-in with replacement: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null);
select 'checked out: ' || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'Panels', '{}') is not null);

-- contractor adds a team member, who signs up and checks in alongside the contractor
select pg_temp.expect_error($q$select public.add_team_member('Ade', 'not-an-email')$q$, 'valid email');
select pg_temp.expect_error($q$select public.add_team_member('Ade', 'ops@voltline.example')$q$, 'contractor company account');
select pg_temp.expect_error($q$select public.add_team_member('Ade', 'tola@gohit360.example')$q$, 'cannot join');
select pg_temp.expect_error($q$select public.add_team_member('Ade', 'ade@voltline.example', '0803')$q$, 'country code');
select 'member ' || (public.add_team_member('Ade Okafor', 'Ade@voltline.example', '+234 803 000 1111', 'Foreman') is not null);
select pg_temp.expect_error($q$select public.add_team_member('Ade', 'ade@voltline.example')$q$, 'already on a contractor team');
select pg_temp.expect_error($q$insert into public.vendor_team_members (vendor_id, full_name, email) values (public.my_vendor_id(), 'x', 'x@x.example')$q$, 'permission denied');
select 'check-in owner: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null);
reset role;
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-000000000006', 'ade@voltline.example', now());
select 'member role: ' || role from public.profiles where id = '00000000-0000-0000-0000-000000000006';
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select 'member has no vendor account: ' || (public.my_vendor_id() is null);
select 'member sees: ' || string_agg(company || ' / ' || coalesce(project_name, '-'), ', ') from public.my_crew_info();
select 'member sees docs: ' || count(*) from public.vendor_documents;
select 'member sees assignments: ' || count(*) from public.project_vendors;
select pg_temp.expect_error($q$select public.add_team_member('Bola', 'bola@voltline.example')$q$, 'Contractors only');
select 'member checked in: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null);
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'already checked in');
select 'member sees own visit: ' || count(*) from public.site_visits;
select 'member checked out: ' || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'Cable pulled', '{}') is not null);
reset role;
select 'owner still on site: ' || count(*) from public.site_visits where check_out_at is null and team_member_id is null;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'owner out: ' || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'Done', '{}') is not null);
select public.remove_team_member((select id from public.vendor_team_members));
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000006');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'Vendors only');
reset role;

-- admins remove a vendor from a project
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
create temp table extra as select public.invite_vendor('10000000-0000-0000-0000-000000000001', 'Cool Air', 'hello@coolair.example', 'hvac') as a;
reset role;

-- an invited contractor can check in before finishing onboarding, but only on site and on their own projects
grant insert on storage.objects to authenticated;  -- as on Supabase; the row-level policies still apply
insert into auth.users (id, email, email_confirmed_at) values
  ('00000000-0000-0000-0000-0000000000a1', 'hello@coolair.example', now()),
  ('00000000-0000-0000-0000-0000000000a2', 'crew@coolair.example', now());
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select 'cool air status: ' || status from public.vendors;
select pg_temp.expect_error('select public.check_in(gen_random_uuid(), 6.4414, 3.4723)', 'not active');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.60, 3.35)', 'not at the site');
select 'invited checked in: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null);
insert into storage.objects (bucket_id, name) values ('site-photos', '10000000-0000-0000-0000-000000000001/' || public.my_vendor_id() || '/early.jpg');
select 'invited checked out: ' || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'Site survey', '{}') is not null);
-- their crew still waits for mobilization
select 'crew added: ' || (public.add_team_member('Crew One', 'crew@coolair.example') is not null);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'company is not mobilized');
reset role;
-- waiting for review, returned: still allowed. Approved without valid documents: blocked.
update public.vendors set status = 'submitted' where company = 'Cool Air';
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select 'submitted in/out: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null) || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'x', '{}') is not null);
reset role;
update public.vendors set status = 'rejected' where company = 'Cool Air';
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select 'returned in/out: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null) || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'x', '{}') is not null);
reset role;
update public.vendors set status = 'approved' where company = 'Cool Air';
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'expired');
reset role;
update public.vendors set status = 'invited' where company = 'Cool Air';
-- someone who was never invited stays out
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'Vendors only');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.remove_vendor_from_project((select a from extra), 'x')$q$, 'No permission');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$select public.remove_vendor_from_project((select a from extra), '')$q$, 'Give a reason');
select public.remove_vendor_from_project((select a from extra), 'Duplicate invite');
select pg_temp.expect_error($q$select public.remove_vendor_from_project((select a from extra), 'again')$q$, 'not on the project');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'not assigned to this project');
reset role;
select 'vendors on project: ' || string_agg(v.company, ', ') from public.project_vendors pv join public.vendors v on v.id = pv.vendor_id;
select 'removal logged: ' || summary from public.admin_activity where summary like 'Removed%';
delete from public.vendors where company = 'Cool Air';  -- keep later single-vendor checks simple

-- payments: admins record, Super Admin approves or denies, only approved ones count as spent
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.record_payment('10000000-0000-0000-0000-000000000001', 'contractor',
  '00000000-0000-0000-0000-0000000000ff', null, 'Mobilization', 'Advance', 1000, current_date)$q$, 'assigned to this project');
select pg_temp.expect_error($q$select public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous',
  null, ' ', 'Materials', 'Cement', 1000, current_date)$q$, 'Enter who was paid');
select pg_temp.expect_error($q$select public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous',
  null, 'Dangote', 'Materials', 'Cement', 0, current_date)$q$, 'above zero');
select pg_temp.expect_error($q$insert into public.project_payments (project_id, category, payee, stage, description, amount, paid_on, status)
  values ('10000000-0000-0000-0000-000000000001', 'miscellaneous', 'x', 'x', 'x', 1, current_date, 'approved')$q$, 'permission denied');
select pg_temp.expect_error($q$select public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous',
  null, 'Dangote', 'Materials', 'Cement', 1000, current_date)$q$, 'Attach the receipt');
select pg_temp.expect_error($q$select public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous',
  null, 'Dangote', 'Materials', 'Cement', 1000, current_date, null, '10000000-0000-0000-0000-000000000001/payments/r.pdf')$q$, 'Enter the total shown');
select pg_temp.expect_error($q$select public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous',
  null, 'Dangote', 'Materials', 'Cement', 1000, current_date, null, '10000000-0000-0000-0000-000000000001/payments/r.pdf', 1000.01)$q$, 'must be exactly the same');
select pg_temp.expect_error($q$select public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous',
  null, 'Dangote', 'Materials', 'Cement', 1000, current_date, null, 'other/payments/r.pdf', 1000)$q$, 'Upload the receipt again');
select 'pay1 ' || (public.record_payment('10000000-0000-0000-0000-000000000001', 'contractor', (select id from public.vendors),
  null, 'Mobilization', '40% advance on BOQ', 72000, current_date, 'TRF-001', '10000000-0000-0000-0000-000000000001/payments/r1.pdf', 72000) is not null);
select 'pay2 ' || (public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous', null,
  'Dangote Cement', 'Materials', '200 bags of cement', 8000.50, current_date - 3, null, '10000000-0000-0000-0000-000000000001/payments/r2.pdf', 8000.50) is not null);
select 'pay3 ' || (public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous', null,
  'Site security', 'Miscellaneous', 'Night guard, wrong amount', 999, current_date, null, '10000000-0000-0000-0000-000000000001/payments/r3.pdf', 999) is not null);
select pg_temp.expect_error($q$select public.review_payment((select id from public.project_payments where stage = 'Mobilization'), true)$q$, 'Super Admin only');
select public.withdraw_payment((select id from public.project_payments where payee = 'Site security'));
select 'payee from vendor: ' || payee from public.project_payments where category = 'contractor';
reset role;
select 'super admin told of pending payments: ' || count(*) from public.notifications
  where user_id = '00000000-0000-0000-0000-000000000001' and kind = 'payment_pending';
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'vendor sees payments: ' || count(*) from public.project_payments;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.review_payment((select id from public.project_payments where stage = 'Mobilization'), true);
select pg_temp.expect_error($q$select public.review_payment((select id from public.project_payments where stage = 'Materials'), false)$q$, 'reason for denying');
select public.review_payment((select id from public.project_payments where stage = 'Materials'), false, 'No receipt');
select pg_temp.expect_error($q$select public.review_payment((select id from public.project_payments where stage = 'Materials'), true)$q$, 'already handled');
select public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous', null,
  'Lagos State permits', 'Miscellaneous', 'Building permit', 3500, current_date, null, '10000000-0000-0000-0000-000000000001/payments/r4.pdf', 3500);
select 'super admin auto-approved: ' || status from public.project_payments where payee = 'Lagos State permits';
reset role;
-- a payment recorded before receipts were required: blocked from approval until a matching receipt is attached
insert into public.project_payments (project_id, category, payee, stage, description, amount, paid_on, status, recorded_by)
values ('10000000-0000-0000-0000-000000000001', 'miscellaneous', 'Old diesel', 'Miscellaneous', 'Generator diesel', 1200, current_date, 'pending',
  '00000000-0000-0000-0000-000000000002');
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$select public.review_payment((select id from public.project_payments where payee = 'Old diesel'), true)$q$, 'cannot be approved until a receipt');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.attach_payment_receipt((select id from public.project_payments where payee = 'Old diesel'),
  '10000000-0000-0000-0000-000000000001/payments/d.pdf', 1100)$q$, 'must be exactly the same');
select pg_temp.expect_error($q$select public.attach_payment_receipt((select id from public.project_payments where payee = 'Old diesel'), null, 1200)$q$, 'Attach the receipt');
select public.attach_payment_receipt((select id from public.project_payments where payee = 'Old diesel'),
  '10000000-0000-0000-0000-000000000001/payments/d.pdf', 1200);
select pg_temp.expect_error($q$select public.attach_payment_receipt((select id from public.project_payments where payee = 'Site security'),
  '10000000-0000-0000-0000-000000000001/payments/x.pdf', 999)$q$, 'waiting for approval or already approved');
select public.attach_payment_receipt((select id from public.project_payments where payee = 'Lagos State permits'), null, 3500);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.review_payment((select id from public.project_payments where payee = 'Old diesel'), true);
select 'old payment approved after receipt: ' || status || ' ' || receipt_amount from public.project_payments where payee = 'Old diesel';
reset role;
select 'payments: ' || string_agg(stage || '=' || status, ', ' order by recorded_at) from public.project_payments;
select 'spent ' || sum(amount) filter (where status = 'approved') || ', remaining ' || (1250000 - sum(amount) filter (where status = 'approved'))
  from public.project_payments;
select 'recorder told: ' || string_agg(kind, ',' order by kind) from public.notifications
  where user_id = '00000000-0000-0000-0000-000000000002' and kind like 'payment_%';

-- project finance: capital, interest, projected costs, profit. Admin only.
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'bank_loan', ' ', 500000, 18, 24)$q$, 'Enter the bank');
select pg_temp.expect_error($q$select public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'individual_loan', 'Mr Bello', 100000, 10)$q$, 'repayment period');
select pg_temp.expect_error($q$select public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'company_cash', null, 0)$q$, 'above zero');
select pg_temp.expect_error($q$insert into public.project_capital (project_id, source, amount) values ('10000000-0000-0000-0000-000000000001', 'other', 1)$q$, 'permission denied');
select pg_temp.expect_error($q$select public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'bank_loan', 'Zenith Bank', 500000, 18, 24)$q$, 'Attach the receipt for this loan');
select pg_temp.expect_error($q$select public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'bank_loan', 'Zenith Bank', 500000, 18, 24, null, null,
  '10000000-0000-0000-0000-000000000001/capital/z.pdf', 50000)$q$, 'must be exactly the same');
select 'cap1 ' || (public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'bank_loan', 'Zenith Bank', 500000, 18, 24, current_date, null, '10000000-0000-0000-0000-000000000001/capital/z.pdf', 500000) is not null);
select 'cap2 ' || (public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'individual_loan', 'Mr Bello', 100000, 10, 12, null, null, '10000000-0000-0000-0000-000000000001/capital/b.pdf', 100000) is not null);
select 'cap3 ' || (public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'company_cash', null, 200000, 12, null, null, null, '10000000-0000-0000-0000-000000000001/capital/c.pdf', 200000) is not null);
select public.save_capital((select id from public.project_capital where lender = 'Mr Bello'), '10000000-0000-0000-0000-000000000001',
  'individual_loan', 'Mr Bello', 120000, 10, 12, null, 'Raised after review', null, 120000);
select pg_temp.expect_error($q$select public.save_capital((select id from public.project_capital where lender = 'Mr Bello'), '10000000-0000-0000-0000-000000000001',
  'individual_loan', 'Mr Bello', 130000, 10, 12, null, null, null, 120000)$q$, 'must be exactly the same');
select 'company cash interest rate: ' || interest_rate from public.project_capital where source = 'company_cash';
select public.save_finance_plan('10000000-0000-0000-0000-000000000001', 50000, 300000, 20000, 10000, 'Initial plan');
select public.save_finance_plan('10000000-0000-0000-0000-000000000001', 60000, 300000, 20000, 10000, 'Revised');
select public.set_payment_cost_type((select id from public.project_payments where payee = 'Lagos State permits'), 'admin');
select pg_temp.expect_error($q$select public.set_payment_cost_type((select id from public.project_payments where payee = 'Lagos State permits'), 'fun')$q$, 'Choose labor');
-- value 1,250,000; approved: 72,000 contractor (labor), 3,500 permit (admin); interest 180,000 + 12,000
select 'finance: ' || capital || ' capital, ' || interest || ' interest, ' || spent || ' spent, ' || projected_cost || ' projected cost, '
  || profit || ' profit, ' || projected_profit || ' projected profit'
  from public.project_finance_summary() where project_id = '10000000-0000-0000-0000-000000000001';
select public.delete_capital((select id from public.project_capital where source = 'company_cash'));
select 'capital entries: ' || count(*) from public.project_capital;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'vendor sees finance: ' || (select count(*) from public.project_capital) || '/' || (select count(*) from public.project_finance)
  || '/' || (select count(*) from public.project_finance_summary());
select pg_temp.expect_error($q$select public.save_capital(null, '10000000-0000-0000-0000-000000000001', 'company_cash', null, 5)$q$, 'Admin only');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'client sees finance: ' || (select count(*) from public.project_capital) || '/' || (select count(*) from public.project_finance_summary());
reset role;

-- admin activity log: Super Admin only, records Admin actions with a readable summary
select 'activity: ' || string_agg(coalesce(actor_name, '?') || ' | ' || coalesce(project_name, '-') || ' | ' || summary, E'\n' order by id)
  from public.admin_activity;
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select 'admin sees activity rows: ' || count(*) from public.admin_activity;
select pg_temp.expect_error($q$delete from public.admin_activity$q$, 'permission denied');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'vendor actions logged: ' || count(*) from public.admin_activity;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select 'super admin sees activity rows: ' || (count(*) > 10) from public.admin_activity;
update public.projects set name = 'Lekki Office Block A', checkin_radius_m = 300 where id = '10000000-0000-0000-0000-000000000001';
update public.projects set name = 'Lekki Office Block' where id = '10000000-0000-0000-0000-000000000001';
select 'edit logged: ' || summary || ' ' || (changes ? 'checkin_radius_m') from public.admin_activity where changes ? 'name' order by id limit 1;
select public.regenerate_qr('10000000-0000-0000-0000-000000000001') is not null;
select 'qr regen logged: ' || exists (select 1 from public.admin_activity where summary = 'Regenerated site QR code');
reset role;

-- client redeems code, admin compiles completion report, client signs JCF -> project closes
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'client before redeem sees: ' || count(*) from public.projects;
select 'redeemed: ' || (public.redeem_client_code((select lower(client_code) from qr)) is not null);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select pg_temp.expect_error($q$select public.redeem_client_code('GH-NOPE')$q$, 'No active project');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'client sees projects: ' || count(*) from public.projects;
select 'client sees vendors table rows: ' || count(*) from public.vendors;
reset role;
-- compiled reports are drafts until sent; drafts can be discarded
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select 'draft compiled: ' || (public.compile_client_report('10000000-0000-0000-0000-000000000001', 'progress') is not null);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'client sees drafts: ' || count(*) from public.client_reports;
reset role;
select 'client notified of draft: ' || count(*) from public.notifications where kind = 'report_assigned';
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.send_client_report((select id from public.client_reports));
select pg_temp.expect_error('select public.send_client_report((select id from public.client_reports))', 'Already sent');
select pg_temp.expect_error('select public.discard_client_report((select id from public.client_reports))', 'not yet sent');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'client sees sent report: ' || count(*) from public.client_reports;
reset role;
select 'client notified once: ' || count(*) from public.notifications where kind = 'report_assigned';
delete from public.client_reports;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select 'report compiled: ' || (public.compile_client_report('10000000-0000-0000-0000-000000000001', 'completion') is not null);
select 'report pct: ' || percent_complete || ', contractors: ' || array_to_string(contractors, ', ') from public.client_reports;
select pg_temp.expect_error('select public.send_client_report((select id from public.client_reports))', 'Generate the completion report PDF first');
select public.save_completion_pdf((select id from public.client_reports), '10000000-0000-0000-0000-000000000001/completion-draft.pdf', 1);
select public.save_completion_pdf((select id from public.client_reports), '10000000-0000-0000-0000-000000000001/completion.pdf', 250000);
select pg_temp.expect_error($q$select public.save_completion_pdf((select id from public.client_reports), 'other/x.pdf', 1)$q$, 'PDF missing');
select 'emails before send: ' || count(*) from public.outbound_emails;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'client sees unsent completion: ' || count(*) from public.client_reports;
select pg_temp.expect_error($q$select public.sign_jcf('00000000-0000-0000-0000-0000000000aa', 'x', 'y')$q$, 'Report not found');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.send_client_report((select id from public.client_reports));
select 'sent: balance ' || balance_due || ', shared ' || (shared_at is not null) || ', issued ' || (issued_at is not null) from public.client_reports;
select pg_temp.expect_error($q$select public.issue_completion_report((select id from public.client_reports), 'x.pdf', 1)$q$, 'already issued');

select pg_temp.expect_error($q$select public.issue_completion_report((select id from public.client_reports), 'x.pdf', 1)$q$, 'already issued');
reset role;
select 'completion email to ' || to_email || ' cc ' || array_to_string(cc, ',') || ' attach ' || attachment_path from public.outbound_emails;
select 'due in days: ' || (payment_due_on - current_date) from public.client_reports;
-- day 14 and day 29 reminders, each once
update public.client_reports set issued_at = now() - interval '14 days';
select public.balance_payment_reminders(); select public.balance_payment_reminders();
update public.client_reports set issued_at = now() - interval '29 days';
select public.balance_payment_reminders();
update public.client_reports set issued_at = now() - interval '20 days';
select public.balance_payment_reminders();
select 'emails queued: ' || string_agg(kind, ',' order by kind) from public.outbound_emails;
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select pg_temp.expect_error('select public.record_balance_paid((select id from public.client_reports))', 'No permission');
select 'client sees outbound emails: ' || count(*) from public.outbound_emails;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.record_balance_paid((select id from public.client_reports));
reset role;
update public.client_reports set issued_at = now() - interval '29 days';
delete from public.outbound_emails where kind = 'balance_reminder_29';
select public.balance_payment_reminders();
select 'reminders after paid: ' || count(*) from public.outbound_emails where kind = 'balance_reminder_29';
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'contractors: ' || string_agg(company, ', ') from public.project_contractors('10000000-0000-0000-0000-000000000001');
select public.sign_jcf((select id from public.client_reports), 'A. Adeyemi', '00000000-0000-0000-0000-000000000004/jcf.png');
select 'project after JCF: ' || status || ', qr_active=' || qr_active from public.projects;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select 'vendor sees closed project: ' || count(*) from public.projects;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.approve_payment((select id from public.client_reports));
select public.set_admin_perms('00000000-0000-0000-0000-000000000002', '{"vendors": true}');
reset role;

-- 30 days later: archived, client loses access
update public.projects set closed_at = now() - interval '31 days';
select public.daily_maintenance();
select pg_temp.as_user('00000000-0000-0000-0000-000000000004');
select 'client sees after 30 days: ' || count(*) from public.projects;
reset role;
select 'final status: ' || status from public.projects;
-- pre-approved admin becomes Admin on first sign-in
insert into public.admin_invites (email) values ('new.admin@gohit360.example');
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-000000000009', 'New.Admin@gohit360.example', now());
select 'invited admin: ' || role || ' payments=' || (perms->>'payments') from public.profiles where id = '00000000-0000-0000-0000-000000000009';

-- a client representative can have many projects: same email attaches to the same client
select pg_temp.as_user('00000000-0000-0000-0000-000000000009');
insert into public.projects (id, name, address, client_name, value, work_order_approved_on, client_rep_email, approval_doc_path)
values ('10000000-0000-0000-0000-000000000002', 'Ikoyi Annex', '3 Bourdillon Rd', 'Adeyemi Holdings', 50000, current_date,
  ' REP@Adeyemi.example ', '10000000-0000-0000-0000-000000000002/approval.pdf');
select 'same client: ' || (count(distinct client_id) = 1 and count(*) = 2) || ', clients=' || (select count(*) from public.clients)
  from public.projects;
select 'rep name carried over: ' || client_rep_name || ', email=' || client_rep_email from public.projects where id = '10000000-0000-0000-0000-000000000002';
select pg_temp.expect_error($q$insert into public.clients (name, rep_email) values ('X', 'x@x.example')$q$, 'permission denied');
reset role;

-- the representative signs in and sees every active project of their client without a code
insert into auth.users (id, email, email_confirmed_at) values ('00000000-0000-0000-0000-000000000005', 'Rep@adeyemi.example', now());
select pg_temp.as_user('00000000-0000-0000-0000-000000000009');
insert into public.projects (id, name, address, client_name, value, work_order_approved_on, client_rep_email, approval_doc_path)
values ('10000000-0000-0000-0000-000000000003', 'Ajah Warehouse', '9 Lekki-Epe Expy', 'Adeyemi Holdings', 75000, current_date,
  'rep@adeyemi.example', '10000000-0000-0000-0000-000000000003/approval.pdf');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000005');
select 'rep sees: ' || string_agg(name, ', ' order by name) from public.projects;
select pg_temp.expect_error($q$select public.delete_project('10000000-0000-0000-0000-000000000002')$q$, 'No permission');
reset role;

-- deleting projects
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.delete_project('10000000-0000-0000-0000-000000000002')$q$, 'No permission');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000009');
select pg_temp.expect_error($q$delete from public.projects where id = '10000000-0000-0000-0000-000000000002'$q$, 'permission denied');
select public.delete_project('10000000-0000-0000-0000-000000000002', 'Created twice');
select 'deleted without vendors: ' || not exists (select 1 from public.projects where id = '10000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.delete_project('10000000-0000-0000-0000-000000000001')$q$, 'active contractors or vendors');
select pg_temp.expect_error($q$select public.request_project_deletion('10000000-0000-0000-0000-000000000001', ' ')$q$, 'Give a reason');
select 'request ' || (public.request_project_deletion('10000000-0000-0000-0000-000000000001', 'Duplicate of Ikoyi job') is not null);
select pg_temp.expect_error($q$select public.request_project_deletion('10000000-0000-0000-0000-000000000001', 'again')$q$, 'already waiting');
select pg_temp.expect_error($q$select public.review_project_deletion((select id from public.project_deletions where status = 'pending'), true)$q$, 'Super Admin only');
reset role;
select 'super admin notified: ' || count(*) from public.notifications
  where user_id = '00000000-0000-0000-0000-000000000001' and kind = 'project_deletion_request';
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select public.review_project_deletion((select id from public.project_deletions where status = 'pending'), true, 'ok');
reset role;
select 'deleted after approval: ' || (not exists (select 1 from public.projects where id = '10000000-0000-0000-0000-000000000001'))
  || ', vendor assignments left: ' || (select count(*) from public.project_vendors where project_id = '10000000-0000-0000-0000-000000000001');
select 'requester told: ' || count(*) from public.notifications
  where user_id = '00000000-0000-0000-0000-000000000009' and kind = 'project_deletion_approved';
select 'deletion log: ' || string_agg(project_name || '=' || status, ', ' order by requested_at) from public.project_deletions;
select 'client kept: ' || count(*) from public.clients;

select 'activity after deletions: ' || string_agg(coalesce(project_name, '-') || ' | ' || summary, E'\n' order by id)
  from public.admin_activity where id > (select max(id) - 8 from public.admin_activity);

-- ---------------------------------------------------------------- staff access codes
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
insert into public.projects (id, name, address, client_name, value, currency, work_order_approved_on, site_lat, site_lng,
  client_rep_name, client_rep_email, approval_doc_path)
values ('10000000-0000-0000-0000-0000000000a1', 'Staff Test Site', '1 Marina', 'Adeyemi Holdings', 5000, 'USD', current_date, 6.45, 3.39,
  'Bisi Adeyemi', 'rep@adeyemi.example', '10000000-0000-0000-0000-0000000000a1/approval.pdf');
create temp table staff_code as select public.create_staff_member('Kemi Bello', 'Site engineer', '+2348035550000') as r;
grant select on staff_code to authenticated, service_role;
select 'staff code format ok: ' || ((r ->> 'code') ~ '^GH-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$') from staff_code;
select pg_temp.expect_error('select code_hash from public.staff_members', 'permission denied');
select pg_temp.expect_error($q$select public.create_staff_member(' ')$q$, 'Enter the staff');
reset role;
select 'activity: ' || summary from public.admin_activity where entity = 'staff_members';

-- vendors and clients cannot make codes or call the sign-in function
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($q$select public.create_staff_member('X')$q$, 'Only Admins');
select pg_temp.expect_error($q$select public.staff_code_sign_in('x', '1.2.3.4')$q$, 'permission denied');
select 'vendor sees staff projects: ' || count(*) from public.staff_projects();
reset role;

-- sign-in as the edge function (service role) would
set role service_role;
select 'wrong code: ' || (public.staff_code_sign_in('GH-0000-0000-0000', '1.2.3.4') ->> 'error');
select 'typed loosely ok: ' || (public.staff_code_sign_in(lower(replace(r ->> 'code', '-', ' ')), '1.2.3.4') ->> 'ok') from staff_code;
select public.staff_code_sign_in('nope' || g, '9.9.9.9') from generate_series(1, 8) g \g /dev/null
select 'lockout: ' || (public.staff_code_sign_in(r ->> 'code', '9.9.9.9') ->> 'error') from staff_code;
select 'other address still ok: ' || (public.staff_code_sign_in(r ->> 'code', '5.5.5.5') ->> 'ok') from staff_code;
reset role;
-- the edge function makes the sign-in account, then links it
insert into auth.users (id, email, email_confirmed_at)
select '00000000-0000-0000-0000-0000000000f1', 'staff-' || (r ->> 'id') || '@staff.360plus.invalid', now() from staff_code;
set role service_role;
select pg_temp.expect_error($q$select public.link_staff_user((select (r ->> 'id')::uuid from staff_code), '00000000-0000-0000-0000-000000000004')$q$, 'Not a staff sign-in account');
select public.link_staff_user((r ->> 'id')::uuid, '00000000-0000-0000-0000-0000000000f1') from staff_code;
reset role;
select 'staff role: ' || role || ', ' || full_name from public.profiles where id = '00000000-0000-0000-0000-0000000000f1';

-- staff work on active projects
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select 'staff projects: ' || string_agg(name, ', ') from public.staff_projects();
select 'staff sees no project rows directly: ' || count(*) from public.projects;
select pg_temp.expect_error($q$select public.staff_check_in(gen_random_uuid(), 6.45, 3.39)$q$, 'not active');
select pg_temp.expect_error($q$select public.staff_check_in((select qr_token from public.projects limit 1), 6.45, 3.39)$q$, 'permission denied');
reset role;
create temp table staff_qr as select qr_token from public.projects where id = '10000000-0000-0000-0000-0000000000a1';
grant select on staff_qr to authenticated, service_role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.expect_error($q$select public.staff_check_in((select qr_token from staff_qr), 7.5, 3.39)$q$, 'not at the site');
select 'checked in: ' || (public.staff_check_in((select qr_token from staff_qr), 6.4501, 3.3901) is not null);
select 'scan status: ' || (public.staff_scan_status((select qr_token from staff_qr)) ->> 'checked_in_here');
select pg_temp.expect_error($q$select public.staff_check_in((select qr_token from staff_qr), 6.45, 3.39)$q$, 'already checked in');
select pg_temp.expect_error($q$select public.staff_check_out((select qr_token from staff_qr), null, null, 'Laid blocks', array['other/x.jpg'])$q$, 'Upload the photos again');
select 'checked out: ' || (public.staff_check_out((select qr_token from staff_qr), null, null, 'Laid blocks',
  array['10000000-0000-0000-0000-0000000000a1/' || public.my_staff_id() || '/a.jpg']) is not null);
insert into public.staff_reports (project_id, staff_id, kind, summary, findings)
values ('10000000-0000-0000-0000-0000000000a1', public.my_staff_id(), 'initial_inspection', 'Site is clear', 'Soft soil at north corner');
insert into public.staff_inventory (project_id, staff_id, movement, item, quantity, unit)
values ('10000000-0000-0000-0000-0000000000a1', public.my_staff_id(), 'received', 'Cement', 40, 'bags');
select pg_temp.expect_error($q$insert into public.staff_receipts (project_id, staff_id, payee, amount, spent_on, description, receipt_path, receipt_amount)
  values ('10000000-0000-0000-0000-0000000000a1', public.my_staff_id(), 'Dangote depot', 2500, current_date, 'Cement',
  '10000000-0000-0000-0000-0000000000a1/' || public.my_staff_id() || '/r.pdf', 2400)$q$, 'staff_receipts_total_matches');
select pg_temp.expect_error($q$insert into public.staff_receipts (project_id, staff_id, payee, amount, spent_on, description, receipt_path)
  values ('10000000-0000-0000-0000-0000000000a1', public.my_staff_id(), 'Dangote depot', 2500, current_date, 'Cement',
  '10000000-0000-0000-0000-0000000000a1/' || public.my_staff_id() || '/r.pdf')$q$, 'staff_receipts_total_matches');
insert into public.staff_receipts (project_id, staff_id, payee, amount, spent_on, description, receipt_path, receipt_amount)
values ('10000000-0000-0000-0000-0000000000a1', public.my_staff_id(), 'Dangote depot', 2500, current_date, 'Cement',
  '10000000-0000-0000-0000-0000000000a1/' || public.my_staff_id() || '/r.pdf', 2500);
select pg_temp.expect_error($q$insert into public.staff_receipts (project_id, staff_id, payee, amount, spent_on, description, receipt_path)
  values ('10000000-0000-0000-0000-0000000000a1', public.my_staff_id(), 'X', 1, current_date, 'X', 'elsewhere/r.pdf')$q$, 'row-level security');
select pg_temp.expect_error($q$insert into public.staff_reports (project_id, staff_id, kind, summary, submitted_at)
  values ('10000000-0000-0000-0000-0000000000a1', public.my_staff_id(), 'site_report', 'x', now() - interval '9 days')$q$, 'permission denied');
select pg_temp.expect_error($q$update public.staff_reports set summary = 'changed'$q$, 'permission denied');
select 'staff entries: ' || (select count(*) from public.staff_reports) || ' report, ' || (select count(*) from public.staff_inventory)
  || ' inventory, ' || (select count(*) from public.staff_receipts) || ' receipt';
reset role;

-- a vendor cannot write staff entries
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error($q$insert into public.staff_reports (project_id, staff_id, kind, summary)
  values ('10000000-0000-0000-0000-0000000000a1', (select id from public.staff_members limit 1), 'site_report', 'x')$q$, 'row-level security');
select 'vendor sees staff reports: ' || count(*) from public.staff_reports;
reset role;

-- admin sees everything, then revokes: access stops at once
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select 'admin sees staff entries: ' || (select count(*) from public.staff_visits) + (select count(*) from public.staff_reports)
  + (select count(*) from public.staff_inventory) + (select count(*) from public.staff_receipts);
select public.revoke_staff_code((r ->> 'id')::uuid) from staff_code;
select pg_temp.expect_error($q$select public.revoke_staff_code((select (r ->> 'id')::uuid from staff_code))$q$, 'already revoked');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select 'revoked staff projects: ' || count(*) from public.staff_projects();
select 'revoked staff sees own reports: ' || count(*) from public.staff_reports;
select pg_temp.expect_error($q$select public.staff_check_in((select qr_token from staff_qr), 6.45, 3.39)$q$, 'Gohit staff only');
reset role;
set role service_role;
select 'old code after revoke: ' || (public.staff_code_sign_in(r ->> 'code', '6.6.6.6') ->> 'error') from staff_code;
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
create temp table staff_code2 as select public.reset_staff_code((r ->> 'id')::uuid) as code from staff_code;
grant select on staff_code2 to service_role;
reset role;
set role service_role;
select 'new code works: ' || (public.staff_code_sign_in(code, '6.6.6.6') ->> 'ok') from staff_code2;
select 'old code dead: ' || (public.staff_code_sign_in(r ->> 'code', '6.6.6.7') ->> 'ok') from staff_code;
reset role;
select 'staff activity: ' || string_agg(summary, '; ' order by id) from public.admin_activity where entity = 'staff_members';

-- site logs per person: Admins read every staff and vendor visit with names; others at most their own
insert into public.vendors (id, company, trade, email) values ('20000000-0000-0000-0000-0000000000b1', 'Other Co', 'other', 'other@other.example');
insert into public.site_visits (project_id, vendor_id, check_out_at)
  select '10000000-0000-0000-0000-0000000000a1', id, now() from public.vendors where id = '20000000-0000-0000-0000-0000000000b1' or user_id = '00000000-0000-0000-0000-000000000003';
create function pg_temp.logs_seen(uid uuid, want_vendor int, want_staff int) returns text language plpgsql as $$
declare v int; s int;
begin
  perform pg_temp.as_user(uid);
  select count(*) into v from public.site_visits x join public.vendors on vendors.id = x.vendor_id where project_id = '10000000-0000-0000-0000-0000000000a1';
  select count(*) into s from public.staff_visits x join public.staff_members m on m.id = x.staff_id where project_id = '10000000-0000-0000-0000-0000000000a1';
  reset role;
  if (v, s) is distinct from (want_vendor, want_staff) then raise exception 'site logs for %: saw % vendor, % staff visits', uid, v, s; end if;
  return 'ok: site logs ' || v || ' vendor, ' || s || ' staff';
end $$;
select pg_temp.logs_seen('00000000-0000-0000-0000-000000000002', 2, 1);  -- Admin without extra permissions
select pg_temp.logs_seen('00000000-0000-0000-0000-000000000003', 1, 0);  -- vendor: own company only
select pg_temp.logs_seen('00000000-0000-0000-0000-0000000000f1', 0, 1);  -- staff: own only
select pg_temp.logs_seen('00000000-0000-0000-0000-000000000005', 0, 0);  -- client: none

select 'ALL TESTS PASSED';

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
grant select on qr to authenticated;
select pg_temp.as_user('00000000-0000-0000-0000-000000000003');
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.60, 3.35)', 'not at the site');
select 'checked in: ' || (public.check_in((select qr_token from qr), 6.4414, 3.4723) is not null);
select pg_temp.expect_error('select public.check_in((select qr_token from qr), 6.4414, 3.4723)', 'already checked in');
select 'checked out: ' || (public.check_out((select qr_token from qr), 6.4414, 3.4723, 'Conduit on level 3', '{}') is not null);
insert into public.weekly_reports (project_id, vendor_id, week_ending, percent_complete, work_done)
values ('10000000-0000-0000-0000-000000000001', public.my_vendor_id(), public.current_week_ending('10000000-0000-0000-0000-000000000001'), 100, 'All wiring complete');
reset role;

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
select pg_temp.as_user('00000000-0000-0000-0000-000000000002');
select pg_temp.expect_error($q$select public.remove_vendor_from_project((select a from extra), 'x')$q$, 'No permission');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select pg_temp.expect_error($q$select public.remove_vendor_from_project((select a from extra), '')$q$, 'Give a reason');
select public.remove_vendor_from_project((select a from extra), 'Duplicate invite');
select pg_temp.expect_error($q$select public.remove_vendor_from_project((select a from extra), 'again')$q$, 'not on the project');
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
select 'pay1 ' || (public.record_payment('10000000-0000-0000-0000-000000000001', 'contractor', (select id from public.vendors),
  null, 'Mobilization', '40% advance on BOQ', 72000, current_date, 'TRF-001') is not null);
select 'pay2 ' || (public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous', null,
  'Dangote Cement', 'Materials', '200 bags of cement', 8000.50, current_date - 3) is not null);
select 'pay3 ' || (public.record_payment('10000000-0000-0000-0000-000000000001', 'miscellaneous', null,
  'Site security', 'Miscellaneous', 'Night guard, wrong amount', 999, current_date) is not null);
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
  'Lagos State permits', 'Miscellaneous', 'Building permit', 3500, current_date);
select 'super admin auto-approved: ' || status from public.project_payments where payee = 'Lagos State permits';
reset role;
select 'payments: ' || string_agg(stage || '=' || status, ', ' order by recorded_at) from public.project_payments;
select 'spent ' || sum(amount) filter (where status = 'approved') || ', remaining ' || (1250000 - sum(amount) filter (where status = 'approved'))
  from public.project_payments;
select 'recorder told: ' || string_agg(kind, ',' order by kind) from public.notifications
  where user_id = '00000000-0000-0000-0000-000000000002' and kind like 'payment_%';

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
select pg_temp.as_user('00000000-0000-0000-0000-000000000001');
select 'report compiled: ' || (public.compile_client_report('10000000-0000-0000-0000-000000000001', 'completion') is not null);
select 'report pct: ' || percent_complete || ', contractors: ' || array_to_string(contractors, ', ') from public.client_reports;
select public.issue_completion_report((select id from public.client_reports), '10000000-0000-0000-0000-000000000001/completion.pdf', 250000);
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
select 'ALL TESTS PASSED';

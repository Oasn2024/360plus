-- 360+ (Gohit 360) — initial schema
-- Roles: admin (1 super admin + admins with granted permissions), vendor, client.
-- Every table has row-level security. State changes that carry rules go through
-- SECURITY DEFINER functions so the rules live in the database, not the apps.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- types
create type public.app_role as enum ('admin', 'vendor', 'client');
create type public.currency_code as enum ('USD', 'NGN');
create type public.project_status as enum ('active', 'closed', 'archived');
create type public.vendor_trade as enum ('electrical', 'hvac', 'civil_construction', 'welding', 'product_supplier', 'other');
create type public.vendor_status as enum ('invited', 'submitted', 'approved', 'rejected');
create type public.assignment_stage as enum ('boq_due', 'boq_review', 'contract_to_sign', 'awaiting_mobilization', 'mobilized');
create type public.document_kind as enum ('certification', 'government_id', 'utility_bill');
create type public.document_status as enum ('pending', 'approved', 'rejected');
create type public.report_kind as enum ('progress', 'completion');

-- Projects at or above this value (USD or NGN) require a utility bill from vendors.
create or replace function public.high_value_threshold() returns numeric
language sql immutable as $$ select 900000::numeric $$;

-- ---------------------------------------------------------------- tables
create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  role public.app_role not null default 'client',
  full_name text,
  email text,
  phone text,
  phone_verified_at timestamptz,
  is_super_admin boolean not null default false,
  -- Admin permissions granted by the Super Admin. The Super Admin has all of them.
  perms jsonb not null default '{"projects": false, "vendors": false, "reports": false, "payments": false}',
  created_at timestamptz not null default now()
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  address text not null check (length(trim(address)) > 0),
  client_name text not null,
  client_code text not null unique
    default ('GH-' || upper(substr(encode(gen_random_bytes(4), 'hex'), 1, 6))),
  value numeric(16, 2) not null check (value >= 0),
  currency public.currency_code not null default 'USD',
  timezone text not null default 'Africa/Lagos',      -- client local time, used for report deadlines
  site_lat double precision,
  site_lng double precision,
  checkin_radius_m integer not null default 500,
  work_order_ref text,
  work_order_approved_on date not null,                -- a project starts only after the client approves the work order
  status public.project_status not null default 'active',
  qr_token uuid not null default gen_random_uuid(),    -- encoded in the printed site QR code
  qr_active boolean not null default true,
  created_by uuid references public.profiles,
  created_at timestamptz not null default now(),
  closed_at timestamptz
);

create table public.project_clients (
  project_id uuid not null references public.projects on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  redeemed_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create table public.vendors (
  id uuid primary key default gen_random_uuid(),
  company text not null,
  trade public.vendor_trade not null,
  email text not null,
  user_id uuid unique references public.profiles on delete set null,
  status public.vendor_status not null default 'invited',
  review_note text,
  submitted_at timestamptz,
  approved_at timestamptz,
  approved_by uuid references public.profiles,
  created_by uuid references public.profiles,
  created_at timestamptz not null default now()
);
create unique index vendors_email_key on public.vendors (lower(email));

create table public.project_vendors (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  vendor_id uuid not null references public.vendors on delete cascade,
  stage public.assignment_stage not null default 'boq_due',
  contract_file_path text,              -- initial contract documents, visible once the vendor is approved
  boq_amount numeric(16, 2),
  boq_file_path text,
  boq_submitted_at timestamptz,
  boq_approved_at timestamptz,
  boq_approved_by uuid references public.profiles,
  review_note text,
  contract_signed_at timestamptz,
  signer_name text,
  signature_path text,
  mobilization_plan text,
  mobilized_at timestamptz,
  created_by uuid references public.profiles,
  created_at timestamptz not null default now(),
  unique (project_id, vendor_id)
);

create table public.vendor_documents (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.vendors on delete cascade,
  kind public.document_kind not null,
  name text not null,
  file_path text not null,
  expires_on date,
  matches_ids boolean,                  -- utility bill: name/address match the government IDs
  status public.document_status not null default 'pending',
  reviewed_by uuid references public.profiles,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  check (kind = 'utility_bill' or expires_on is not null)
);

create table public.site_visits (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  vendor_id uuid not null references public.vendors on delete cascade,
  check_in_at timestamptz not null default now(),
  check_in_lat double precision,
  check_in_lng double precision,
  check_out_at timestamptz,
  check_out_lat double precision,
  check_out_lng double precision,
  delivery_log text,
  photo_paths text[] not null default '{}',
  auto_closed boolean not null default false
);
create unique index site_visits_one_open on public.site_visits (vendor_id) where check_out_at is null;

create table public.weekly_reports (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  vendor_id uuid not null references public.vendors on delete cascade,
  week_ending date not null,
  percent_complete integer not null check (percent_complete between 0 and 100),
  work_done text not null,
  issues text,
  next_week text,
  photo_paths text[] not null default '{}',
  submitted_at timestamptz not null default now(),
  unique (project_id, vendor_id, week_ending)
);

create table public.client_reports (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  kind public.report_kind not null,
  percent_complete integer not null check (percent_complete between 0 and 100),
  summary text not null,
  contractors text[] not null default '{}',
  assigned_at timestamptz not null default now(),
  assigned_by uuid references public.profiles,
  jcf_signed_at timestamptz,
  jcf_signer_name text,
  jcf_signature_path text,
  jcf_signed_by uuid references public.profiles,
  payment_approved_at timestamptz,
  payment_approved_by uuid references public.profiles
);

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles on delete cascade,
  kind text not null,
  title text not null,
  body text not null,
  ref_id uuid,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  dispatched_at timestamptz
);
create index notifications_pending on public.notifications (created_at) where dispatched_at is null;
create unique index notifications_dedupe on public.notifications (user_id, kind, ref_id, ((created_at at time zone 'UTC')::date));

create table public.push_tokens (
  token text primary key,
  user_id uuid not null references public.profiles on delete cascade,
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- helpers
create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin')
$$;

create or replace function public.is_super_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from profiles where id = auth.uid() and role = 'admin' and is_super_admin)
$$;

create or replace function public.has_perm(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from profiles
    where id = auth.uid() and role = 'admin'
      and (is_super_admin or coalesce((perms ->> p)::boolean, false))
  )
$$;

create or replace function public.my_vendor_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from vendors where user_id = auth.uid()
$$;

-- Clients see a project while it is active and for 30 days after it closes.
create or replace function public.client_can_see(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from project_clients pc join projects p on p.id = pc.project_id
    where pc.project_id = pid and pc.user_id = auth.uid()
      and (p.status = 'active' or (p.status = 'closed' and p.closed_at > now() - interval '30 days'))
  )
$$;

-- Vendors see only active projects they are assigned to.
create or replace function public.vendor_on_project(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from project_vendors pv join projects p on p.id = pv.project_id
    where pv.project_id = pid and pv.vendor_id = my_vendor_id() and p.status = 'active'
  )
$$;

create or replace function public.require(ok boolean, msg text) returns void
language plpgsql as $$ begin if not coalesce(ok, false) then raise exception '%', msg using errcode = 'P0001'; end if; end $$;

create or replace function public.distance_m(lat1 float8, lng1 float8, lat2 float8, lng2 float8) returns float8
language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(lat2 - lat1) / 2), 2) +
    cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)))
$$;

-- Weekly reports are due Friday 19:00 in the project's (client's) time zone.
create or replace function public.week_ending(tz text, at timestamptz default now()) returns date
language sql stable as $$
  select ((at at time zone tz)::date + ((5 - extract(isodow from (at at time zone tz))::int + 7) % 7))
$$;

create or replace function public.notify(uid uuid, kind text, title text, body text, ref uuid default null) returns void
language sql security definer set search_path = public as $$
  insert into notifications (user_id, kind, title, body, ref_id) values (uid, kind, title, body, ref)
  on conflict do nothing
$$;

create or replace function public.notify_admins(perm text, kind text, title text, body text, ref uuid default null) returns void
language sql security definer set search_path = public as $$
  insert into notifications (user_id, kind, title, body, ref_id)
  select id, kind, title, body, ref from profiles
  where role = 'admin' and (is_super_admin or coalesce((perms ->> perm)::boolean, false))
  on conflict do nothing
$$;

-- ---------------------------------------------------------------- auth triggers
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  select id into v_id from vendors where lower(email) = lower(new.email) and user_id is null;
  insert into profiles (id, email, role, phone, phone_verified_at)
  values (new.id, new.email, case when v_id is null then 'client' else 'vendor' end::app_role,
          new.phone, new.phone_confirmed_at);
  if v_id is not null then update vendors set user_id = new.id where id = v_id; end if;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- Phone verification is done by Supabase Auth (SMS code); mirror it onto the profile.
create or replace function public.sync_auth_phone() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update profiles set phone = new.phone, phone_verified_at = new.phone_confirmed_at where id = new.id;
  return new;
end $$;
create trigger on_auth_user_phone after update of phone, phone_confirmed_at on auth.users
  for each row execute function public.sync_auth_phone();

-- An invite for someone who already has an account links to that account.
create or replace function public.link_vendor_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.user_id is null then
    select u.id into new.user_id from auth.users u
    where lower(u.email) = lower(new.email)
      and not exists (select 1 from profiles p where p.id = u.id and p.role = 'admin');
    if new.user_id is not null then update profiles set role = 'vendor' where id = new.user_id; end if;
  end if;
  return new;
end $$;
create trigger vendors_link_user before insert on public.vendors
  for each row execute function public.link_vendor_user();

-- ---------------------------------------------------------------- row-level security
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.project_clients enable row level security;
alter table public.vendors enable row level security;
alter table public.project_vendors enable row level security;
alter table public.vendor_documents enable row level security;
alter table public.site_visits enable row level security;
alter table public.weekly_reports enable row level security;
alter table public.client_reports enable row level security;
alter table public.notifications enable row level security;
alter table public.push_tokens enable row level security;

-- profiles: everyone reads their own row; admins read all. Users may only change their name.
create policy profiles_select on public.profiles for select using (id = auth.uid() or is_admin());
create policy profiles_update_self on public.profiles for update using (id = auth.uid()) with check (id = auth.uid());
revoke update on public.profiles from authenticated, anon;
grant update (full_name) on public.profiles to authenticated;

-- projects: the QR token is never readable directly (admins fetch it with project_qr_token()),
-- so a vendor cannot check in without scanning the posted code.
create policy projects_select on public.projects for select
  using (is_admin() or vendor_on_project(id) or client_can_see(id));
create policy projects_insert on public.projects for insert with check (has_perm('projects'));
create policy projects_update on public.projects for update using (has_perm('projects'));
revoke select on public.projects from authenticated, anon;
grant select (id, name, address, client_name, client_code, value, currency, timezone, site_lat, site_lng,
  checkin_radius_m, work_order_ref, work_order_approved_on, status, qr_active, created_by, created_at, closed_at)
  on public.projects to authenticated;

create policy project_clients_select on public.project_clients for select using (user_id = auth.uid() or is_admin());

create policy vendors_select on public.vendors for select using (is_admin() or user_id = auth.uid());
create policy vendors_insert on public.vendors for insert with check (has_perm('vendors'));
create policy vendors_update on public.vendors for update using (has_perm('vendors'));

create policy pv_select on public.project_vendors for select using (is_admin() or vendor_id = my_vendor_id());
create policy pv_insert on public.project_vendors for insert with check (has_perm('vendors'));
create policy pv_update on public.project_vendors for update using (has_perm('vendors'));

create policy docs_select on public.vendor_documents for select using (is_admin() or vendor_id = my_vendor_id());
create policy docs_insert on public.vendor_documents for insert
  with check (vendor_id = my_vendor_id() and status = 'pending');
create policy docs_delete_own on public.vendor_documents for delete
  using (vendor_id = my_vendor_id() and status = 'pending');
create policy docs_review on public.vendor_documents for update using (has_perm('vendors'));

create policy visits_select on public.site_visits for select using (is_admin() or vendor_id = my_vendor_id());

create policy weekly_select on public.weekly_reports for select using (is_admin() or vendor_id = my_vendor_id());
create policy weekly_insert on public.weekly_reports for insert with check (
  vendor_id = my_vendor_id()
  and exists (select 1 from project_vendors pv join projects p on p.id = pv.project_id
              where pv.project_id = weekly_reports.project_id and pv.vendor_id = weekly_reports.vendor_id
                and pv.stage = 'mobilized' and p.status = 'active'));

create policy reports_select on public.client_reports for select using (is_admin() or client_can_see(project_id));

create policy notifications_select on public.notifications for select using (user_id = auth.uid());
create policy notifications_read on public.notifications for update using (user_id = auth.uid());
revoke update on public.notifications from authenticated, anon;
grant update (read_at) on public.notifications to authenticated;

create policy push_tokens_own on public.push_tokens for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------- admin functions
create or replace function public.project_qr_token(pid uuid) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare t uuid;
begin
  perform require(is_admin(), 'Admins only');
  select qr_token into t from projects where id = pid;
  return t;
end $$;

create or replace function public.regenerate_qr(pid uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare t uuid;
begin
  perform require(has_perm('projects'), 'No permission to manage projects');
  update projects set qr_token = gen_random_uuid(), qr_active = true where id = pid and status = 'active'
  returning qr_token into t;
  return t;
end $$;

-- Invite a vendor to a project. Creates the vendor record on first invite.
create or replace function public.invite_vendor(pid uuid, p_company text, p_email text, p_trade vendor_trade) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_id uuid; a_id uuid;
begin
  perform require(has_perm('vendors'), 'No permission to invite vendors');
  perform require(exists (select 1 from projects where id = pid and status = 'active'), 'Project is not active');
  select id into v_id from vendors where lower(email) = lower(trim(p_email));
  if v_id is null then
    insert into vendors (company, trade, email, created_by)
    values (trim(p_company), p_trade, lower(trim(p_email)), auth.uid()) returning id into v_id;
  end if;
  insert into project_vendors (project_id, vendor_id, created_by) values (pid, v_id, auth.uid())
  on conflict (project_id, vendor_id) do nothing returning id into a_id;
  perform require(a_id is not null, 'This vendor is already on the project');
  return a_id;
end $$;

create or replace function public.review_vendor(p_vendor uuid, approve boolean, note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v vendors;
begin
  perform require(has_perm('vendors'), 'No permission to review vendors');
  select * into v from vendors where id = p_vendor for update;
  perform require(v.status = 'submitted', 'Vendor profile is not waiting for review');
  if approve then
    update vendors set status = 'approved', approved_at = now(), approved_by = auth.uid(), review_note = null where id = p_vendor;
    update vendor_documents set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now()
      where vendor_id = p_vendor and status = 'pending';
    perform notify(v.user_id, 'vendor_approved', 'Profile approved', 'Your contract documents are ready in the app.', p_vendor);
  else
    perform require(coalesce(length(trim(note)), 0) > 0, 'Give a reason for rejecting');
    update vendors set status = 'rejected', review_note = note where id = p_vendor;
    perform notify(v.user_id, 'vendor_rejected', 'Profile needs changes', note, p_vendor);
  end if;
end $$;

create or replace function public.review_boq(assignment uuid, approve boolean, note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare a project_vendors; uid uuid;
begin
  perform require(has_perm('vendors'), 'No permission to review BOQs');
  select * into a from project_vendors where id = assignment for update;
  perform require(a.stage = 'boq_review', 'No BOQ waiting for review');
  select user_id into uid from vendors where id = a.vendor_id;
  if approve then
    update project_vendors set stage = 'contract_to_sign', boq_approved_at = now(), boq_approved_by = auth.uid(), review_note = null
    where id = assignment;
    perform notify(uid, 'boq_approved', 'BOQ approved', 'Your contract is ready to sign.', assignment);
  else
    update project_vendors set stage = 'boq_due', review_note = note where id = assignment;
    perform notify(uid, 'boq_rejected', 'BOQ returned', coalesce(note, 'Please revise and resubmit your BOQ.'), assignment);
  end if;
end $$;

create or replace function public.issue_mobilization(assignment uuid, plan text) returns void
language plpgsql security definer set search_path = public as $$
declare a project_vendors;
begin
  perform require(has_perm('vendors'), 'No permission to mobilize vendors');
  perform require(coalesce(length(trim(plan)), 0) > 0, 'Write the mobilization plan');
  select * into a from project_vendors where id = assignment for update;
  perform require(a.stage = 'awaiting_mobilization', 'Contract is not signed yet');
  update project_vendors set stage = 'mobilized', mobilization_plan = plan, mobilized_at = now() where id = assignment;
  perform notify((select user_id from vendors where id = a.vendor_id), 'mobilized', 'Mobilization plan issued',
                 'You can now check in on site with the QR code.', assignment);
end $$;

create or replace function public.compile_client_report(pid uuid, p_kind report_kind, p_summary text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare pct int; names text[]; auto_summary text; r_id uuid;
begin
  perform require(has_perm('reports'), 'No permission to compile reports');
  perform require(exists (select 1 from projects where id = pid and status = 'active'), 'Project is not active');
  with latest as (
    select distinct on (w.vendor_id) w.vendor_id, w.percent_complete, w.work_done
    from weekly_reports w where w.project_id = pid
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
  insert into notifications (user_id, kind, title, body, ref_id)
  select pc.user_id, 'report_assigned',
         case when p_kind = 'completion' then 'Completion report ready to sign' else 'New progress report' end,
         'A report for your project is ready to view.', r_id
  from project_clients pc where pc.project_id = pid;
  return r_id;
end $$;

create or replace function public.approve_payment(report uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(has_perm('payments'), 'No permission to approve payments');
  update client_reports set payment_approved_at = now(), payment_approved_by = auth.uid()
  where id = report and jcf_signed_at is not null and payment_approved_at is null;
  perform require(found, 'Report is not signed or payment is already approved');
end $$;

create or replace function public.promote_to_admin(p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(is_super_admin(), 'Super Admin only');
  update profiles set role = 'admin' where lower(email) = lower(trim(p_email)) and role <> 'vendor';
  perform require(found, 'No non-vendor account with that email. Ask them to sign up first.');
end $$;

create or replace function public.set_admin_perms(p_user uuid, p_perms jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(is_super_admin(), 'Super Admin only');
  update profiles set perms = jsonb_build_object(
      'projects', coalesce((p_perms ->> 'projects')::boolean, false),
      'vendors',  coalesce((p_perms ->> 'vendors')::boolean, false),
      'reports',  coalesce((p_perms ->> 'reports')::boolean, false),
      'payments', coalesce((p_perms ->> 'payments')::boolean, false))
  where id = p_user and role = 'admin' and not is_super_admin;
  perform require(found, 'Not an Admin account');
end $$;

-- ---------------------------------------------------------------- vendor functions
create or replace function public.submit_vendor_profile() returns void
language plpgsql security definer set search_path = public as $$
declare v vendors; p profiles; needs_bill boolean;
begin
  select * into v from vendors where user_id = auth.uid() for update;
  perform require(v.id is not null, 'No vendor invite for this account');
  perform require(v.status in ('invited', 'rejected'), 'Profile already submitted');
  select * into p from profiles where id = auth.uid();
  perform require(p.phone_verified_at is not null, 'Verify your mobile number first');
  perform require((select email_confirmed_at is not null from auth.users where id = auth.uid()), 'Verify your email first');
  perform require(exists (select 1 from vendor_documents where vendor_id = v.id and kind = 'certification'
                          and status <> 'rejected' and expires_on >= current_date), 'Upload a valid certification');
  perform require((select count(*) from vendor_documents where vendor_id = v.id and kind = 'government_id'
                   and status <> 'rejected' and expires_on >= current_date) >= 2, 'Upload two valid government IDs');
  select exists (select 1 from project_vendors pv join projects pr on pr.id = pv.project_id
                 where pv.vendor_id = v.id and pr.value >= high_value_threshold()) into needs_bill;
  perform require(not needs_bill or exists (select 1 from vendor_documents where vendor_id = v.id
                  and kind = 'utility_bill' and status <> 'rejected' and matches_ids),
                  'Upload a utility bill that matches your IDs');
  update vendors set status = 'submitted', submitted_at = now(), review_note = null where id = v.id;
  perform notify_admins('vendors', 'vendor_submitted', 'Vendor profile to review', v.company || ' submitted their profile.', v.id);
end $$;

create or replace function public.submit_boq(assignment uuid, amount numeric, file_path text) returns void
language plpgsql security definer set search_path = public as $$
declare a project_vendors;
begin
  select * into a from project_vendors where id = assignment and vendor_id = my_vendor_id() for update;
  perform require(a.id is not null, 'Not your project');
  perform require((select status = 'approved' from vendors where id = a.vendor_id), 'Your profile is not approved yet');
  perform require(a.stage = 'boq_due', 'BOQ already submitted');
  perform require(amount > 0, 'Enter the BOQ total');
  update project_vendors set stage = 'boq_review', boq_amount = amount, boq_file_path = file_path,
    boq_submitted_at = now(), review_note = null where id = assignment;
  perform notify_admins('vendors', 'boq_submitted', 'BOQ to review',
    (select company from vendors where id = a.vendor_id) || ' submitted a BOQ.', assignment);
end $$;

create or replace function public.sign_contract(assignment uuid, p_signer text, p_signature_path text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(coalesce(length(trim(p_signer)), 0) > 0 and p_signature_path is not null, 'Name and signature required');
  update project_vendors set stage = 'awaiting_mobilization', contract_signed_at = now(),
    signer_name = trim(p_signer), signature_path = p_signature_path
  where id = assignment and vendor_id = my_vendor_id() and stage = 'contract_to_sign';
  perform require(found, 'Contract is not ready to sign');
  perform notify_admins('vendors', 'contract_signed', 'Contract signed', trim(p_signer) || ' signed their contract.', assignment);
end $$;

-- Site check-in from a scanned QR code.
create or replace function public.check_in(p_qr uuid, lat double precision, lng double precision) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; vid uuid := my_vendor_id(); visit uuid;
begin
  perform require(vid is not null, 'Vendors only');
  select * into pr from projects where qr_token = p_qr;
  perform require(pr.id is not null and pr.qr_active and pr.status = 'active', 'This QR code is not active');
  perform require(exists (select 1 from project_vendors where project_id = pr.id and vendor_id = vid and stage = 'mobilized'),
                  'You are not mobilized on this project');
  perform require(not exists (select 1 from vendor_documents where vendor_id = vid and status = 'approved'
                              and expires_on < current_date), 'A required document has expired. Upload a valid replacement.');
  perform require(not exists (select 1 from site_visits where vendor_id = vid and check_out_at is null),
                  'You are already checked in. Check out first.');
  if pr.site_lat is not null and lat is not null then
    perform require(distance_m(lat, lng, pr.site_lat, pr.site_lng) <= pr.checkin_radius_m, 'You are not at the site location');
  end if;
  insert into site_visits (project_id, vendor_id, check_in_lat, check_in_lng)
  values (pr.id, vid, lat, lng) returning id into visit;
  return visit;
end $$;

create or replace function public.check_out(p_qr uuid, lat double precision, lng double precision,
                                            log text, photos text[] default '{}') returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; visit uuid;
begin
  select * into pr from projects where qr_token = p_qr;
  perform require(pr.id is not null, 'Unknown QR code');
  perform require(coalesce(length(trim(log)), 0) > 0, 'Write the site delivery log');
  update site_visits set check_out_at = now(), check_out_lat = lat, check_out_lng = lng,
    delivery_log = trim(log), photo_paths = coalesce(photos, '{}')
  where vendor_id = my_vendor_id() and project_id = pr.id and check_out_at is null
  returning id into visit;
  perform require(visit is not null, 'No open check-in on this project');
  return visit;
end $$;

create or replace function public.current_week_ending(pid uuid) returns date
language sql stable security definer set search_path = public as $$
  select week_ending(timezone) from projects where id = pid
$$;

-- ---------------------------------------------------------------- client functions
create or replace function public.redeem_client_code(code text) returns uuid
language plpgsql security definer set search_path = public as $$
declare pid uuid;
begin
  perform require(auth.uid() is not null, 'Sign in first');
  perform require(not exists (select 1 from profiles where id = auth.uid() and role = 'vendor'), 'Vendor accounts cannot redeem client codes');
  select id into pid from projects where upper(client_code) = upper(trim(code)) and status = 'active';
  perform require(pid is not null, 'No active project matches that code');
  insert into project_clients (project_id, user_id) values (pid, auth.uid()) on conflict do nothing;
  return pid;
end $$;

-- Contractor names for the client view (no vendor contact details).
create or replace function public.project_contractors(pid uuid)
returns table (company text, trade vendor_trade, stage assignment_stage)
language sql stable security definer set search_path = public as $$
  select v.company, v.trade, pv.stage from project_vendors pv join vendors v on v.id = pv.vendor_id
  where pv.project_id = pid and (is_admin() or client_can_see(pid)) order by v.company
$$;

-- Signing the Job Completion Form closes the project and starts payment approval.
create or replace function public.sign_jcf(report uuid, p_signer text, p_signature_path text) returns void
language plpgsql security definer set search_path = public as $$
declare r client_reports;
begin
  select * into r from client_reports where id = report for update;
  perform require(r.id is not null and client_can_see(r.project_id), 'Report not found');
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

-- ---------------------------------------------------------------- scheduled jobs (run by pg_cron, see supabase/cron.sql)
create or replace function public.daily_maintenance() returns void
language plpgsql security definer set search_path = public as $$
begin
  -- document expiry notices at 30, 14, 7 and 0 days, and on expiry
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

  -- after 30 days, closed projects are visible to Admin only
  update projects set status = 'archived' where status = 'closed' and closed_at <= now() - interval '30 days';

  -- forgotten check-outs are closed and flagged for Admin review
  update site_visits set check_out_at = check_in_at + interval '12 hours', auto_closed = true
  where check_out_at is null and check_in_at < now() - interval '14 hours';
end $$;

-- Runs hourly: Friday noon reminder, Saturday morning overdue notice, both in project local time.
create or replace function public.weekly_report_reminders() returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into notifications (user_id, kind, title, body, ref_id)
  select v.user_id, 'weekly_report_due', 'Weekly report due 7 pm today',
         'Submit your progress report for ' || p.name || '.', p.id
  from projects p join project_vendors pv on pv.project_id = p.id and pv.stage = 'mobilized'
  join vendors v on v.id = pv.vendor_id
  where p.status = 'active' and v.user_id is not null
    and extract(isodow from now() at time zone p.timezone) = 5
    and extract(hour from now() at time zone p.timezone) = 12
    and not exists (select 1 from weekly_reports w where w.project_id = p.id and w.vendor_id = v.id
                    and w.week_ending = week_ending(p.timezone))
  on conflict do nothing;

  insert into notifications (user_id, kind, title, body, ref_id)
  select a.id, 'weekly_report_overdue', 'Weekly report overdue',
         v.company || ' missed the report for ' || p.name || '.', pv.id
  from projects p join project_vendors pv on pv.project_id = p.id and pv.stage = 'mobilized'
  join vendors v on v.id = pv.vendor_id cross join profiles a
  where p.status = 'active' and a.role = 'admin'
    and extract(isodow from now() at time zone p.timezone) = 6
    and extract(hour from now() at time zone p.timezone) = 9
    and not exists (select 1 from weekly_reports w where w.project_id = p.id and w.vendor_id = v.id
                    and w.week_ending = (now() at time zone p.timezone)::date - 1)
  on conflict do nothing;
end $$;

-- ---------------------------------------------------------------- function privileges
revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
revoke execute on function public.daily_maintenance(), public.weekly_report_reminders(),
  public.notify(uuid, text, text, text, uuid), public.notify_admins(text, text, text, text, uuid)
  from authenticated;

-- ---------------------------------------------------------------- storage (all buckets private)
insert into storage.buckets (id, name, public) values
  ('vendor-docs', 'vendor-docs', false),   -- {vendor_id}/...
  ('contracts', 'contracts', false),       -- {project_id}/{assignment_id}/...  (contract by Admin, BOQ by vendor)
  ('site-photos', 'site-photos', false),   -- {project_id}/{vendor_id}/...
  ('signatures', 'signatures', false)      -- {user_id}/...
on conflict (id) do nothing;

create policy "vendor docs: vendor uploads own" on storage.objects for insert to authenticated
  with check (bucket_id = 'vendor-docs' and (storage.foldername(name))[1] = my_vendor_id()::text);
create policy "vendor docs: vendor or admin reads" on storage.objects for select to authenticated
  using (bucket_id = 'vendor-docs' and (is_admin() or (storage.foldername(name))[1] = my_vendor_id()::text));

create policy "contracts: admin uploads" on storage.objects for insert to authenticated
  with check (bucket_id = 'contracts' and has_perm('vendors'));
create policy "contracts: vendor uploads BOQ" on storage.objects for insert to authenticated
  with check (bucket_id = 'contracts' and exists (
    select 1 from project_vendors pv where pv.id::text = (storage.foldername(name))[2]
      and pv.vendor_id = my_vendor_id()));
create policy "contracts: admin or approved vendor reads" on storage.objects for select to authenticated
  using (bucket_id = 'contracts' and (is_admin() or exists (
    select 1 from project_vendors pv join vendors v on v.id = pv.vendor_id
    where pv.id::text = (storage.foldername(name))[2] and v.user_id = auth.uid() and v.status = 'approved')));

create policy "site photos: vendor uploads own" on storage.objects for insert to authenticated
  with check (bucket_id = 'site-photos' and (storage.foldername(name))[2] = my_vendor_id()::text
              and vendor_on_project(((storage.foldername(name))[1])::uuid));
create policy "site photos: vendor or admin reads" on storage.objects for select to authenticated
  using (bucket_id = 'site-photos' and (is_admin() or (storage.foldername(name))[2] = my_vendor_id()::text));

create policy "signatures: own upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'signatures' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "signatures: own or admin reads" on storage.objects for select to authenticated
  using (bucket_id = 'signatures' and (is_admin() or (storage.foldername(name))[1] = auth.uid()::text));

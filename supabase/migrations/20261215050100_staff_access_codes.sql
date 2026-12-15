-- Staff access codes (Dec 15).
--
-- Admins give each Gohit staff member a personal access code, like GH-7K2M-Q9XD-4HTP. Staff sign in
-- with that code alone (no email needed) and can then, on any active project:
--   * submit initial site inspection reports and site reports, with photos
--   * scan the site QR sign to check in and out (daily site access), with a site log and photos
--   * record inventory (materials received, used, returned or counted)
--   * upload receipts for money they spent on the project
--
-- Security:
--   * Codes have 60 random bits (12 characters from a 32-letter alphabet), so they cannot be guessed.
--   * Only a salted SHA-256 hash is stored; the code is shown to the Admin once, when it is made.
--   * The staff-login edge function checks codes through staff_code_sign_in(), which only the
--     service role can call, and which locks out an address after 8 wrong codes in 15 minutes
--     (and pauses all code sign-ins after 100 wrong codes in 15 minutes from anywhere).
--   * Revoking a code (or issuing a new one) signs the person out everywhere, and every staff
--     permission checks that the code is still active, so access stops immediately.

create table public.staff_members (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(trim(full_name)) > 0),
  job_title text,
  phone text,
  code_hash text not null unique,
  code_last4 text not null,            -- shown to Admins so they can tell codes apart
  status text not null default 'active' check (status in ('active', 'revoked')),
  user_id uuid unique references public.profiles on delete set null,  -- sign-in account, made on first sign-in
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  code_issued_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.profiles on delete set null,
  last_sign_in_at timestamptz
);

-- Sign-in attempts with a code, for lockouts. Only the IP address hash is kept, for one day.
create table public.staff_sign_in_attempts (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  ip_hash text not null,
  ok boolean not null
);
create index staff_sign_in_attempts_recent on public.staff_sign_in_attempts (at, ip_hash) where not ok;

create table public.staff_visits (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  staff_id uuid not null references public.staff_members on delete cascade,
  check_in_at timestamptz not null default now(),
  check_in_lat double precision,
  check_in_lng double precision,
  check_out_at timestamptz,
  check_out_lat double precision,
  check_out_lng double precision,
  site_log text,
  photo_paths text[] not null default '{}',
  auto_closed boolean not null default false
);
create unique index staff_visits_one_open on public.staff_visits (staff_id) where check_out_at is null;
create index staff_visits_project on public.staff_visits (project_id, check_in_at desc);

create table public.staff_reports (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  staff_id uuid not null references public.staff_members on delete cascade,
  kind text not null check (kind in ('initial_inspection', 'site_report')),
  summary text not null check (length(trim(summary)) > 0),
  findings text,
  recommendations text,
  photo_paths text[] not null default '{}',
  lat double precision,
  lng double precision,
  submitted_at timestamptz not null default now()
);
create index staff_reports_project on public.staff_reports (project_id, submitted_at desc);

create table public.staff_inventory (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  staff_id uuid not null references public.staff_members on delete cascade,
  movement text not null check (movement in ('received', 'used', 'returned', 'count')),
  item text not null check (length(trim(item)) > 0),
  quantity numeric(14, 3) not null check (quantity >= 0),
  unit text not null check (length(trim(unit)) > 0),
  note text,
  photo_paths text[] not null default '{}',
  recorded_at timestamptz not null default now()
);
create index staff_inventory_project on public.staff_inventory (project_id, recorded_at desc);

create table public.staff_receipts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  staff_id uuid not null references public.staff_members on delete cascade,
  payee text not null check (length(trim(payee)) > 0),
  amount numeric(16, 2) not null check (amount > 0),
  spent_on date not null,
  description text not null check (length(trim(description)) > 0),
  receipt_path text not null,
  submitted_at timestamptz not null default now()
);
create index staff_receipts_project on public.staff_receipts (project_id, submitted_at desc);

-- ---------------------------------------------------------------- helpers
-- The caller's staff record, only while their code is active.
create or replace function public.my_staff_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from staff_members where user_id = auth.uid() and status = 'active'
$$;

create or replace function public.staff_can_work(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select my_staff_id() is not null and exists (select 1 from projects where id = pid and status = 'active')
$$;

-- Files a staff member attaches must be their own uploads for that project.
create or replace function public.staff_owns_paths(pid uuid, paths text[]) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(bool_and(p like pid::text || '/' || my_staff_id()::text || '/%'), true) from unnest(paths) p
$$;

-- Codes are typed by people: ignore case, spaces and dashes, the GH- prefix, and read O as 0, I and L as 1.
create or replace function public.staff_code_hash(code text) returns text
language plpgsql immutable set search_path = public, extensions as $$
declare c text := regexp_replace(translate(upper(coalesce(code, '')), 'OIL', '011'), '[^0-9A-Z]', '', 'g');
begin
  if length(c) = 14 and left(c, 2) = 'GH' then c := substr(c, 3); end if;
  return encode(digest('360plus-staff-code:' || c, 'sha256'), 'hex');
end $$;

create or replace function public.new_staff_code() returns text
language plpgsql volatile set search_path = public, extensions as $$
declare a text := '0123456789ABCDEFGHJKMNPQRSTVWXYZ'; b bytea := gen_random_bytes(12); s text := '';
begin
  for i in 0..11 loop s := s || substr(a, get_byte(b, i) % 32 + 1, 1); end loop;
  return 'GH-' || substr(s, 1, 4) || '-' || substr(s, 5, 4) || '-' || substr(s, 9, 4);
end $$;

-- Sign the staff member out of every device (their refresh tokens stop working).
create or replace function public.end_staff_sessions(uid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if uid is not null and to_regclass('auth.sessions') is not null then
    execute 'delete from auth.sessions where user_id = $1' using uid;
  end if;
end $$;

create or replace function public.log_staff_activity(s staff_members, act text, summary text) returns void
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  select coalesce(nullif(trim(full_name), ''), email) into who from profiles where id = auth.uid();
  insert into admin_activity (actor_id, actor_name, entity, entity_id, action, summary)
  values (auth.uid(), who, 'staff_members', s.id::text, act, summary);
end $$;

-- ---------------------------------------------------------------- Admin functions
-- Returns {id, code}. The code is only ever shown here.
create or replace function public.create_staff_member(p_name text, p_title text default null, p_phone text default null)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare code text := new_staff_code(); s staff_members;
begin
  perform require(is_admin(), 'Only Admins can create staff codes');
  perform require(length(trim(coalesce(p_name, ''))) > 0, 'Enter the staff member''s name');
  insert into staff_members (full_name, job_title, phone, code_hash, code_last4, created_by)
  values (trim(p_name), nullif(trim(coalesce(p_title, '')), ''), nullif(trim(coalesce(p_phone, '')), ''),
          staff_code_hash(code), right(code, 4), auth.uid())
  returning * into s;
  perform log_staff_activity(s, 'insert', 'Created staff access code for ' || s.full_name);
  return jsonb_build_object('id', s.id, 'code', code);
end $$;

-- Issue a new code (for a lost code, or to turn a revoked person back on). The old code stops working.
create or replace function public.reset_staff_code(p_staff uuid) returns text
language plpgsql security definer set search_path = public as $$
declare code text := new_staff_code(); s staff_members;
begin
  perform require(is_admin(), 'Only Admins can issue staff codes');
  update staff_members set code_hash = staff_code_hash(code), code_last4 = right(code, 4), code_issued_at = now(),
    status = 'active', revoked_at = null, revoked_by = null
  where id = p_staff returning * into s;
  perform require(s.id is not null, 'Staff member not found');
  perform end_staff_sessions(s.user_id);
  perform log_staff_activity(s, 'update', 'Issued a new staff access code for ' || s.full_name);
  return code;
end $$;

create or replace function public.revoke_staff_code(p_staff uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s staff_members;
begin
  perform require(is_admin(), 'Only Admins can revoke staff codes');
  update staff_members set status = 'revoked', revoked_at = now(), revoked_by = auth.uid()
  where id = p_staff and status = 'active' returning * into s;
  perform require(s.id is not null, 'This code is already revoked');
  update staff_visits set check_out_at = now(), auto_closed = true where staff_id = s.id and check_out_at is null;
  perform end_staff_sessions(s.user_id);
  perform log_staff_activity(s, 'update', 'Revoked staff access code of ' || s.full_name);
end $$;

create or replace function public.update_staff_member(p_staff uuid, p_name text, p_title text, p_phone text) returns void
language plpgsql security definer set search_path = public as $$
declare s staff_members;
begin
  perform require(is_admin(), 'Only Admins can edit staff');
  perform require(length(trim(coalesce(p_name, ''))) > 0, 'Enter the staff member''s name');
  update staff_members set full_name = trim(p_name), job_title = nullif(trim(coalesce(p_title, '')), ''),
    phone = nullif(trim(coalesce(p_phone, '')), '')
  where id = p_staff returning * into s;
  perform require(s.id is not null, 'Staff member not found');
  if s.user_id is not null then update profiles set full_name = s.full_name where id = s.user_id; end if;
end $$;

-- ---------------------------------------------------------------- sign-in (service role only)
-- Called by the staff-login edge function. Returns {ok, staff_id, user_id, full_name} or {ok: false, error}.
-- Wrong codes are recorded (not raised) so the lockout counts survive.
create or replace function public.staff_code_sign_in(p_code text, p_ip text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare ipk text := encode(digest('360plus-ip:' || coalesce(p_ip, 'unknown'), 'sha256'), 'hex'); s staff_members;
begin
  delete from staff_sign_in_attempts where at < now() - interval '1 day';
  if (select count(*) from staff_sign_in_attempts where not ok and ip_hash = ipk and at > now() - interval '15 minutes') >= 8 then
    return jsonb_build_object('ok', false, 'error', 'Too many wrong codes. Wait 15 minutes, then try again.');
  end if;
  if (select count(*) from staff_sign_in_attempts where not ok and at > now() - interval '15 minutes') >= 100 then
    return jsonb_build_object('ok', false, 'error', 'Staff sign-in is paused for a few minutes. Try again later.');
  end if;
  select * into s from staff_members where code_hash = staff_code_hash(p_code);
  if s.id is null or s.status <> 'active' then
    insert into staff_sign_in_attempts (ip_hash, ok) values (ipk, false);
    return jsonb_build_object('ok', false, 'error', case when s.id is null then 'That code is not right. Check it and try again.'
      else 'This code has been turned off. Ask your Gohit 360 admin for a new one.' end);
  end if;
  insert into staff_sign_in_attempts (ip_hash, ok) values (ipk, true);
  update staff_members set last_sign_in_at = now() where id = s.id;
  return jsonb_build_object('ok', true, 'staff_id', s.id, 'user_id', s.user_id, 'full_name', s.full_name);
end $$;

-- Links the sign-in account the edge function made for a staff member on their first sign-in.
create or replace function public.link_staff_user(p_staff uuid, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
declare s staff_members;
begin
  select * into s from staff_members where id = p_staff for update;
  perform require(s.id is not null and s.user_id is null, 'Staff member already linked');
  -- Only a fresh account made for this staff member, never someone else's.
  perform require(exists (select 1 from profiles where id = p_user and role = 'client'
                          and email = 'staff-' || p_staff || '@staff.360plus.invalid'), 'Not a staff sign-in account');
  delete from project_clients where user_id = p_user;
  update profiles set role = 'staff', full_name = s.full_name where id = p_user;
  update staff_members set user_id = p_user where id = p_staff;
end $$;

-- ---------------------------------------------------------------- staff functions
-- Active projects a staff member can work on (no client or money details).
create or replace function public.staff_projects()
returns table (id uuid, name text, address text, timezone text, currency public.currency_code, checked_in boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.address, p.timezone, p.currency,
    exists (select 1 from staff_visits v where v.project_id = p.id and v.staff_id = my_staff_id() and v.check_out_at is null)
  from projects p where p.status = 'active' and my_staff_id() is not null
  order by p.name
$$;

-- Daily site access from a scanned QR sign.
create or replace function public.staff_check_in(p_qr uuid, lat double precision, lng double precision) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; sid uuid := my_staff_id(); visit uuid;
begin
  perform require(sid is not null, 'Gohit staff only. Sign in with your staff code.');
  select * into pr from projects where qr_token = p_qr;
  perform require(pr.id is not null and pr.qr_active and pr.status = 'active', 'This QR code is not active');
  -- A check-in left open from an earlier day is closed automatically.
  update staff_visits set check_out_at = check_in_at + interval '12 hours', auto_closed = true
  where staff_id = sid and check_out_at is null and check_in_at < now() - interval '16 hours';
  perform require(not exists (select 1 from staff_visits where staff_id = sid and check_out_at is null),
                  'You are already checked in. Check out first.');
  if pr.site_lat is not null and lat is not null then
    perform require(distance_m(lat, lng, pr.site_lat, pr.site_lng) <= pr.checkin_radius_m, 'You are not at the site location');
  end if;
  insert into staff_visits (project_id, staff_id, check_in_lat, check_in_lng)
  values (pr.id, sid, lat, lng) returning id into visit;
  return visit;
end $$;

create or replace function public.staff_check_out(p_qr uuid, lat double precision, lng double precision,
                                                  log text, photos text[] default '{}') returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; sid uuid := my_staff_id(); visit uuid;
begin
  perform require(sid is not null, 'Gohit staff only. Sign in with your staff code.');
  select * into pr from projects where qr_token = p_qr;
  perform require(pr.id is not null, 'Unknown QR code');
  perform require(coalesce(length(trim(log)), 0) > 0, 'Write what you did on site today');
  perform require(staff_owns_paths(pr.id, coalesce(photos, '{}')), 'Upload the photos again');
  update staff_visits set check_out_at = now(), check_out_lat = lat, check_out_lng = lng,
    site_log = trim(log), photo_paths = coalesce(photos, '{}')
  where staff_id = sid and project_id = pr.id and check_out_at is null
  returning id into visit;
  perform require(visit is not null, 'No open check-in on this project');
  return visit;
end $$;

-- Which project the QR sign belongs to and whether the staff member is checked in there.
create or replace function public.staff_scan_status(p_qr uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare pr projects; sid uuid := my_staff_id(); open_pid uuid;
begin
  perform require(sid is not null, 'Gohit staff only. Sign in with your staff code.');
  select * into pr from projects where qr_token = p_qr and qr_active and status = 'active';
  perform require(pr.id is not null, 'This QR code is not active');
  select project_id into open_pid from staff_visits where staff_id = sid and check_out_at is null;
  return jsonb_build_object('project_id', pr.id, 'project_name', pr.name, 'checked_in_here', open_pid = pr.id,
    'checked_in_elsewhere', open_pid is not null and open_pid <> pr.id);
end $$;

-- ---------------------------------------------------------------- row-level security
alter table public.staff_members enable row level security;
alter table public.staff_sign_in_attempts enable row level security;
alter table public.staff_visits enable row level security;
alter table public.staff_reports enable row level security;
alter table public.staff_inventory enable row level security;
alter table public.staff_receipts enable row level security;

create policy staff_members_select on public.staff_members for select using (is_admin() or user_id = auth.uid());
create policy staff_visits_select on public.staff_visits for select using (is_admin() or staff_id = my_staff_id());
create policy staff_reports_select on public.staff_reports for select using (is_admin() or staff_id = my_staff_id());
create policy staff_reports_insert on public.staff_reports for insert
  with check (staff_id = my_staff_id() and staff_can_work(project_id) and staff_owns_paths(project_id, photo_paths));
create policy staff_inventory_select on public.staff_inventory for select using (is_admin() or staff_id = my_staff_id());
create policy staff_inventory_insert on public.staff_inventory for insert
  with check (staff_id = my_staff_id() and staff_can_work(project_id) and staff_owns_paths(project_id, photo_paths));
create policy staff_receipts_select on public.staff_receipts for select using (is_admin() or staff_id = my_staff_id());
create policy staff_receipts_insert on public.staff_receipts for insert
  with check (staff_id = my_staff_id() and staff_can_work(project_id) and staff_owns_paths(project_id, array[receipt_path])
              and spent_on <= current_date + 1);

-- Table privileges: the code hash is never readable; staff rows change only through the functions above;
-- staff can only add entries (not edit or delete them), and cannot set the submitted time.
revoke all on public.staff_members, public.staff_sign_in_attempts, public.staff_visits,
  public.staff_reports, public.staff_inventory, public.staff_receipts from anon, authenticated;
grant all on public.staff_members, public.staff_sign_in_attempts, public.staff_visits,
  public.staff_reports, public.staff_inventory, public.staff_receipts to service_role;
grant select (id, full_name, job_title, phone, code_last4, status, user_id, created_by, created_at, code_issued_at,
  revoked_at, revoked_by, last_sign_in_at) on public.staff_members to authenticated;
grant select on public.staff_visits, public.staff_reports, public.staff_inventory, public.staff_receipts to authenticated;
grant insert (project_id, staff_id, kind, summary, findings, recommendations, photo_paths, lat, lng)
  on public.staff_reports to authenticated;
grant insert (project_id, staff_id, movement, item, quantity, unit, note, photo_paths) on public.staff_inventory to authenticated;
grant insert (project_id, staff_id, payee, amount, spent_on, description, receipt_path) on public.staff_receipts to authenticated;

-- ---------------------------------------------------------------- function privileges
revoke execute on function public.my_staff_id(), public.staff_can_work(uuid), public.staff_owns_paths(uuid, text[]),
  public.staff_code_hash(text), public.new_staff_code(), public.end_staff_sessions(uuid),
  public.log_staff_activity(public.staff_members, text, text),
  public.create_staff_member(text, text, text), public.reset_staff_code(uuid), public.revoke_staff_code(uuid),
  public.update_staff_member(uuid, text, text, text), public.staff_code_sign_in(text, text), public.link_staff_user(uuid, uuid),
  public.staff_projects(), public.staff_check_in(uuid, double precision, double precision),
  public.staff_check_out(uuid, double precision, double precision, text, text[]), public.staff_scan_status(uuid)
  from public, anon, authenticated;
grant execute on function public.my_staff_id(), public.staff_can_work(uuid), public.staff_owns_paths(uuid, text[]),
  public.create_staff_member(text, text, text), public.reset_staff_code(uuid), public.revoke_staff_code(uuid),
  public.update_staff_member(uuid, text, text, text),
  public.staff_projects(), public.staff_check_in(uuid, double precision, double precision),
  public.staff_check_out(uuid, double precision, double precision, text, text[]), public.staff_scan_status(uuid)
  to authenticated;
grant execute on function public.staff_code_sign_in(text, text), public.link_staff_user(uuid, uuid) to service_role;

-- ---------------------------------------------------------------- storage: {project_id}/{staff_id}/...
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('staff-uploads', 'staff-uploads', false, 15 * 1024 * 1024,
        array['image/jpeg', 'image/png', 'image/heic', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;

create policy "staff uploads: staff uploads own" on storage.objects for insert to authenticated
  with check (bucket_id = 'staff-uploads' and (storage.foldername(name))[2] = my_staff_id()::text
              and staff_can_work(((storage.foldername(name))[1])::uuid));
create policy "staff uploads: staff or admin reads" on storage.objects for select to authenticated
  using (bucket_id = 'staff-uploads' and (is_admin() or (storage.foldername(name))[2] = my_staff_id()::text));

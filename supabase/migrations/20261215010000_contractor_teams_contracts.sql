-- Contractor teams, generated contracts, document re-upload and vendor removal (Dec 15).
--
-- 1. Contractors add their own team members (crew), during onboarding or later. A team member signs in
--    on the website with their own email and can only check in and out on site with the QR sign, on
--    projects where their company is mobilized. They never see the company's documents, BOQ or contract.
-- 2. Admins generate a contract from a template (project, contractor, BOQ, terms) and assign it to the
--    contractor, who reads and signs it on the website before mobilization. A contract must be assigned
--    before it can be signed.
-- 3. Admins approve or reject single documents with a reason. A rejected document no longer counts,
--    the contractor is notified and can upload a replacement (and remove the wrong file).
--    Site check-in is only blocked when a required document has no valid approved replacement.
-- 4. Admins remove a contractor or vendor from a project, with a reason. Their site visits, weekly
--    reports and payments stay on the project as history.

-- ---------------------------------------------------------------- 1. documents
alter table public.vendor_documents add column if not exists review_note text;

-- Contractors may remove their own files that are waiting for review or were rejected.
drop policy if exists docs_delete_own on public.vendor_documents;
create policy docs_delete_own on public.vendor_documents for delete
  using (vendor_id = my_vendor_id() and status in ('pending', 'rejected'));

create or replace function public.review_document(doc uuid, approve boolean, note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare d vendor_documents; v vendors;
begin
  perform require(has_perm('vendors'), 'No permission to review vendor documents');
  select * into d from vendor_documents where id = doc for update;
  perform require(d.id is not null, 'Document not found');
  select * into v from vendors where id = d.vendor_id for update;
  if approve then
    perform require(d.expires_on is null or d.expires_on >= current_date, 'This document has expired. Reject it instead.');
    update vendor_documents set status = 'approved', review_note = null, reviewed_by = auth.uid(), reviewed_at = now() where id = doc;
    perform notify(v.user_id, 'doc_approved', d.name || ' approved', 'Gohit 360 approved your ' || d.name || '.', doc);
  else
    perform require(coalesce(length(trim(note)), 0) > 0, 'Give a reason for rejecting');
    update vendor_documents set status = 'rejected', review_note = trim(note), reviewed_by = auth.uid(), reviewed_at = now() where id = doc;
    -- A profile waiting for review goes back to the contractor so they can replace the document.
    if v.status = 'submitted' then
      update vendors set status = 'rejected', review_note = d.name || ' was rejected: ' || trim(note) where id = v.id;
    end if;
    perform notify(v.user_id, 'doc_rejected', d.name || ' was rejected',
      trim(note) || E'\n\nSign in to 360+ and upload a replacement under My documents.', doc);
  end if;
end $$;

-- Renewals and replacements uploaded after approval go to the Admins for review.
create or replace function public.notify_doc_uploaded() returns trigger
language plpgsql security definer set search_path = public as $$
declare v vendors;
begin
  select * into v from vendors where id = new.vendor_id;
  if v.status = 'approved' then
    perform notify_admins('vendors', 'doc_uploaded', 'Document to review',
      v.company || ' uploaded ' || new.name || '.', new.id);
  end if;
  return null;
end $$;
revoke execute on function public.notify_doc_uploaded() from public, anon, authenticated;
drop trigger if exists vendor_documents_uploaded on public.vendor_documents;
create trigger vendor_documents_uploaded after insert on public.vendor_documents
  for each row execute function public.notify_doc_uploaded();

-- Required documents: one valid approved certification and two valid approved government IDs.
-- An expired or rejected file stops counting, and a valid approved replacement unblocks check-in.
create or replace function public.vendor_docs_ok(vid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from vendor_documents where vendor_id = vid and kind = 'certification'
                 and status = 'approved' and expires_on >= current_date)
     and (select count(*) from vendor_documents where vendor_id = vid and kind = 'government_id'
          and status = 'approved' and expires_on >= current_date) >= 2
$$;
revoke execute on function public.vendor_docs_ok(uuid) from public, anon;

-- ---------------------------------------------------------------- 2. team members (crew)
create table public.vendor_team_members (
  id uuid primary key default gen_random_uuid(),
  vendor_id uuid not null references public.vendors on delete cascade,
  full_name text not null check (length(trim(full_name)) > 0),
  email text not null check (email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  phone text,
  job_title text,
  user_id uuid references public.profiles on delete set null,
  active boolean not null default true,
  added_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_by uuid references public.profiles on delete set null
);
-- One active company per person.
create unique index vendor_team_members_active_email on public.vendor_team_members (lower(email)) where active;
create unique index vendor_team_members_active_user on public.vendor_team_members (user_id) where active;
create index vendor_team_members_vendor on public.vendor_team_members (vendor_id);

alter table public.vendor_team_members enable row level security;
create policy team_select on public.vendor_team_members for select
  using (is_admin() or vendor_id = my_vendor_id() or user_id = auth.uid());
revoke insert, update, delete, truncate on public.vendor_team_members from authenticated, anon;
grant select on public.vendor_team_members to authenticated;

create or replace function public.my_team_member_id() returns uuid
language sql stable security definer set search_path = public as $$
  select id from vendor_team_members where user_id = auth.uid() and active
$$;
create or replace function public.my_crew_vendor_id() returns uuid
language sql stable security definer set search_path = public as $$
  select vendor_id from vendor_team_members where user_id = auth.uid() and active
$$;

-- The contractor (company account) adds a team member. Admins with vendor access can too.
create or replace function public.add_team_member(p_name text, p_email text, p_phone text default null,
                                                  p_job_title text default null, p_vendor uuid default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare vid uuid := coalesce(p_vendor, my_vendor_id()); em text := lower(trim(p_email)); ph text; uid uuid; urole app_role; m_id uuid;
begin
  perform require(vid is not null, 'Contractors only');
  perform require(vid = my_vendor_id() or has_perm('vendors'), 'Not your company');
  perform require(coalesce(length(trim(p_name)), 0) > 0, 'Enter the team member''s full name');
  perform require(em ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$', 'Enter a valid email address');
  if nullif(trim(p_phone), '') is not null then
    ph := regexp_replace(p_phone, '[\s().-]', '', 'g');
    perform require(ph ~ '^\+[1-9][0-9]{7,14}$', 'Enter the mobile number with the country code, like +234 803 555 0142');
  end if;
  perform require(not exists (select 1 from vendors where lower(email) = em), 'That email belongs to a contractor company account. Use the person''s own email.');
  perform require(not exists (select 1 from vendor_team_members where lower(email) = em and active),
    'This person is already on a contractor team');
  perform require(not exists (select 1 from clients where rep_email = em), 'That email belongs to a client. Use the person''s own email.');
  select id, role into uid, urole from profiles where lower(email) = em;
  perform require(uid is null or urole = 'vendor' or (urole = 'client' and not exists (select 1 from project_clients where user_id = uid)),
    'That email already has a Gohit 360 account that cannot join a contractor team');
  insert into vendor_team_members (vendor_id, full_name, email, phone, job_title, user_id, added_by)
  values (vid, trim(p_name), em, ph, nullif(trim(p_job_title), ''), uid, auth.uid()) returning id into m_id;
  if uid is not null then update profiles set role = 'vendor' where id = uid and role <> 'vendor'; end if;
  return m_id;
end $$;

-- The contractor or an Admin removes a team member. Any open site visit is closed.
create or replace function public.remove_team_member(member uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m vendor_team_members;
begin
  select * into m from vendor_team_members where id = member for update;
  perform require(m.id is not null and (m.vendor_id = my_vendor_id() or has_perm('vendors')), 'Team member not found');
  perform require(m.active, 'Already removed');
  update vendor_team_members set active = false, removed_at = now(), removed_by = auth.uid() where id = member;
  update site_visits set check_out_at = now(), auto_closed = true where team_member_id = member and check_out_at is null;
end $$;

-- A team member who signs up later is linked to their team.
create or replace function public.link_team_member_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare m_id uuid;
begin
  select id into m_id from vendor_team_members where lower(email) = lower(new.email) and active and user_id is null;
  if m_id is not null and exists (select 1 from profiles where id = new.id and role = 'client') then
    update vendor_team_members set user_id = new.id where id = m_id;
    update profiles set role = 'vendor' where id = new.id;
  end if;
  return new;
end $$;
revoke execute on function public.link_team_member_user() from public, anon, authenticated;
drop trigger if exists on_auth_user_team_member on auth.users;
create trigger on_auth_user_team_member after insert on auth.users
  for each row execute function public.link_team_member_user();

-- What a signed-in team member sees: their company and the projects where they can check in.
create or replace function public.my_crew_info()
returns table (member_id uuid, vendor_id uuid, full_name text, company text, project_id uuid, project_name text, project_address text)
language sql stable security definer set search_path = public as $$
  select m.id, v.id, m.full_name, v.company, p.id, p.name, p.address
  from vendor_team_members m join vendors v on v.id = m.vendor_id
  left join project_vendors pv on pv.vendor_id = v.id and pv.stage = 'mobilized'
  left join projects p on p.id = pv.project_id and p.status = 'active'
  where m.user_id = auth.uid() and m.active and (pv.id is null or p.id is not null)
  order by p.name
$$;

-- Site visits record which team member checked in (null = the contractor's own account).
alter table public.site_visits add column if not exists team_member_id uuid references public.vendor_team_members on delete set null;
drop index if exists public.site_visits_one_open;
create unique index site_visits_one_open on public.site_visits
  (vendor_id, coalesce(team_member_id, '00000000-0000-0000-0000-000000000000'::uuid)) where check_out_at is null;
create policy visits_select_crew on public.site_visits for select using (team_member_id = my_team_member_id());

create or replace function public.check_in(p_qr uuid, lat double precision, lng double precision) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; vid uuid := my_vendor_id(); mid uuid; visit uuid;
begin
  if vid is null then
    select id, vendor_id into mid, vid from vendor_team_members where user_id = auth.uid() and active;
  end if;
  perform require(vid is not null, 'Vendors only');
  select * into pr from projects where qr_token = p_qr;
  perform require(pr.id is not null and pr.qr_active and pr.status = 'active', 'This QR code is not active');
  perform require(exists (select 1 from project_vendors where project_id = pr.id and vendor_id = vid and stage = 'mobilized'),
                  case when mid is null then 'You are not mobilized on this project' else 'Your company is not mobilized on this project' end);
  perform require(vendor_docs_ok(vid),
                  case when mid is null then 'A required document has expired or was rejected. Upload a valid replacement in My documents.'
                       else 'Your company has a document that expired or was rejected. Ask your contractor to upload a valid replacement.' end);
  perform require(not exists (select 1 from site_visits where vendor_id = vid and team_member_id is not distinct from mid
                              and check_out_at is null), 'You are already checked in. Check out first.');
  if pr.site_lat is not null and lat is not null then
    perform require(distance_m(lat, lng, pr.site_lat, pr.site_lng) <= pr.checkin_radius_m, 'You are not at the site location');
  end if;
  insert into site_visits (project_id, vendor_id, team_member_id, check_in_lat, check_in_lng)
  values (pr.id, vid, mid, lat, lng) returning id into visit;
  return visit;
end $$;

create or replace function public.check_out(p_qr uuid, lat double precision, lng double precision,
                                            log text, photos text[] default '{}') returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; vid uuid := my_vendor_id(); mid uuid; visit uuid;
begin
  if vid is null then
    select id, vendor_id into mid, vid from vendor_team_members where user_id = auth.uid() and active;
  end if;
  select * into pr from projects where qr_token = p_qr;
  perform require(pr.id is not null, 'Unknown QR code');
  perform require(coalesce(length(trim(log)), 0) > 0, 'Write the site delivery log');
  update site_visits set check_out_at = now(), check_out_lat = lat, check_out_lng = lng,
    delivery_log = trim(log), photo_paths = coalesce(photos, '{}')
  where vendor_id = vid and team_member_id is not distinct from mid and project_id = pr.id and check_out_at is null
  returning id into visit;
  perform require(visit is not null, 'No open check-in on this project');
  return visit;
end $$;

-- Team members upload check-out photos for projects where their company is mobilized.
create policy "site photos: crew uploads" on storage.objects for insert to authenticated
  with check (bucket_id = 'site-photos' and (storage.foldername(name))[2] = my_crew_vendor_id()::text
              and exists (select 1 from project_vendors pv join projects p on p.id = pv.project_id
                          where pv.project_id::text = (storage.foldername(name))[1]
                            and pv.vendor_id = my_crew_vendor_id() and pv.stage = 'mobilized' and p.status = 'active'));

-- ---------------------------------------------------------------- 3. generated contracts
alter table public.project_vendors
  add column if not exists contract_terms text,
  add column if not exists contract_generated_at timestamptz,
  add column if not exists contract_generated_by uuid references public.profiles on delete set null;

-- The Admin's browser builds the contract PDF from the terms and uploads it to the contracts bucket;
-- this records it on the assignment and tells the contractor.
create or replace function public.assign_contract(assignment uuid, p_terms text, p_pdf_path text) returns void
language plpgsql security definer set search_path = public as $$
declare a project_vendors; v vendors;
begin
  perform require(has_perm('vendors'), 'No permission to assign contracts');
  perform require(coalesce(length(trim(p_terms)), 0) > 0, 'Write the contract terms');
  perform require(split_part(coalesce(p_pdf_path, ''), '/', 2) = assignment::text, 'Upload the contract file first');
  select * into a from project_vendors where id = assignment for update;
  perform require(a.id is not null, 'Assignment not found');
  perform require(a.contract_signed_at is null, 'The contract is already signed');
  update project_vendors set contract_terms = trim(p_terms), contract_file_path = p_pdf_path,
    contract_generated_at = now(), contract_generated_by = auth.uid() where id = assignment;
  select * into v from vendors where id = a.vendor_id;
  if v.user_id is not null then perform notify(v.user_id, 'contract_assigned', 'Contract ready: ' || (select name from projects where id = a.project_id),
    case when a.stage = 'contract_to_sign' then 'Your contract is ready. Sign in to 360+ to read and sign it.'
         else 'Your contract is ready to read. You can sign it once your BOQ is approved.' end, assignment); end if;
end $$;

-- Signing now needs a contract on file.
create or replace function public.sign_contract(assignment uuid, p_signer text, p_signature_path text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(coalesce(length(trim(p_signer)), 0) > 0 and p_signature_path is not null, 'Name and signature required');
  perform require(exists (select 1 from project_vendors where id = assignment and vendor_id = my_vendor_id()
                          and contract_file_path is not null), 'Gohit 360 has not sent your contract yet');
  update project_vendors set stage = 'awaiting_mobilization', contract_signed_at = now(),
    signer_name = trim(p_signer), signature_path = p_signature_path
  where id = assignment and vendor_id = my_vendor_id() and stage = 'contract_to_sign';
  perform require(found, 'Contract is not ready to sign');
  perform notify_admins('vendors', 'contract_signed', 'Contract signed', trim(p_signer) || ' signed their contract.', assignment);
end $$;

-- ---------------------------------------------------------------- 4. removing a vendor from a project
create or replace function public.remove_vendor_from_project(assignment uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare a project_vendors; v vendors; pname text;
begin
  perform require(has_perm('vendors'), 'No permission to remove vendors');
  perform require(coalesce(length(trim(p_reason)), 0) > 0, 'Give a reason for removing them');
  select * into a from project_vendors where id = assignment for update;
  perform require(a.id is not null, 'This vendor is not on the project');
  select * into v from vendors where id = a.vendor_id;
  select name into pname from projects where id = a.project_id;
  -- Anyone from the company still on site is checked out.
  update site_visits set check_out_at = now(), auto_closed = true
  where project_id = a.project_id and vendor_id = a.vendor_id and check_out_at is null;
  delete from project_vendors where id = assignment;
  if v.user_id is not null then perform notify(v.user_id, 'vendor_removed', 'Removed from ' || pname,
    'Gohit 360 removed ' || v.company || ' from ' || pname || '. Reason: ' || trim(p_reason), a.project_id); end if;
end $$;

-- ---------------------------------------------------------------- privileges
revoke execute on function public.review_document(uuid, boolean, text), public.my_team_member_id(), public.my_crew_vendor_id(),
  public.add_team_member(text, text, text, text, uuid), public.remove_team_member(uuid), public.my_crew_info(),
  public.check_in(uuid, double precision, double precision),
  public.check_out(uuid, double precision, double precision, text, text[]),
  public.assign_contract(uuid, text, text), public.sign_contract(uuid, text, text),
  public.remove_vendor_from_project(uuid, text)
  from public, anon;
grant execute on function public.review_document(uuid, boolean, text), public.my_team_member_id(), public.my_crew_vendor_id(),
  public.add_team_member(text, text, text, text, uuid), public.remove_team_member(uuid), public.my_crew_info(),
  public.check_in(uuid, double precision, double precision),
  public.check_out(uuid, double precision, double precision, text, text[]),
  public.assign_contract(uuid, text, text), public.sign_contract(uuid, text, text),
  public.remove_vendor_from_project(uuid, text), public.vendor_docs_ok(uuid)
  to authenticated;

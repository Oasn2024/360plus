-- Clients with many projects, and project deletion with Super Admin approval.
--
-- 1. A client is identified by its representative's email. Creating a project with an email that
--    already belongs to a client attaches the new project to that client instead of making a new one.
--    A client account signed in with that email sees every project of that client automatically.
-- 2. Admins with project access can delete a project that has no active contractors or vendors.
--    A project that does have them can only be deleted by the Super Admin, either directly or by
--    approving an Admin's deletion request. Every deletion is recorded.

-- ---------------------------------------------------------------- clients
create table public.clients (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  rep_name text,
  rep_email text not null check (rep_email = lower(trim(rep_email)) and rep_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now()
);
create unique index clients_rep_email_key on public.clients (rep_email);
alter table public.clients enable row level security;
create policy clients_admin_read on public.clients for select using (is_admin());
-- Clients are created and linked only by the projects trigger below.
revoke insert, update, delete, truncate on public.clients from authenticated, anon;
grant select on public.clients to authenticated;

alter table public.projects add column client_id uuid references public.clients on delete restrict;
create index projects_client_id on public.projects (client_id);
grant select (client_id) on public.projects to authenticated;

-- Existing projects: one client per distinct representative email (latest project's names win).
insert into public.clients (name, rep_name, rep_email, created_by, created_at)
select distinct on (lower(trim(client_rep_email)))
  client_name, client_rep_name, lower(trim(client_rep_email)), created_by, created_at
from public.projects
where client_rep_email is not null and client_rep_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
order by lower(trim(client_rep_email)), created_at desc
on conflict do nothing;
update public.projects p set client_id = c.id, client_rep_email = c.rep_email
from public.clients c where c.rep_email = lower(trim(p.client_rep_email));

-- Attach every new or re-pointed project to the client that owns the representative email,
-- creating the client the first time the email is used. The client is set by the database,
-- never by the app, so a project cannot be attached to someone else's client by hand.
create or replace function public.attach_project_client() returns trigger
language plpgsql security definer set search_path = public as $$
declare c clients;
begin
  if new.client_rep_email is null then
    new.client_id := null;
    return new;
  end if;
  new.client_rep_email := lower(trim(new.client_rep_email));
  select * into c from clients where rep_email = new.client_rep_email;
  if c.id is null then
    insert into clients (name, rep_name, rep_email, created_by)
    values (trim(new.client_name), nullif(trim(coalesce(new.client_rep_name, '')), ''), new.client_rep_email, auth.uid())
    returning * into c;
  end if;
  new.client_id := c.id;
  if new.client_rep_name is null or trim(new.client_rep_name) = '' then new.client_rep_name := c.rep_name; end if;
  return new;
end $$;
create trigger projects_attach_client before insert or update of client_rep_email, client_id on public.projects
  for each row execute function public.attach_project_client();

-- A signed-in client account with the representative's email sees all of that client's projects.
create or replace function public.link_client_accounts() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.client_id is not null then
    insert into project_clients (project_id, user_id)
    select new.id, pr.id from profiles pr
    join clients c on c.id = new.client_id
    where pr.role = 'client' and lower(pr.email) = c.rep_email
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger projects_link_client_accounts after insert or update of client_rep_email, client_id on public.projects
  for each row execute function public.link_client_accounts();

create or replace function public.link_new_client_profile() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.role = 'client' and new.email is not null then
    insert into project_clients (project_id, user_id)
    select p.id, new.id from projects p join clients c on c.id = p.client_id
    where c.rep_email = lower(new.email)
    on conflict do nothing;
  end if;
  return new;
end $$;
create trigger profiles_link_client_projects after insert or update of role on public.profiles
  for each row execute function public.link_new_client_profile();

-- Link client accounts that already exist.
insert into public.project_clients (project_id, user_id)
select p.id, pr.id from public.projects p
join public.clients c on c.id = p.client_id
join public.profiles pr on pr.role = 'client' and lower(pr.email) = c.rep_email
on conflict do nothing;

revoke execute on function public.attach_project_client(), public.link_client_accounts(), public.link_new_client_profile()
  from public, anon, authenticated;

-- ---------------------------------------------------------------- project deletion
-- A contractor or vendor counts as active on a project once assigned, unless their profile was returned.
create or replace function public.project_has_active_vendors(pid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from project_vendors pv join vendors v on v.id = pv.vendor_id
    where pv.project_id = pid and v.status <> 'rejected'
  )
$$;

-- One row per deletion request, and one per direct deletion, kept after the project is gone.
create table public.project_deletions (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references public.projects on delete set null,
  project_name text not null,
  client_name text,
  reason text not null check (length(trim(reason)) > 0),
  had_active_vendors boolean not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_by uuid references public.profiles on delete set null,
  requested_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles on delete set null,
  reviewed_at timestamptz,
  review_note text
);
create unique index project_deletions_one_pending on public.project_deletions (project_id) where status = 'pending';
alter table public.project_deletions enable row level security;
create policy project_deletions_admin_read on public.project_deletions for select using (is_admin());
revoke insert, update, delete, truncate on public.project_deletions from authenticated, anon;
grant select on public.project_deletions to authenticated;

-- Projects are never deleted directly through the API, only through the functions below.
revoke delete, truncate on public.projects from authenticated, anon;

create or replace function public.purge_project(pid uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Unsent emails about this project's reports (completion report, balance reminders).
  delete from outbound_emails
  where sent_at is null and ref_id in (select id from client_reports where project_id = pid);
  delete from projects where id = pid;   -- assignments, visits, reports and client links cascade
end $$;
revoke execute on function public.purge_project(uuid) from public, anon, authenticated;

-- Delete now. Admins: only when no contractor or vendor is active on the project.
-- Super Admin: always.
create or replace function public.delete_project(pid uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = public as $$
declare pr projects; busy boolean;
begin
  perform require(has_perm('projects'), 'No permission to delete projects');
  select * into pr from projects where id = pid for update;
  perform require(pr.id is not null, 'Project not found');
  busy := project_has_active_vendors(pid);
  perform require(not busy or is_super_admin(),
    'This project has active contractors or vendors. Send a deletion request to the Super Admin instead.');
  -- A direct deletion settles any request that was waiting.
  update project_deletions set status = 'approved', reviewed_by = auth.uid(), reviewed_at = now(),
    review_note = 'Deleted directly'
  where project_id = pid and status = 'pending';
  insert into project_deletions (project_id, project_name, client_name, reason, had_active_vendors, status,
    requested_by, reviewed_by, reviewed_at)
  values (pid, pr.name, pr.client_name, coalesce(nullif(trim(p_reason), ''), 'Deleted directly'), busy, 'approved',
    auth.uid(), auth.uid(), now());
  perform purge_project(pid);
end $$;

-- Ask the Super Admin to delete a project that has active contractors or vendors.
create or replace function public.request_project_deletion(pid uuid, p_reason text) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; rid uuid; who text;
begin
  perform require(has_perm('projects'), 'No permission to delete projects');
  perform require(length(trim(coalesce(p_reason, ''))) > 0, 'Give a reason for deleting this project');
  select * into pr from projects where id = pid;
  perform require(pr.id is not null, 'Project not found');
  perform require(not exists (select 1 from project_deletions where project_id = pid and status = 'pending'),
    'A deletion request for this project is already waiting for the Super Admin');
  insert into project_deletions (project_id, project_name, client_name, reason, had_active_vendors, requested_by)
  values (pid, pr.name, pr.client_name, trim(p_reason), project_has_active_vendors(pid), auth.uid())
  returning id into rid;
  select coalesce(full_name, email) into who from profiles where id = auth.uid();
  insert into notifications (user_id, kind, title, body, ref_id)
  select id, 'project_deletion_request', 'Approve project deletion?',
    who || ' asked to delete ' || pr.name || ' (' || pr.client_name || '). Reason: ' || trim(p_reason), rid
  from profiles where role = 'admin' and is_super_admin
  on conflict do nothing;
  return rid;
end $$;

-- Super Admin approves (the project is deleted) or rejects a request.
create or replace function public.review_project_deletion(request uuid, approve boolean, note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare d project_deletions;
begin
  perform require(is_super_admin(), 'Super Admin only');
  select * into d from project_deletions where id = request for update;
  perform require(d.id is not null, 'Request not found');
  perform require(d.status = 'pending', 'This request was already handled');
  update project_deletions set status = case when approve then 'approved' else 'rejected' end,
    reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(trim(coalesce(note, '')), '')
  where id = request;
  if approve and d.project_id is not null then perform purge_project(d.project_id); end if;
  if d.requested_by is not null and d.requested_by <> auth.uid() then
    perform notify(d.requested_by, 'project_deletion_' || case when approve then 'approved' else 'rejected' end,
      case when approve then 'Project deleted' else 'Project deletion declined' end,
      d.project_name || case when approve then ' was deleted with Super Admin approval.'
        else ' was not deleted.' || coalesce(' Note: ' || nullif(trim(coalesce(note, '')), ''), '') end,
      d.id);
  end if;
end $$;

-- Super Admin or the Admin who asked can withdraw a waiting request.
create or replace function public.cancel_project_deletion(request uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d project_deletions;
begin
  select * into d from project_deletions where id = request for update;
  perform require(d.id is not null and (is_super_admin() or (d.requested_by = auth.uid() and is_admin())), 'Request not found');
  perform require(d.status = 'pending', 'This request was already handled');
  update project_deletions set status = 'rejected', reviewed_by = auth.uid(), reviewed_at = now(), review_note = 'Withdrawn'
  where id = request;
end $$;

revoke execute on function public.project_has_active_vendors(uuid) from public, anon, authenticated;
revoke execute on function public.delete_project(uuid, text), public.request_project_deletion(uuid, text),
  public.review_project_deletion(uuid, boolean, text), public.cancel_project_deletion(uuid) from public, anon;
grant execute on function public.delete_project(uuid, text), public.request_project_deletion(uuid, text),
  public.review_project_deletion(uuid, boolean, text), public.cancel_project_deletion(uuid) to authenticated;

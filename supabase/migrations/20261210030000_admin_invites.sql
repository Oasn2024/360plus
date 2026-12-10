-- Pre-approved Admins: when someone on this list signs in for the first time they become an Admin
-- with the listed permissions, without waiting for the Super Admin to promote them.
create table public.admin_invites (
  email text primary key check (email = lower(email)),
  perms jsonb not null default '{"projects": true, "vendors": true, "reports": true, "payments": true}',
  invited_by uuid references public.profiles,
  created_at timestamptz not null default now()
);
alter table public.admin_invites enable row level security;
create policy admin_invites_super on public.admin_invites for all using (is_super_admin()) with check (is_super_admin());

create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_id uuid; inv admin_invites;
begin
  select * into inv from admin_invites where email = lower(new.email);
  if inv.email is not null then
    insert into profiles (id, email, role, perms, phone, phone_verified_at)
    values (new.id, new.email, 'admin', inv.perms, new.phone, new.phone_confirmed_at);
    return new;
  end if;
  select id into v_id from vendors where lower(email) = lower(new.email) and user_id is null;
  insert into profiles (id, email, role, phone, phone_verified_at)
  values (new.id, new.email, case when v_id is null then 'client' else 'vendor' end::app_role,
          new.phone, new.phone_confirmed_at);
  if v_id is not null then update vendors set user_id = new.id where id = v_id; end if;
  return new;
end $$;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

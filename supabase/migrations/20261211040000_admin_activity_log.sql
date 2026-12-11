-- Admin activity log (Dec 11).
-- Every change an Admin makes to a project, whatever its status (active, closed, archived), is
-- recorded with who did it and when: creating and editing projects, inviting and reviewing vendors,
-- BOQs, contracts, mobilization, client reports, completion reports, payments and deletions.
-- Only the Super Admin can read the log. Nobody can edit or delete it through the API.
-- Changes made by vendors, clients and scheduled jobs are not Admin activity and are not logged.

create table public.admin_activity (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor_id uuid references public.profiles on delete set null,
  actor_name text,                     -- kept so the log still reads after an account is removed
  project_id uuid,                     -- no foreign key: entries outlive a deleted project
  project_name text,
  entity text not null,                -- table the change was made in
  entity_id text,
  action text not null check (action in ('insert', 'update', 'delete')),
  summary text not null,
  changes jsonb not null default '{}'  -- {column: [old, new]} for updates
);
create index admin_activity_at on public.admin_activity (at desc);
create index admin_activity_project on public.admin_activity (project_id, at desc);
create index admin_activity_actor on public.admin_activity (actor_id, at desc);

alter table public.admin_activity enable row level security;
create policy admin_activity_super_read on public.admin_activity for select using (is_super_admin());
revoke insert, update, delete, truncate on public.admin_activity from authenticated, anon;
grant select on public.admin_activity to authenticated;

-- Columns that are secret or only bookkeeping, left out of the recorded changes.
create or replace function public.audit_skip_cols() returns text[]
language sql immutable as $$ select array['qr_token', 'created_at', 'created_by'] $$;

create or replace function public.log_admin_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  o jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  n jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  r jsonb := coalesce(n, o);
  pid uuid; pname text; who text; s text; ch jsonb := '{}'; k text; vname text; cur text;
begin
  -- Only Admins' own actions; rows changed as a side effect of another change (cascades,
  -- triggers) are covered by the entry for that change.
  if pg_trigger_depth() > 1 or not is_admin() then return null; end if;

  if tg_op = 'UPDATE' then
    for k in select jsonb_object_keys(n) loop
      if o -> k is distinct from n -> k and k <> all (audit_skip_cols()) then
        ch := ch || jsonb_build_object(k, jsonb_build_array(o -> k, n -> k));
      end if;
    end loop;
    -- Nothing changed, or only the link to a project that was just deleted.
    if ch = '{}' or ch - 'project_id' = '{}' then return null; end if;
  end if;

  pid := case when tg_table_name = 'projects' then (r ->> 'id')::uuid
              when r ? 'project_id' then (r ->> 'project_id')::uuid end;
  -- Rows removed because their project was deleted: the deletion itself is the entry.
  if tg_op = 'DELETE' and pid is not null and not exists (select 1 from projects where id = pid) then return null; end if;
  if tg_table_name = 'projects' then pname := r ->> 'name'; cur := r ->> 'currency';
  elsif pid is not null then select name, currency into pname, cur from projects where id = pid;
  end if;
  if pname is null and tg_table_name = 'project_deletions' then pname := r ->> 'project_name'; end if;
  if tg_table_name = 'project_vendors' then select company into vname from vendors where id = (r ->> 'vendor_id')::uuid; end if;

  s := case tg_table_name
    when 'projects' then case tg_op
      when 'INSERT' then 'Created project (total cost ' || coalesce(cur, '') || ' ' || (r ->> 'value') || ')'
      else case
        when ch ? 'status' then 'Changed project status to ' || (n ->> 'status')
        when ch ? 'value' then 'Changed total project cost from ' || (o ->> 'value') || ' to ' || (n ->> 'value')
        when ch ? 'qr_active' then case when (n ->> 'qr_active')::boolean then 'Turned site QR code on' else 'Turned site QR code off' end
        else 'Edited project details' end end
    when 'project_vendors' then case tg_op
      when 'INSERT' then 'Invited ' || coalesce(vname, 'a vendor') || ' to the project'
      when 'DELETE' then 'Removed ' || coalesce(vname, 'a vendor') || ' from the project'
      else case
        when ch ? 'stage' and n ->> 'stage' = 'contract_to_sign' then 'Approved BOQ of ' || coalesce(vname, 'vendor')
        when ch ? 'stage' and n ->> 'stage' = 'boq_due' then 'Returned BOQ to ' || coalesce(vname, 'vendor')
        when ch ? 'stage' and n ->> 'stage' = 'mobilized' then 'Issued mobilization plan to ' || coalesce(vname, 'vendor')
        when ch ? 'contract_file_path' then 'Uploaded contract pack for ' || coalesce(vname, 'vendor')
        else 'Updated ' || coalesce(vname, 'vendor') || ' assignment' end end
    when 'vendors' then case
      when ch ? 'status' and n ->> 'status' = 'approved' then 'Approved vendor profile of ' || (r ->> 'company')
      when ch ? 'status' and n ->> 'status' = 'rejected' then 'Returned vendor profile of ' || (r ->> 'company')
      else 'Updated vendor ' || (r ->> 'company') end
    when 'client_reports' then case tg_op
      when 'INSERT' then 'Compiled ' || (r ->> 'kind') || ' report for the client (' || (r ->> 'percent_complete') || '% complete)'
      when 'DELETE' then 'Deleted a client report'
      else case
        when ch ? 'issued_at' then 'Issued completion report, balance due ' || coalesce(cur, '') || ' ' || coalesce(n ->> 'balance_due', '0')
        when ch ? 'balance_paid_at' then 'Recorded client balance as paid'
        when ch ? 'payment_approved_at' then 'Approved payment on ' || (r ->> 'kind') || ' report'
        else 'Updated client report' end end
    when 'project_payments' then case tg_op
      when 'INSERT' then 'Recorded payment of ' || coalesce(cur, '') || ' ' || (r ->> 'amount') || ' to ' || (r ->> 'payee')
        || ' (' || (r ->> 'stage') || ')' || case when r ->> 'status' = 'approved' then ', approved' else ', waiting for approval' end
      when 'DELETE' then 'Deleted payment to ' || (r ->> 'payee')
      else case
        when ch ? 'status' then initcap(case n ->> 'status' when 'approved' then 'approved' when 'denied' then 'denied'
          when 'withdrawn' then 'withdrew' else n ->> 'status' end) || ' payment of ' || coalesce(cur, '') || ' '
          || (r ->> 'amount') || ' to ' || (r ->> 'payee') || coalesce(' (' || nullif(n ->> 'review_note', 'Withdrawn') || ')', '')
        else 'Updated payment to ' || (r ->> 'payee') end end
    when 'project_deletions' then case tg_op
      when 'INSERT' then case when r ->> 'status' = 'approved' then 'Deleted project. Reason: ' || (r ->> 'reason')
        else 'Asked the Super Admin to delete the project. Reason: ' || (r ->> 'reason') end
      else case when ch ? 'status' then
        case n ->> 'status' when 'approved' then 'Approved project deletion request'
          else case when n ->> 'review_note' = 'Withdrawn' then 'Withdrew project deletion request' else 'Declined project deletion request' end end
        else 'Updated project deletion request' end end
    else initcap(lower(tg_op)) || ' ' || tg_table_name end;

  select coalesce(nullif(trim(full_name), ''), email) into who from profiles where id = auth.uid();
  insert into admin_activity (actor_id, actor_name, project_id, project_name, entity, entity_id, action, summary, changes)
  values (auth.uid(), who, pid, pname, tg_table_name, r ->> 'id', lower(tg_op), s, ch);
  return null;
end $$;
revoke execute on function public.log_admin_activity() from public, anon, authenticated;

-- regenerate_qr only changes the (unlogged) token; log it explicitly.
create or replace function public.log_qr_regenerated() returns trigger
language plpgsql security definer set search_path = public as $$
declare who text;
begin
  if pg_trigger_depth() > 1 or not is_admin() then return null; end if;
  select coalesce(nullif(trim(full_name), ''), email) into who from profiles where id = auth.uid();
  insert into admin_activity (actor_id, actor_name, project_id, project_name, entity, entity_id, action, summary)
  values (auth.uid(), who, new.id, new.name, 'projects', new.id::text, 'update', 'Regenerated site QR code');
  return null;
end $$;
revoke execute on function public.log_qr_regenerated() from public, anon, authenticated;

-- Project deletions are logged through project_deletions, which also keeps the reason.
create trigger projects_activity after insert or update on public.projects
  for each row execute function public.log_admin_activity();
create trigger projects_qr_activity after update of qr_token on public.projects
  for each row when (old.qr_token is distinct from new.qr_token) execute function public.log_qr_regenerated();
create trigger project_vendors_activity after insert or update or delete on public.project_vendors
  for each row execute function public.log_admin_activity();
create trigger vendors_activity after update on public.vendors
  for each row execute function public.log_admin_activity();
create trigger client_reports_activity after insert or update or delete on public.client_reports
  for each row execute function public.log_admin_activity();
create trigger project_payments_activity after insert or update or delete on public.project_payments
  for each row execute function public.log_admin_activity();
create trigger project_deletions_activity after insert or update on public.project_deletions
  for each row execute function public.log_admin_activity();

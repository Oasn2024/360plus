-- Project payments and expense ledger (Dec 11).
--
-- 1. Any Admin can record a payment on a project: to a contractor or vendor assigned to the project,
--    or a miscellaneous expense. Each payment names the stage of work it belongs to.
-- 2. A payment recorded by an Admin waits for the Super Admin, who approves or denies it.
--    Payments the Super Admin records are approved straight away.
-- 3. Only approved payments count as spent. Remaining budget = the project's total approved cost
--    (projects.value) minus approved payments. The ledger in the web app shows the running balance.
-- Payments are never written directly through the API, only through the functions below,
-- and an approved or denied payment can no longer be changed.

create table public.project_payments (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  category text not null check (category in ('contractor', 'miscellaneous')),
  vendor_id uuid references public.vendors on delete set null,
  payee text not null check (length(trim(payee)) > 0),       -- vendor company, or who was paid for a misc expense
  stage text not null check (length(trim(stage)) > 0),       -- stage of work, e.g. Mobilization, Materials, Final payment
  description text not null check (length(trim(description)) > 0),
  amount numeric(16, 2) not null check (amount > 0),
  paid_on date not null,
  reference text,                                            -- transfer / cheque / receipt number
  receipt_path text,                                         -- optional proof of payment, in the project-docs bucket
  status text not null default 'pending' check (status in ('pending', 'approved', 'denied', 'withdrawn')),
  recorded_by uuid references public.profiles on delete set null,
  recorded_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles on delete set null,
  reviewed_at timestamptz,
  review_note text
);
create index project_payments_project on public.project_payments (project_id, paid_on);
create index project_payments_pending on public.project_payments (recorded_at) where status = 'pending';

alter table public.project_payments enable row level security;
create policy project_payments_admin_read on public.project_payments for select using (is_admin());
revoke insert, update, delete, truncate on public.project_payments from authenticated, anon;
grant select on public.project_payments to authenticated;

create or replace function public.record_payment(
  pid uuid, p_category text, p_vendor uuid, p_payee text, p_stage text, p_description text,
  p_amount numeric, p_paid_on date, p_reference text default null, p_receipt_path text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; v vendors; rid uuid; payee text; who text; auto boolean := is_super_admin();
begin
  perform require(is_admin(), 'Only Admins can record payments');
  select * into pr from projects where id = pid;
  perform require(pr.id is not null, 'Project not found');
  perform require(p_category in ('contractor', 'miscellaneous'), 'Choose contractor/vendor or miscellaneous');
  perform require(coalesce(p_amount, 0) > 0, 'Enter an amount above zero');
  perform require(p_paid_on is not null, 'Enter the payment date');
  perform require(p_paid_on <= current_date + 1, 'The payment date cannot be in the future');
  perform require(length(trim(coalesce(p_stage, ''))) > 0, 'Choose the stage this payment is for');
  perform require(length(trim(coalesce(p_description, ''))) > 0, 'Describe what the payment is for');
  if p_category = 'contractor' then
    select v2.* into v from vendors v2 join project_vendors pv on pv.vendor_id = v2.id
    where v2.id = p_vendor and pv.project_id = pid;
    perform require(v.id is not null, 'Choose a contractor or vendor assigned to this project');
    payee := v.company;
  else
    perform require(length(trim(coalesce(p_payee, ''))) > 0, 'Enter who was paid');
    payee := trim(p_payee);
  end if;
  insert into project_payments (project_id, category, vendor_id, payee, stage, description, amount, paid_on,
    reference, receipt_path, status, recorded_by, reviewed_by, reviewed_at, review_note)
  values (pid, p_category, case when p_category = 'contractor' then v.id end, payee, trim(p_stage), trim(p_description),
    round(p_amount, 2), p_paid_on, nullif(trim(coalesce(p_reference, '')), ''), nullif(trim(coalesce(p_receipt_path, '')), ''),
    case when auto then 'approved' else 'pending' end, auth.uid(),
    case when auto then auth.uid() end, case when auto then now() end, case when auto then 'Recorded by Super Admin' end)
  returning id into rid;
  if not auto then
    select coalesce(full_name, email) into who from profiles where id = auth.uid();
    insert into notifications (user_id, kind, title, body, ref_id)
    select id, 'payment_pending', 'Approve payment?',
      who || ' recorded ' || pr.currency || ' ' || to_char(round(p_amount, 2), 'FM999,999,999,990.00') || ' to ' || payee
        || ' on ' || pr.name || ' (' || trim(p_stage) || '): ' || trim(p_description), rid
    from profiles where role = 'admin' and is_super_admin
    on conflict do nothing;
  end if;
  return rid;
end $$;

-- Super Admin approves or denies a waiting payment.
create or replace function public.review_payment(payment uuid, approve boolean, note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare pay project_payments; pr projects; n text := nullif(trim(coalesce(note, '')), '');
begin
  perform require(is_super_admin(), 'Super Admin only');
  select * into pay from project_payments where id = payment for update;
  perform require(pay.id is not null, 'Payment not found');
  perform require(pay.status = 'pending', 'This payment was already handled');
  perform require(approve or n is not null, 'Give a reason for denying this payment');
  update project_payments set status = case when approve then 'approved' else 'denied' end,
    reviewed_by = auth.uid(), reviewed_at = now(), review_note = n
  where id = payment;
  select * into pr from projects where id = pay.project_id;
  if pay.recorded_by is not null and pay.recorded_by <> auth.uid() then
    perform notify(pay.recorded_by, case when approve then 'payment_approved' else 'payment_denied' end,
      case when approve then 'Payment approved' else 'Payment denied' end,
      pr.currency || ' ' || to_char(pay.amount, 'FM999,999,999,990.00') || ' to ' || pay.payee || ' on ' || pr.name
        || case when approve then ' was approved.' else ' was denied.' end || coalesce(' Note: ' || n, ''),
      pay.id);
  end if;
end $$;

-- The Admin who recorded a waiting payment (or the Super Admin) can withdraw it, e.g. to fix a mistake.
create or replace function public.withdraw_payment(payment uuid) returns void
language plpgsql security definer set search_path = public as $$
declare pay project_payments;
begin
  select * into pay from project_payments where id = payment for update;
  perform require(pay.id is not null and (is_super_admin() or (pay.recorded_by = auth.uid() and is_admin())), 'Payment not found');
  perform require(pay.status = 'pending', 'Only a payment waiting for approval can be withdrawn');
  update project_payments set status = 'withdrawn', reviewed_by = auth.uid(), reviewed_at = now(), review_note = 'Withdrawn'
  where id = payment;
end $$;

revoke execute on function public.record_payment(uuid, text, uuid, text, text, text, numeric, date, text, text),
  public.review_payment(uuid, boolean, text), public.withdraw_payment(uuid) from public, anon;
grant execute on function public.record_payment(uuid, text, uuid, text, text, text, numeric, date, text, text),
  public.review_payment(uuid, boolean, text), public.withdraw_payment(uuid) to authenticated;

-- Any Admin may upload a proof of payment under {project_id}/payments/ in project-docs.
create policy "project docs: admin uploads payment receipts" on storage.objects for insert to authenticated
  with check (bucket_id = 'project-docs' and is_admin() and (storage.foldername(name))[2] = 'payments');

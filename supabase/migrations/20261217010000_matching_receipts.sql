-- Matching receipts (Dec 17, Sal).
--
-- 1. Every payment or expense (project_payments), every capital entry such as a loan (project_capital) and
--    every staff receipt (staff_receipts) must carry an uploaded receipt, and the person recording it must
--    type the total shown on the receipt. That total must equal the entry's amount exactly, to the cent.
--    Payments cannot be recorded, and so cannot go to the Super Admin for approval, without it.
-- 2. Payments already waiting for approval: the Super Admin cannot approve one until a receipt with a
--    matching total is attached (attach_payment_receipt). Their recorders are told in the app.
--    Money already spent (approved payments) is never undone, but any without a matching receipt is
--    flagged in the app until an Admin attaches one. Denied and withdrawn payments are left alone.
-- 3. The Super Admin still sees new payments in the app, but no longer gets an email for each one
--    (payment_pending was removed from the email kinds in dispatch-notifications).
-- 4. Clients can no longer open files in a project's payments/ or capital/ folders.

alter table public.project_payments add column receipt_amount numeric(16, 2);   -- total printed on the receipt
alter table public.project_capital add column receipt_path text,                -- loan agreement / proof of funds, in project-docs
  add column receipt_amount numeric(16, 2);
alter table public.staff_receipts add column receipt_amount numeric(16, 2);
-- New staff receipts must state a matching total; rows from before today are left as they are.
alter table public.staff_receipts add constraint staff_receipts_total_matches
  check (receipt_amount is not null and receipt_amount = amount) not valid;
grant insert (receipt_amount) on public.staff_receipts to authenticated;

-- True when a receipt is attached and its total equals the amount exactly.
create or replace function public.receipt_matches(path text, receipt_amount numeric, amount numeric) returns boolean
language sql immutable as $$
  select length(trim(coalesce(path, ''))) > 0 and receipt_amount is not null and amount is not null
    and round(receipt_amount, 2) = round(amount, 2)
$$;

create or replace function public.require_matching_receipt(path text, folder text, receipt_amount numeric, amount numeric, what text)
returns void language plpgsql set search_path = public as $$
begin
  perform require(length(trim(coalesce(path, ''))) > 0, 'Attach the receipt for this ' || what);
  perform require(path like folder || '%', 'Upload the receipt again');
  perform require(receipt_amount is not null, 'Enter the total shown on the receipt');
  perform require(round(receipt_amount, 2) = round(amount, 2),
    'The receipt total ' || to_char(round(receipt_amount, 2), 'FM999,999,999,990.00') || ' does not match the '
      || what || ' amount ' || to_char(round(amount, 2), 'FM999,999,999,990.00') || '. They must be exactly the same');
end $$;

-- ---------------------------------------------------------------- payments
drop function public.record_payment(uuid, text, uuid, text, text, text, numeric, date, text, text);
create function public.record_payment(
  pid uuid, p_category text, p_vendor uuid, p_payee text, p_stage text, p_description text,
  p_amount numeric, p_paid_on date, p_reference text default null, p_receipt_path text default null,
  p_receipt_amount numeric default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare pr projects; v vendors; rid uuid; payee text; auto boolean := is_super_admin();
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
  perform require_matching_receipt(trim(p_receipt_path), pid::text || '/payments/', p_receipt_amount, p_amount, 'payment');
  insert into project_payments (project_id, category, vendor_id, payee, stage, description, amount, paid_on,
    reference, receipt_path, receipt_amount, status, recorded_by, reviewed_by, reviewed_at, review_note)
  values (pid, p_category, case when p_category = 'contractor' then v.id end, payee, trim(p_stage), trim(p_description),
    round(p_amount, 2), p_paid_on, nullif(trim(coalesce(p_reference, '')), ''), trim(p_receipt_path), round(p_receipt_amount, 2),
    case when auto then 'approved' else 'pending' end, auth.uid(),
    case when auto then auth.uid() end, case when auto then now() end, case when auto then 'Recorded by Super Admin' end)
  returning id into rid;
  if not auto then
    -- In the app only: payment_pending is no longer emailed (see dispatch-notifications).
    insert into notifications (user_id, kind, title, body, ref_id)
    select id, 'payment_pending', 'Approve payment?',
      (select coalesce(full_name, email) from profiles where id = auth.uid()) || ' recorded ' || pr.currency || ' '
        || to_char(round(p_amount, 2), 'FM999,999,999,990.00') || ' to ' || payee
        || ' on ' || pr.name || ' (' || trim(p_stage) || '): ' || trim(p_description) || '. Receipt attached and matches.', rid
    from profiles where role = 'admin' and is_super_admin
    on conflict do nothing;
  end if;
  return rid;
end $$;

-- Super Admin approves or denies a waiting payment. Approval needs a receipt whose total matches.
create or replace function public.review_payment(payment uuid, approve boolean, note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare pay project_payments; pr projects; n text := nullif(trim(coalesce(note, '')), '');
begin
  perform require(is_super_admin(), 'Super Admin only');
  select * into pay from project_payments where id = payment for update;
  perform require(pay.id is not null, 'Payment not found');
  perform require(pay.status = 'pending', 'This payment was already handled');
  perform require(approve or n is not null, 'Give a reason for denying this payment');
  perform require(not approve or receipt_matches(pay.receipt_path, pay.receipt_amount, pay.amount),
    'This payment cannot be approved until a receipt with a total of exactly '
      || to_char(pay.amount, 'FM999,999,999,990.00') || ' is attached');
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

-- Attach (or replace) the receipt on a payment that has none or whose total does not match.
-- Any Admin, on a payment waiting for approval or already approved (money spent), to complete the records.
-- p_receipt_path null keeps the receipt already attached and only records its total.
create or replace function public.attach_payment_receipt(payment uuid, p_receipt_path text, p_receipt_amount numeric) returns void
language plpgsql security definer set search_path = public as $$
declare pay project_payments; path text;
begin
  perform require(is_admin(), 'Admin only');
  select * into pay from project_payments where id = payment for update;
  perform require(pay.id is not null, 'Payment not found');
  perform require(pay.status in ('pending', 'approved'),
    'A receipt can only be added to a payment waiting for approval or already approved');
  path := coalesce(nullif(trim(coalesce(p_receipt_path, '')), ''), pay.receipt_path);
  perform require_matching_receipt(path, pay.project_id::text || '/payments/', p_receipt_amount, pay.amount, 'payment');
  update project_payments set receipt_path = path, receipt_amount = round(p_receipt_amount, 2) where id = payment;
end $$;

revoke execute on function public.require_matching_receipt(text, text, numeric, numeric, text) from public, anon;
revoke execute on function public.record_payment(uuid, text, uuid, text, text, text, numeric, date, text, text, numeric),
  public.attach_payment_receipt(uuid, text, numeric) from public, anon;
grant execute on function public.record_payment(uuid, text, uuid, text, text, text, numeric, date, text, text, numeric),
  public.attach_payment_receipt(uuid, text, numeric) to authenticated;

-- Payments already waiting: tell each recorder which ones need a matching receipt before they can be approved.
insert into notifications (user_id, kind, title, body, ref_id)
select x.recorded_by, 'payment_receipt_needed', 'Attach a matching receipt',
  'Your payment of ' || pr.currency || ' ' || to_char(x.amount, 'FM999,999,999,990.00') || ' to ' || x.payee || ' on ' || pr.name
    || ' cannot be approved until you attach a receipt whose total is exactly the same amount.', x.id
from project_payments x join projects pr on pr.id = x.project_id
where x.status = 'pending' and x.recorded_by is not null and not receipt_matches(x.receipt_path, x.receipt_amount, x.amount);
-- Approved payments (money already spent) without a matching receipt: tell whoever recorded them.
insert into notifications (user_id, kind, title, body, ref_id)
select x.recorded_by, 'payment_receipt_needed', 'Attach a matching receipt',
  'Your approved payment of ' || pr.currency || ' ' || to_char(x.amount, 'FM999,999,999,990.00') || ' to ' || x.payee || ' on ' || pr.name
    || ' has no receipt with a matching total. Attach one on the project page.', x.id
from project_payments x join projects pr on pr.id = x.project_id
where x.status = 'approved' and x.recorded_by is not null and not receipt_matches(x.receipt_path, x.receipt_amount, x.amount);

-- ---------------------------------------------------------------- capital (loans, company cash, other)
drop function public.save_capital(uuid, uuid, text, text, numeric, numeric, integer, date, text);
create function public.save_capital(
  cap uuid, pid uuid, p_source text, p_lender text, p_amount numeric,
  p_interest_rate numeric default 0, p_repayment_months integer default null, p_start_date date default null, p_notes text default null,
  p_receipt_path text default null, p_receipt_amount numeric default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare rid uuid; loan boolean := p_source in ('bank_loan', 'individual_loan'); path text;
begin
  perform require(is_admin(), 'Admin only');
  perform require(exists (select 1 from projects where id = pid), 'Project not found');
  perform require(p_source in ('bank_loan', 'individual_loan', 'company_cash', 'other'), 'Choose where the money came from');
  perform require(coalesce(p_amount, 0) > 0, 'Enter an amount above zero');
  perform require(coalesce(p_interest_rate, 0) between 0 and 100, 'Interest rate must be between 0 and 100% a year');
  perform require(p_repayment_months is null or p_repayment_months between 1 and 600, 'Repayment period must be 1 to 600 months');
  perform require(not loan or p_repayment_months is not null, 'Enter the repayment period for a loan');
  perform require(p_source <> 'bank_loan' or length(trim(coalesce(p_lender, ''))) > 0, 'Enter the bank');
  perform require(p_source <> 'individual_loan' or length(trim(coalesce(p_lender, ''))) > 0, 'Enter who lent the money');
  path := nullif(trim(coalesce(p_receipt_path, '')), '');
  if path is null and cap is not null then
    select receipt_path into path from project_capital where id = cap and project_id = pid;
  end if;
  perform require_matching_receipt(path, pid::text || '/capital/', p_receipt_amount, p_amount,
    case when loan then 'loan' else 'capital entry' end);
  if cap is null then
    insert into project_capital (project_id, source, lender, amount, interest_rate, repayment_months, start_date, notes,
      receipt_path, receipt_amount, created_by)
    values (pid, p_source, nullif(trim(coalesce(p_lender, '')), ''), round(p_amount, 2),
      case when p_source = 'company_cash' then 0 else coalesce(p_interest_rate, 0) end,
      p_repayment_months, p_start_date, nullif(trim(coalesce(p_notes, '')), ''), path, round(p_receipt_amount, 2), auth.uid())
    returning id into rid;
  else
    update project_capital set source = p_source, lender = nullif(trim(coalesce(p_lender, '')), ''), amount = round(p_amount, 2),
      interest_rate = case when p_source = 'company_cash' then 0 else coalesce(p_interest_rate, 0) end,
      repayment_months = p_repayment_months, start_date = p_start_date, notes = nullif(trim(coalesce(p_notes, '')), ''),
      receipt_path = path, receipt_amount = round(p_receipt_amount, 2), updated_at = now()
    where id = cap and project_id = pid
    returning id into rid;
    perform require(rid is not null, 'Capital entry not found');
  end if;
  return rid;
end $$;
revoke execute on function public.save_capital(uuid, uuid, text, text, numeric, numeric, integer, date, text, text, numeric) from public, anon;
grant execute on function public.save_capital(uuid, uuid, text, text, numeric, numeric, integer, date, text, text, numeric) to authenticated;

-- ---------------------------------------------------------------- storage
-- Any Admin may upload capital receipts / loan agreements under {project_id}/capital/ in project-docs.
create policy "project docs: admin uploads capital receipts" on storage.objects for insert to authenticated
  with check (bucket_id = 'project-docs' and is_admin() and (storage.foldername(name))[2] = 'capital');
-- Clients keep reading their project's documents, but never payment or capital receipts.
drop policy "project docs: admin or client reads" on storage.objects;
create policy "project docs: admin or client reads" on storage.objects for select to authenticated
  using (bucket_id = 'project-docs' and (is_admin() or (client_can_see(((storage.foldername(name))[1])::uuid)
    and coalesce((storage.foldername(name))[2], '') not in ('payments', 'capital'))));

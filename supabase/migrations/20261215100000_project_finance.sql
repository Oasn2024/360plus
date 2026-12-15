-- Project finance (Dec 15). Admin only: clients and vendors never see any of it.
--
-- 1. Capital: how each project is funded. Each entry is a bank loan, an individual loan, company cash
--    or another source, with the amount, the yearly interest rate and the repayment period in months.
--    Interest is simple interest: amount x rate / 100 x months / 12. Company cash carries no interest.
-- 2. Plan: the projected labor, materials/expenses, admin and other costs of the project, used for the
--    projected profit.
-- 3. Actual costs come from the existing payments ledger (project_payments): only approved payments count.
--    Each payment gets a cost type (labor, expense, admin, other). When none is set, payments to a
--    contractor count as labor and miscellaneous payments as expenses.
-- Profit = total project cost (projects.value) - approved payments - interest.
-- Projected profit = total project cost - for each cost type the larger of planned and actual - interest.
-- Every change goes through the functions below and is written to the Admin activity log.

create table public.project_capital (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects on delete cascade,
  source text not null check (source in ('bank_loan', 'individual_loan', 'company_cash', 'other')),
  lender text,                                               -- bank, person or note on where the money came from
  amount numeric(16, 2) not null check (amount > 0),
  interest_rate numeric(7, 3) not null default 0 check (interest_rate >= 0 and interest_rate <= 100),  -- % per year
  repayment_months integer check (repayment_months between 1 and 600),
  start_date date,                                           -- when the money was received / repayment starts
  notes text,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index project_capital_project on public.project_capital (project_id);

create table public.project_finance (
  project_id uuid primary key references public.projects on delete cascade,
  projected_labor numeric(16, 2) not null default 0 check (projected_labor >= 0),
  projected_expenses numeric(16, 2) not null default 0 check (projected_expenses >= 0),
  projected_admin numeric(16, 2) not null default 0 check (projected_admin >= 0),
  projected_other numeric(16, 2) not null default 0 check (projected_other >= 0),
  notes text,
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now()
);

alter table public.project_payments add column cost_type text check (cost_type in ('labor', 'expense', 'admin', 'other'));

alter table public.project_capital enable row level security;
alter table public.project_finance enable row level security;
create policy project_capital_admin_read on public.project_capital for select using (is_admin());
create policy project_finance_admin_read on public.project_finance for select using (is_admin());
revoke insert, update, delete, truncate on public.project_capital, public.project_finance from authenticated, anon;
grant select on public.project_capital, public.project_finance to authenticated;

-- Interest owed on one capital entry.
create or replace function public.capital_interest(c project_capital) returns numeric
language sql immutable as $$
  select case when c.source = 'company_cash' or c.repayment_months is null then 0
    else round(c.amount * c.interest_rate / 100 * c.repayment_months / 12, 2) end
$$;

-- Add (cap is null) or change a capital entry.
create or replace function public.save_capital(
  cap uuid, pid uuid, p_source text, p_lender text, p_amount numeric,
  p_interest_rate numeric default 0, p_repayment_months integer default null, p_start_date date default null, p_notes text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare rid uuid; loan boolean := p_source in ('bank_loan', 'individual_loan');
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
  if cap is null then
    insert into project_capital (project_id, source, lender, amount, interest_rate, repayment_months, start_date, notes, created_by)
    values (pid, p_source, nullif(trim(coalesce(p_lender, '')), ''), round(p_amount, 2),
      case when p_source = 'company_cash' then 0 else coalesce(p_interest_rate, 0) end,
      p_repayment_months, p_start_date, nullif(trim(coalesce(p_notes, '')), ''), auth.uid())
    returning id into rid;
  else
    update project_capital set source = p_source, lender = nullif(trim(coalesce(p_lender, '')), ''), amount = round(p_amount, 2),
      interest_rate = case when p_source = 'company_cash' then 0 else coalesce(p_interest_rate, 0) end,
      repayment_months = p_repayment_months, start_date = p_start_date, notes = nullif(trim(coalesce(p_notes, '')), ''),
      updated_at = now()
    where id = cap and project_id = pid
    returning id into rid;
    perform require(rid is not null, 'Capital entry not found');
  end if;
  return rid;
end $$;

create or replace function public.delete_capital(cap uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(is_admin(), 'Admin only');
  delete from project_capital where id = cap;
  perform require(found, 'Capital entry not found');
end $$;

create or replace function public.save_finance_plan(
  pid uuid, p_labor numeric, p_expenses numeric, p_admin numeric, p_other numeric, p_notes text default null
) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(is_admin(), 'Admin only');
  perform require(exists (select 1 from projects where id = pid), 'Project not found');
  perform require(least(coalesce(p_labor, 0), coalesce(p_expenses, 0), coalesce(p_admin, 0), coalesce(p_other, 0)) >= 0,
    'Projected costs cannot be negative');
  insert into project_finance (project_id, projected_labor, projected_expenses, projected_admin, projected_other, notes, updated_by)
  values (pid, round(coalesce(p_labor, 0), 2), round(coalesce(p_expenses, 0), 2), round(coalesce(p_admin, 0), 2),
    round(coalesce(p_other, 0), 2), nullif(trim(coalesce(p_notes, '')), ''), auth.uid())
  on conflict (project_id) do update set projected_labor = excluded.projected_labor, projected_expenses = excluded.projected_expenses,
    projected_admin = excluded.projected_admin, projected_other = excluded.projected_other, notes = excluded.notes,
    updated_by = excluded.updated_by, updated_at = now();
end $$;

-- Sort a payment into labor, expense, admin or other. Works whatever the payment's status;
-- the amount and approval are untouched.
create or replace function public.set_payment_cost_type(payment uuid, p_cost_type text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require(is_admin(), 'Admin only');
  perform require(p_cost_type in ('labor', 'expense', 'admin', 'other'), 'Choose labor, expense, admin or other');
  update project_payments set cost_type = p_cost_type where id = payment;
  perform require(found, 'Payment not found');
end $$;

-- Finance totals for every project, for the project list. Empty for anyone but an Admin.
create or replace function public.project_finance_summary()
returns table (project_id uuid, capital numeric, interest numeric, spent numeric, projected_cost numeric,
  profit numeric, projected_profit numeric)
language sql stable security definer set search_path = public as $$
  with cap as (
    select c.project_id, sum(c.amount) capital, sum(capital_interest(c)) interest from project_capital c group by 1
  ), paid as (
    select x.project_id, coalesce(x.cost_type, case when x.category = 'contractor' then 'labor' else 'expense' end) t, sum(x.amount) amt
    from project_payments x where x.status = 'approved' group by 1, 2
  ), act as (
    select paid.project_id, sum(amt) spent,
      sum(amt) filter (where t = 'labor') labor, sum(amt) filter (where t = 'expense') expenses,
      sum(amt) filter (where t = 'admin') adm, sum(amt) filter (where t = 'other') other
    from paid group by 1
  )
  select p.id, coalesce(cap.capital, 0), coalesce(cap.interest, 0), coalesce(act.spent, 0),
    greatest(coalesce(f.projected_labor, 0), coalesce(act.labor, 0)) + greatest(coalesce(f.projected_expenses, 0), coalesce(act.expenses, 0))
      + greatest(coalesce(f.projected_admin, 0), coalesce(act.adm, 0)) + greatest(coalesce(f.projected_other, 0), coalesce(act.other, 0)),
    p.value - coalesce(act.spent, 0) - coalesce(cap.interest, 0),
    p.value - coalesce(cap.interest, 0)
      - (greatest(coalesce(f.projected_labor, 0), coalesce(act.labor, 0)) + greatest(coalesce(f.projected_expenses, 0), coalesce(act.expenses, 0))
      + greatest(coalesce(f.projected_admin, 0), coalesce(act.adm, 0)) + greatest(coalesce(f.projected_other, 0), coalesce(act.other, 0)))
  from projects p
  left join cap on cap.project_id = p.id
  left join act on act.project_id = p.id
  left join project_finance f on f.project_id = p.id
  where is_admin()
$$;

revoke execute on function public.save_capital(uuid, uuid, text, text, numeric, numeric, integer, date, text),
  public.delete_capital(uuid), public.save_finance_plan(uuid, numeric, numeric, numeric, numeric, text),
  public.set_payment_cost_type(uuid, text), public.project_finance_summary() from public, anon;
grant execute on function public.save_capital(uuid, uuid, text, text, numeric, numeric, integer, date, text),
  public.delete_capital(uuid), public.save_finance_plan(uuid, numeric, numeric, numeric, numeric, text),
  public.set_payment_cost_type(uuid, text), public.project_finance_summary() to authenticated;

-- Admin activity log entries for finance changes, in the same table as every other Admin change.
create or replace function public.log_finance_activity() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; pid uuid; pname text; cur text; who text; s text; src text; eid text;
begin
  if not is_admin() then return null; end if;
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  pid := r.project_id;
  select name, currency into pname, cur from projects where id = pid;
  if pname is null then return null; end if;  -- removed together with its project
  if tg_table_name = 'project_capital' then
    src := case r.source when 'bank_loan' then 'bank loan' when 'individual_loan' then 'individual loan'
      when 'company_cash' then 'company cash' else 'other capital' end || coalesce(' from ' || r.lender, '');
    s := case tg_op when 'INSERT' then 'Added ' when 'UPDATE' then 'Changed ' else 'Removed ' end
      || src || ': ' || cur || ' ' || r.amount
      || case when r.source <> 'company_cash' and r.interest_rate > 0 then ' at ' || trim_scale(r.interest_rate) || '% a year' else '' end
      || coalesce(' over ' || r.repayment_months || ' months', '');
    eid := r.id::text;
  else
    eid := pid::text;
    s := 'Updated projected costs: labor ' || r.projected_labor || ', expenses ' || r.projected_expenses
      || ', admin ' || r.projected_admin || ', other ' || r.projected_other;
  end if;
  select coalesce(nullif(trim(full_name), ''), email) into who from profiles where id = auth.uid();
  insert into admin_activity (actor_id, actor_name, project_id, project_name, entity, entity_id, action, summary)
  values (auth.uid(), who, pid, pname, tg_table_name, eid, lower(tg_op), s);
  return null;
end $$;
revoke execute on function public.log_finance_activity() from public, anon, authenticated;

create trigger project_capital_activity after insert or update or delete on public.project_capital
  for each row execute function public.log_finance_activity();
create trigger project_finance_activity after insert or update on public.project_finance
  for each row execute function public.log_finance_activity();

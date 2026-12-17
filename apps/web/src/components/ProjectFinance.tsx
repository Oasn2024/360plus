import { useEffect, useState } from "react";
import { errText, fmtDate, money, receiptMatches, receiptTotalError, signedUrl, supabase, uploadReceipt, type Project } from "../lib/supabase";

export type CapitalSource = "bank_loan" | "individual_loan" | "company_cash" | "other";
export type CostType = "labor" | "expense" | "admin" | "other";
type Capital = {
  id: string; source: CapitalSource; lender: string | null; amount: number; interest_rate: number;
  repayment_months: number | null; start_date: string | null; notes: string | null;
  receipt_path: string | null; receipt_amount: number | null;
};
type Plan = { projected_labor: number; projected_expenses: number; projected_admin: number; projected_other: number; notes: string | null };
type Pay = { id: string; payee: string; stage: string; description: string; amount: number; paid_on: string;
  category: "contractor" | "miscellaneous"; cost_type: CostType | null };

export const SOURCE_LABEL: Record<CapitalSource, string> = {
  bank_loan: "Bank loan", individual_loan: "Individual loan", company_cash: "Company cash", other: "Other capital",
};
export const COST_LABEL: Record<CostType, string> = {
  labor: "Labor", expense: "Materials and expenses", admin: "Admin payments", other: "Other payments",
};
const PLAN_KEY: Record<CostType, keyof Plan> = {
  labor: "projected_labor", expense: "projected_expenses", admin: "projected_admin", other: "projected_other",
};
const COSTS: CostType[] = ["labor", "expense", "admin", "other"];
const SOURCES: CapitalSource[] = ["bank_loan", "individual_loan", "company_cash", "other"];

// Same rules as the database (capital_interest, project_finance_summary).
export const interestOf = (c: Pick<Capital, "source" | "amount" | "interest_rate" | "repayment_months">) =>
  c.source === "company_cash" || !c.repayment_months ? 0 : Math.round(Number(c.amount) * Number(c.interest_rate) / 100 * c.repayment_months / 12 * 100) / 100;
const costTypeOf = (x: Pay): CostType => x.cost_type ?? (x.category === "contractor" ? "labor" : "expense");
function addMonths(d: string, m: number) {
  const t = new Date(d + "T00:00:00"); t.setMonth(t.getMonth() + m); return t.toISOString().slice(0, 10);
}

// Project finance, Admin only: where the capital came from, what it costs in interest, what has been spent
// (approved payments from the ledger, by cost type), and the profit now and projected.
export default function ProjectFinance({ p }: { p: Project }) {
  const [caps, setCaps] = useState<Capital[]>([]);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [pays, setPays] = useState<Pay[]>([]);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<Capital | "new" | null>(null);
  const [source, setSource] = useState<CapitalSource>("bank_loan");
  const [editPlan, setEditPlan] = useState(false);

  async function load() {
    const [c, f, x] = await Promise.all([
      supabase.from("project_capital").select("id,source,lender,amount,interest_rate,repayment_months,start_date,notes,receipt_path,receipt_amount")
        .eq("project_id", p.id).order("created_at"),
      supabase.from("project_finance").select("projected_labor,projected_expenses,projected_admin,projected_other,notes")
        .eq("project_id", p.id).maybeSingle(),
      supabase.from("project_payments").select("id,payee,stage,description,amount,paid_on,category,cost_type")
        .eq("project_id", p.id).eq("status", "approved").order("paid_on", { ascending: false }),
    ]);
    const error = c.error ?? f.error ?? x.error;
    if (error) return setMsg({ t: errText(error), err: true });
    setCaps((c.data ?? []) as Capital[]); setPlan((f.data ?? null) as Plan | null); setPays((x.data ?? []) as Pay[]);
  }
  useEffect(() => { load(); }, [p.id]);

  async function call(fn: () => PromiseLike<{ error: unknown }>, ok: string) {
    setBusy(true); setMsg(null);
    const { error } = await fn();
    setBusy(false);
    if (error) { setMsg({ t: errText(error), err: true }); return false; }
    setMsg({ t: ok }); await load(); return true;
  }

  async function saveCapital(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const months = String(f.get("months") || "");
    const ed = editing && editing !== "new" ? editing : null;
    const file = f.get("receipt") as File | null;
    if ((!file || !file.size) && !ed?.receipt_path) return setMsg({ t: "Attach the receipt or loan agreement for this entry.", err: true });
    const mismatch = receiptTotalError(f.get("amount"), f.get("receipt_amount"), p.currency);
    if (mismatch) return setMsg({ t: mismatch, err: true });
    let path: string | null = null;
    if (file && file.size) {
      setBusy(true); setMsg(null);
      try { path = await uploadReceipt(p.id, "capital", file); }
      catch (err) { setBusy(false); return setMsg({ t: errText(err), err: true }); }
    }
    const ok = await call(() => supabase.rpc("save_capital", {
      cap: editing && editing !== "new" ? editing.id : null, pid: p.id, p_source: source,
      p_lender: String(f.get("lender") || "") || null, p_amount: Number(f.get("amount")),
      p_interest_rate: source === "company_cash" ? 0 : Number(f.get("rate") || 0),
      p_repayment_months: months ? Number(months) : null, p_start_date: String(f.get("start") || "") || null,
      p_notes: String(f.get("notes") || "") || null,
      p_receipt_path: path, p_receipt_amount: Number(f.get("receipt_amount")),
    }), editing === "new" ? "Capital added." : "Capital updated.");
    if (ok) setEditing(null);
  }

  async function savePlan(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const ok = await call(() => supabase.rpc("save_finance_plan", {
      pid: p.id, p_labor: Number(f.get("labor") || 0), p_expenses: Number(f.get("expenses") || 0),
      p_admin: Number(f.get("admin") || 0), p_other: Number(f.get("other") || 0), p_notes: String(f.get("notes") || "") || null,
    }), "Projected costs saved.");
    if (ok) setEditPlan(false);
  }

  function startEdit(c: Capital | "new") {
    setEditing(c); setSource(c === "new" ? "bank_loan" : c.source); setMsg(null);
  }

  const cur = p.currency;
  const m = (v: number) => money(v, cur);
  const capital = caps.reduce((s, c) => s + Number(c.amount), 0);
  const bySource = new Map<CapitalSource, number>();
  caps.forEach((c) => bySource.set(c.source, (bySource.get(c.source) ?? 0) + Number(c.amount)));
  const interest = caps.reduce((s, c) => s + interestOf(c), 0);
  const loans = caps.filter((c) => c.source === "bank_loan" || c.source === "individual_loan" || interestOf(c) > 0);
  const toRepay = loans.reduce((s, c) => s + Number(c.amount) + interestOf(c), 0);
  const actual = new Map<CostType, number>(COSTS.map((t) => [t, 0]));
  pays.forEach((x) => actual.set(costTypeOf(x), actual.get(costTypeOf(x))! + Number(x.amount)));
  const spent = pays.reduce((s, x) => s + Number(x.amount), 0);
  const planned = (t: CostType) => Number(plan?.[PLAN_KEY[t]] ?? 0);
  const projectedCost = COSTS.reduce((s, t) => s + Math.max(planned(t), actual.get(t)!), 0);
  const profit = Number(p.value) - spent - interest;
  const projectedProfit = Number(p.value) - projectedCost - interest;
  const margin = p.value ? Math.round((projectedProfit / Number(p.value)) * 1000) / 10 : 0;
  const cash = capital - spent;
  const ed = editing && editing !== "new" ? editing : null;
  const loanSource = source === "bank_loan" || source === "individual_loan";

  return (
    <>
      <h2>Capital and profit <span className="small mute">· Admin only</span></h2>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
      <div className="facts">
        <div><span>Capital raised</span><b>{m(capital)}</b></div>
        <div><span>Interest on loans</span><b>{m(interest)}</b></div>
        <div><span>Capital left (raised − spent)</span><b className={cash < 0 ? "bad-t" : ""}>{m(cash)}</b></div>
        <div><span>Profit so far</span><b className={profit < 0 ? "bad-t" : "ok-t"}>{m(profit)}</b></div>
        <div><span>Projected profit</span><b className={projectedProfit < 0 ? "bad-t" : "ok-t"}>{m(projectedProfit)}</b></div>
        <div><span>Projected margin</span><b className={margin < 0 ? "bad-t" : ""}>{margin}%</b></div>
      </div>
      <p className="small mute">Profit so far = total project cost {m(p.value)} − approved payments {m(spent)} − interest {m(interest)}.
        Projected profit uses, for each cost type, the larger of the projected and the actual amount.</p>

      <div className="cols">
        <div>
          <h3>Capital raised</h3>
          <table><tbody>
            {SOURCES.map((s) => <tr key={s}><td>{SOURCE_LABEL[s]}</td><td className="num">{m(bySource.get(s) ?? 0)}</td></tr>)}
            <tr><td><b>Total capital</b></td><td className="num"><b>{m(capital)}</b></td></tr>
            <tr><td>Interest</td><td className="num">{m(interest)}</td></tr>
            <tr><td>Loans to repay (with interest)</td><td className="num">{m(toRepay)}</td></tr>
          </tbody></table>
        </div>
        <div>
          <h3>Costs: projected and actual</h3>
          <table>
            <thead><tr><th></th><th className="num">Projected</th><th className="num">Actual</th></tr></thead>
            <tbody>
              {COSTS.map((t) => <tr key={t}><td>{COST_LABEL[t]}</td><td className="num">{m(planned(t))}</td>
                <td className={`num ${actual.get(t)! > planned(t) && planned(t) > 0 ? "bad-t" : ""}`}>{m(actual.get(t)!)}</td></tr>)}
              <tr><td>Interest</td><td className="num">{m(interest)}</td><td className="num">{m(interest)}</td></tr>
              <tr><td><b>Total cost</b></td><td className="num"><b>{m(COSTS.reduce((s, t) => s + planned(t), 0) + interest)}</b></td>
                <td className="num"><b>{m(spent + interest)}</b></td></tr>
            </tbody>
          </table>
          {plan?.notes && <p className="small mute">{plan.notes}</p>}
        </div>
      </div>

      <h3>Capital sources and repayment</h3>
      <div className="scroll"><table>
        <thead><tr><th>Source</th><th className="num">Amount</th><th className="num">Interest</th><th>Repayment</th>
          <th className="num">Total to repay</th><th className="num">Monthly</th><th></th></tr></thead>
        <tbody>{caps.map((c) => {
          const i = interestOf(c), total = Number(c.amount) + i, isLoan = c.source !== "company_cash";
          return (
            <tr key={c.id}>
              <td><b>{SOURCE_LABEL[c.source]}</b>{c.lender && <div className="small">{c.lender}</div>}
                {c.notes && <div className="small mute">{c.notes}</div>}
                {c.receipt_path && <button className="link small" onClick={async () => {
                  const url = await signedUrl("project-docs", c.receipt_path!);
                  if (url) window.open(url, "_blank", "noopener"); else setMsg({ t: "Could not open the receipt", err: true });
                }}>Receipt</button>}
                {!receiptMatches(c) && <div className="small bad-t">{c.receipt_path ? "Receipt total not confirmed" : "No receipt"}: edit to attach one</div>}</td>
              <td className="num nowrap">{m(c.amount)}</td>
              <td className="num nowrap">{isLoan && Number(c.interest_rate) > 0 ? <>{m(i)}<div className="small mute">{Number(c.interest_rate)}% a year</div></> : <span className="mute">—</span>}</td>
              <td className="nowrap">{c.repayment_months ? <>{c.repayment_months} months
                {c.start_date && <div className="small mute">{fmtDate(c.start_date)} to {fmtDate(addMonths(c.start_date, c.repayment_months))}</div>}</>
                : <span className="mute">—</span>}</td>
              <td className="num nowrap">{isLoan ? m(total) : <span className="mute">—</span>}</td>
              <td className="num nowrap">{isLoan && c.repayment_months ? m(total / c.repayment_months) : <span className="mute">—</span>}</td>
              <td><div className="row-btns tight">
                <button className="small ghost" disabled={busy} onClick={() => startEdit(c)}>Edit</button>
                <button className="small danger" disabled={busy}
                  onClick={() => call(() => supabase.rpc("delete_capital", { cap: c.id }), "Capital entry removed.")}>Remove</button>
              </div></td>
            </tr>);
        })}
          {!caps.length && <tr><td colSpan={7} className="mute">No capital recorded yet. Add the bank loans, individual loans and company cash that fund this project.</td></tr>}
        </tbody>
      </table></div>

      {editing ? (
        <form key={ed?.id ?? "new"} onSubmit={saveCapital} className="panel grid-form">
          <label>Source<select value={source} onChange={(e) => setSource(e.target.value as CapitalSource)}>
            {SOURCES.map((s) => <option key={s} value={s}>{SOURCE_LABEL[s]}</option>)}
          </select></label>
          <label>{source === "bank_loan" ? "Bank" : source === "individual_loan" ? "Lender" : "From (optional)"}
            <input name="lender" defaultValue={ed?.lender ?? ""} required={loanSource} /></label>
          <label>Amount ({cur})<input name="amount" type="number" min="0.01" step="0.01" required defaultValue={ed?.amount ?? ""} /></label>
          {source !== "company_cash" && <label>Interest rate (% a year)<input name="rate" type="number" min="0" max="100" step="0.001" defaultValue={ed?.interest_rate ?? 0} /></label>}
          <label>Repayment period (months){!loanSource && " (optional)"}<input name="months" type="number" min="1" max="600" step="1" required={loanSource} defaultValue={ed?.repayment_months ?? ""} /></label>
          <label>Received on (optional)<input name="start" type="date" defaultValue={ed?.start_date ?? ""} /></label>
          <label>Receipt or loan agreement{ed?.receipt_path ? " (leave empty to keep the one attached)" : ""}
            <input name="receipt" type="file" accept=".pdf,image/*" required={!ed?.receipt_path} /></label>
          <label>Total on the receipt ({cur})<input name="receipt_amount" type="number" min="0.01" step="0.01" required
            defaultValue={ed?.receipt_amount ?? ""} /></label>
          <label className="span">Notes (optional)<input name="notes" defaultValue={ed?.notes ?? ""} placeholder="e.g. secured against equipment, repaid monthly" /></label>
          <p className="span small mute">The total on the receipt must be exactly the same as the amount.
            Interest is simple interest: amount × rate × months ÷ 12. Company cash carries no interest.</p>
          <div className="span row-btns">
            <button disabled={busy}>{editing === "new" ? "Add capital" : "Save changes"}</button>
            <button type="button" className="ghost" onClick={() => setEditing(null)}>Cancel</button>
          </div>
        </form>
      ) : editPlan ? (
        <form onSubmit={savePlan} className="panel grid-form">
          {COSTS.map((t) => <label key={t}>Projected {COST_LABEL[t].toLowerCase()} ({cur})
            <input name={t === "expense" ? "expenses" : t} type="number" min="0" step="0.01" defaultValue={planned(t) || ""} /></label>)}
          <label className="span">Notes (optional)<input name="notes" defaultValue={plan?.notes ?? ""} /></label>
          <div className="span row-btns">
            <button disabled={busy}>Save projected costs</button>
            <button type="button" className="ghost" onClick={() => setEditPlan(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <div className="row-btns">
          <button className="ghost" onClick={() => startEdit("new")}>Add capital</button>
          <button className="ghost" onClick={() => { setEditPlan(true); setMsg(null); }}>Set projected costs</button>
          <button className="ghost" disabled={busy} onClick={() => { setMsg(null); load(); }}>Refresh</button>
        </div>)}

      <details>
        <summary>Sort approved payments by cost type ({pays.length})</summary>
        <p className="small mute">Payments to contractors count as labor and miscellaneous payments as materials and expenses until you choose otherwise.</p>
        <div className="scroll"><table>
          <thead><tr><th>Date</th><th>Paid to</th><th>What for</th><th className="num">Amount</th><th>Cost type</th></tr></thead>
          <tbody>{pays.map((x) => (
            <tr key={x.id}>
              <td className="nowrap">{fmtDate(x.paid_on)}</td>
              <td><b>{x.payee}</b><div className="small mute">{x.stage}</div></td>
              <td>{x.description}</td>
              <td className="num nowrap">{m(x.amount)}</td>
              <td><select value={costTypeOf(x)} disabled={busy} aria-label={`Cost type for ${x.payee}`}
                onChange={(e) => call(() => supabase.rpc("set_payment_cost_type", { payment: x.id, p_cost_type: e.target.value }), "Cost type updated.")}>
                {COSTS.map((t) => <option key={t} value={t}>{COST_LABEL[t]}</option>)}
              </select></td>
            </tr>))}
            {!pays.length && <tr><td colSpan={5} className="mute">No approved payments yet.</td></tr>}
          </tbody>
        </table></div>
      </details>
    </>
  );
}

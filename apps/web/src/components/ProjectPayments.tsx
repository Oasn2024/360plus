import { Fragment, useEffect, useState } from "react";
import { useAuth } from "../lib/auth";
import {
  budget, errText, fmtDate, money, PAYMENT_COLS, PAYMENT_STAGES, PAYMENT_STATUS, personName, receiptMatches, receiptTotalError,
  signedUrl, supabase, uploadReceipt, type Payment, type Project,
} from "../lib/supabase";

type VendorOpt = { id: string; company: string; boq: number | null };

// Payments on one project. Any Admin records a payment to a contractor/vendor or a miscellaneous expense.
// The Super Admin approves or denies it; only approved payments are deducted from the total project cost.
// Every payment needs an uploaded receipt whose total equals the amount exactly, before it can be recorded
// or approved. The database enforces the same rules (record_payment, review_payment, attach_payment_receipt).
export default function ProjectPayments({ p, vendors }: { p: Project; vendors: VendorOpt[] }) {
  const { profile } = useAuth();
  const [rows, setRows] = useState<Payment[]>([]);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [category, setCategory] = useState<"contractor" | "miscellaneous">(vendors.length ? "contractor" : "miscellaneous");
  const [showForm, setShowForm] = useState(false);
  const [attachFor, setAttachFor] = useState<string | null>(null);
  const isSuper = !!profile?.is_super_admin;

  async function load() {
    const { data, error } = await supabase.from("project_payments").select(PAYMENT_COLS)
      .eq("project_id", p.id).order("paid_on", { ascending: false }).order("recorded_at", { ascending: false });
    if (error) setMsg({ t: errText(error), err: true }); else setRows((data ?? []) as unknown as Payment[]);
  }
  useEffect(() => { load(); }, [p.id]);

  async function call(fn: () => PromiseLike<{ error: unknown }>, ok: string) {
    setBusy(true); setMsg(null);
    const { error } = await fn();
    setBusy(false);
    if (error) { setMsg({ t: errText(error), err: true }); return false; }
    setMsg({ t: ok }); await load(); return true;
  }

  async function record(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    const amount = Number(f.get("amount"));
    const file = f.get("receipt") as File | null;
    if (!file || !file.size) return setMsg({ t: "Attach the receipt for this payment.", err: true });
    const mismatch = receiptTotalError(f.get("amount"), f.get("receipt_amount"), p.currency);
    if (mismatch) return setMsg({ t: mismatch, err: true });
    setBusy(true); setMsg(null);
    let receipt: string;
    try { receipt = await uploadReceipt(p.id, "payments", file); }
    catch (err) { setBusy(false); return setMsg({ t: errText(err), err: true }); }
    const { error } = await supabase.rpc("record_payment", {
      pid: p.id, p_category: category, p_vendor: category === "contractor" ? String(f.get("vendor") || "") || null : null,
      p_payee: category === "miscellaneous" ? String(f.get("payee") || "") : null,
      p_stage: String(f.get("stage") || ""), p_description: String(f.get("description") || ""),
      p_amount: amount, p_paid_on: String(f.get("paid_on") || ""), p_reference: String(f.get("reference") || "") || null,
      p_receipt_path: receipt, p_receipt_amount: Number(f.get("receipt_amount")),
    });
    setBusy(false);
    if (error) return setMsg({ t: errText(error), err: true });
    setMsg({ t: isSuper ? `Payment of ${money(amount, p.currency)} recorded and approved.`
      : `Payment of ${money(amount, p.currency)} recorded. It counts against the budget once the Super Admin approves it.` });
    form.reset(); setShowForm(false); load();
  }

  // Attach a matching receipt to a payment recorded before receipts were required (or with a wrong total).
  async function attach(e: React.FormEvent<HTMLFormElement>, x: Payment) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), file = f.get("file") as File | null;
    if ((!file || !file.size) && !x.receipt_path) return setMsg({ t: "Attach the receipt for this payment.", err: true });
    const mismatch = receiptTotalError(x.amount, f.get("total"), p.currency);
    if (mismatch) return setMsg({ t: mismatch, err: true });
    setBusy(true); setMsg(null);
    let path: string | null = null;
    try { if (file && file.size) path = await uploadReceipt(p.id, "payments", file); }
    catch (err) { setBusy(false); return setMsg({ t: errText(err), err: true }); }
    setBusy(false);
    const ok = await call(() => supabase.rpc("attach_payment_receipt", { payment: x.id, p_receipt_path: path, p_receipt_amount: Number(f.get("total")) }),
      x.status === "pending" ? "Receipt attached. The payment can now be approved." : "Receipt attached.");
    if (ok) setAttachFor(null);
  }

  async function openReceipt(path: string) {
    const url = await signedUrl("project-docs", path);
    if (url) window.open(url, "_blank", "noopener"); else setMsg({ t: "Could not open the receipt", err: true });
  }

  const b = budget(p.value, rows);
  const paidTo = (vid: string) => rows.filter((x) => x.vendor_id === vid && x.status === "approved").reduce((s, x) => s + Number(x.amount), 0);
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

  return (
    <>
      <h2>Payments and budget <span className="small mute">· Admin only</span></h2>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
      <div className="facts">
        <div><span>Total approved cost</span><b>{money(p.value, p.currency)}</b></div>
        <div><span>Spent (approved payments)</span><b>{money(b.spent, p.currency)}</b></div>
        <div><span>Remaining budget</span><b className={b.remaining < 0 ? "bad-t" : ""}>{money(b.remaining, p.currency)}</b></div>
        <div><span>Waiting for approval</span><b className={b.pending ? "warn-t" : ""}>{money(b.pending, p.currency)}</b></div>
        <div><span>Budget used</span><b>{p.value ? Math.round((b.spent / p.value) * 100) : 0}%</b></div>
        <div><span>Spent without a matching receipt</span><b className={b.unreceipted ? "bad-t" : ""}>{money(b.unreceipted, p.currency)}</b></div>
        <div><span>If pending are approved</span><b className={b.remaining - b.pending < 0 ? "bad-t" : ""}>{money(b.remaining - b.pending, p.currency)}</b></div>
      </div>
      <div className="meter" aria-hidden><i style={{ width: `${Math.min(100, p.value ? (b.spent / p.value) * 100 : 0)}%` }} /></div>
      {b.remaining < 0 && <p className="bad-t small">Approved payments are over the total approved project cost by {money(-b.remaining, p.currency)}.</p>}

      {(b.byStage.size > 0 || vendors.length > 0) && (
        <div className="cols">
          <div>
            <h3>Spent by stage</h3>
            <table><tbody>
              {[...b.byStage.entries()].map(([s, v]) => <tr key={s}><td>{s}</td><td className="num">{money(v, p.currency)}</td></tr>)}
              {!b.byStage.size && <tr><td className="mute">No approved payments yet.</td></tr>}
            </tbody></table>
          </div>
          <div>
            <h3>Paid to contractors and vendors</h3>
            <table><tbody>
              {vendors.map((v) => {
                const paid = paidTo(v.id);
                return <tr key={v.id}><td>{v.company}</td><td className="num">{money(paid, p.currency)}
                  {v.boq != null && <div className="small mute">of BOQ {money(v.boq, p.currency)}{paid > v.boq ? <span className="bad-t"> · over BOQ</span> : ""}</div>}</td></tr>;
              })}
              {!vendors.length && <tr><td className="mute">No contractors on this project.</td></tr>}
            </tbody></table>
          </div>
        </div>)}

      <div className="scroll"><table>
        <thead><tr><th>Date</th><th>Paid to</th><th>Stage</th><th>What for</th><th className="num">Amount</th><th className="num">Balance after</th><th>Status</th><th></th></tr></thead>
        <tbody>{rows.map((x) => {
          const [label, tone] = PAYMENT_STATUS[x.status];
          const left = b.running.get(x.id);
          const matched = receiptMatches(x);
          const canAttach = !matched && (x.status === "pending" || x.status === "approved");
          return (
            <Fragment key={x.id}>
            <tr>
              <td className="nowrap">{fmtDate(x.paid_on)}</td>
              <td><b>{x.payee}</b><div className="small mute">{x.category === "contractor" ? "Contractor / vendor" : "Miscellaneous"}</div></td>
              <td>{x.stage}</td>
              <td>{x.description}{x.reference && <div className="small mute">Ref {x.reference}</div>}
                {x.receipt_path && <div><button className="link small" onClick={() => openReceipt(x.receipt_path!)}>Receipt</button>
                  {matched && <span className="small ok-t"> · total matches</span>}</div>}
                {!matched && x.status !== "denied" && x.status !== "withdrawn" &&
                  <div className="small bad-t">{x.receipt_path ? "Receipt total not confirmed" : "No receipt"}{x.status === "pending" ? ": cannot be approved yet" : ""}</div>}
                <div className="small mute">Recorded by {personName(x.recorder)}</div></td>
              <td className="num nowrap">{money(x.amount, p.currency)}</td>
              <td className="num nowrap">{left != null ? <span className={left < 0 ? "bad-t" : ""}>{money(left, p.currency)}</span> : <span className="mute">—</span>}</td>
              <td><span className={`stamp ${tone}`}>{label}</span>{x.review_note && x.status !== "withdrawn" && <div className="small mute">{x.review_note}</div>}</td>
              <td>{x.status === "pending" && (
                <form className="row-btns tight" onSubmit={(e) => e.preventDefault()}>
                  {isSuper && <button type="button" className="small" disabled={busy || !matched}
                    title={matched ? undefined : "Attach a receipt whose total matches the amount first"}
                    onClick={() => call(() => supabase.rpc("review_payment", { payment: x.id, approve: true }), "Payment approved and deducted from the budget.")}>Approve</button>}
                  {isSuper && <input name="note" placeholder="Reason to deny" className="small-input" />}
                  {isSuper && <button type="button" className="small danger" disabled={busy}
                    onClick={(e) => call(() => supabase.rpc("review_payment", { payment: x.id, approve: false, note: String(new FormData(e.currentTarget.form!).get("note") || "") }), "Payment denied.")}>Deny</button>}
                  {(isSuper || x.recorded_by === profile?.id) && <button type="button" className="small ghost" disabled={busy}
                    onClick={() => call(() => supabase.rpc("withdraw_payment", { payment: x.id }), "Payment withdrawn.")}>Withdraw</button>}
                </form>)}
                {canAttach && attachFor !== x.id && <button type="button" className="small ghost" disabled={busy}
                  onClick={() => { setAttachFor(x.id); setMsg(null); }}>Attach receipt</button>}</td>
            </tr>
            {canAttach && attachFor === x.id && (
              <tr><td colSpan={8}>
                <form className="panel grid-form" onSubmit={(e) => attach(e, x)}>
                  <label>Receipt (photo or PDF){x.receipt_path && " (leave empty to keep the one attached)"}
                    <input name="file" type="file" accept=".pdf,image/*" required={!x.receipt_path} /></label>
                  <label>Total on the receipt ({p.currency})<input name="total" type="number" min="0.01" step="0.01" required
                    placeholder={String(Number(x.amount).toFixed(2))} /></label>
                  <p className="span small mute">The total on the receipt must be exactly {money(x.amount, p.currency)}. If the payment amount is wrong, withdraw it and record it again.</p>
                  <div className="span row-btns">
                    <button disabled={busy}>Attach receipt</button>
                    <button type="button" className="ghost" onClick={() => setAttachFor(null)}>Cancel</button>
                  </div>
                </form>
              </td></tr>)}
            </Fragment>);
        })}
          {!rows.length && <tr><td colSpan={8} className="mute">No payments recorded yet.</td></tr>}
        </tbody>
      </table></div>

      {!showForm ? (
        <div className="row-btns"><button className="ghost" onClick={() => setShowForm(true)}>Record a payment</button></div>
      ) : (
        <form onSubmit={record} className="panel grid-form">
          <label>Payment type<select value={category} onChange={(e) => setCategory(e.target.value as "contractor" | "miscellaneous")}>
            <option value="contractor" disabled={!vendors.length}>Contractor / vendor</option>
            <option value="miscellaneous">Miscellaneous expense</option>
          </select></label>
          {category === "contractor"
            ? <label>Contractor / vendor<select name="vendor" required>{vendors.map((v) => <option key={v.id} value={v.id}>{v.company}</option>)}</select></label>
            : <label>Paid to<input name="payee" required placeholder="e.g. supplier, permit office, transport" /></label>}
          <label>Stage<input name="stage" list="pay-stages" required placeholder="Choose or type a stage" />
            <datalist id="pay-stages">{PAYMENT_STAGES.map((s) => <option key={s} value={s} />)}</datalist></label>
          <label>Amount ({p.currency})<input name="amount" type="number" min="0.01" step="0.01" required /></label>
          <label>Date paid<input name="paid_on" type="date" defaultValue={today} max={today} required /></label>
          <label>Reference (optional)<input name="reference" placeholder="Transfer or cheque number" /></label>
          <label className="span">What is it for<input name="description" required placeholder="e.g. 40% advance on approved BOQ" /></label>
          <label>Receipt (photo or PDF)<input name="receipt" type="file" accept=".pdf,image/*" required /></label>
          <label>Total on the receipt ({p.currency})<input name="receipt_amount" type="number" min="0.01" step="0.01" required /></label>
          <p className="span small mute">The total on the receipt must be exactly the same as the amount, to the cent.{" "}
            {isSuper ? "As Super Admin, your payments are approved straight away."
            : "The Super Admin must approve this payment before it is deducted from the budget."}</p>
          <div className="span row-btns">
            <button disabled={busy}>Record payment</button>
            <button type="button" className="ghost" onClick={() => setShowForm(false)}>Cancel</button>
          </div>
        </form>)}
    </>
  );
}

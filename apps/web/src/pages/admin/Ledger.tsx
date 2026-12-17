import { Fragment, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../lib/auth";
import {
  budget, errText, fmtDate, fmtTime, money, PAYMENT_COLS, PAYMENT_STATUS, personName, PROJECT_COLS, receiptMatches, signedUrl, supabase,
  type Payment, type Project,
} from "../../lib/supabase";
import { downloadCsv as saveCsv, parseDay as parse, periodRange as range, ymd, type Period } from "../../lib/period";

type Visit = { id: string; project_id: string; check_in_at: string; check_out_at: string | null; delivery_log: string | null;
  photo_paths: string[]; auto_closed: boolean; vendors: { company: string } };
type Weekly = { id: string; project_id: string; week_ending: string; percent_complete: number; work_done: string; issues: string | null;
  vendors: { company: string } };

const hours = (v: Visit) => v.check_out_at ? (new Date(v.check_out_at).getTime() - new Date(v.check_in_at).getTime()) / 36e5 : null;

// Super Admin: approve or deny payments across all projects, and print the expenditure ledger with
// contractor site activity for a week, month or year.
export default function Ledger() {
  const { profile } = useAuth();
  const [projects, setProjects] = useState<Project[]>([]);
  const [pays, setPays] = useState<Payment[]>([]);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [weekly, setWeekly] = useState<Weekly[]>([]);
  const [period, setPeriod] = useState<Period>("month");
  const [day, setDay] = useState(ymd(new Date()));
  const [pid, setPid] = useState("");
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [from, to] = range(period, day);

  async function loadBase() {
    const [a, b] = await Promise.all([
      supabase.from("projects").select(PROJECT_COLS).order("name"),
      supabase.from("project_payments").select(PAYMENT_COLS).order("paid_on").order("recorded_at"),
    ]);
    const err = a.error ?? b.error;
    if (err) setMsg({ t: errText(err), err: true });
    setProjects((a.data ?? []) as Project[]);
    setPays((b.data ?? []) as unknown as Payment[]);
  }
  useEffect(() => { loadBase(); }, []);

  useEffect(() => {
    const start = parse(from).toISOString(), endD = parse(to); endD.setDate(endD.getDate() + 1);
    let v = supabase.from("site_visits").select("id,project_id,check_in_at,check_out_at,delivery_log,photo_paths,auto_closed,vendors(company)")
      .gte("check_in_at", start).lt("check_in_at", endD.toISOString()).order("check_in_at");
    let w = supabase.from("weekly_reports").select("id,project_id,week_ending,percent_complete,work_done,issues,vendors(company)")
      .gte("week_ending", from).lte("week_ending", to).order("week_ending");
    if (pid) { v = v.eq("project_id", pid); w = w.eq("project_id", pid); }
    Promise.all([v, w]).then(([x, y]) => {
      if (x.error || y.error) setMsg({ t: errText(x.error ?? y.error), err: true });
      setVisits((x.data ?? []) as unknown as Visit[]);
      setWeekly((y.data ?? []) as unknown as Weekly[]);
    });
  }, [from, to, pid]);

  async function review(x: Payment, approve: boolean, note: string) {
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc("review_payment", { payment: x.id, approve, note: note || null });
    setBusy(false);
    if (error) return setMsg({ t: errText(error), err: true });
    setMsg({ t: approve ? `Payment to ${x.payee} approved.` : `Payment to ${x.payee} denied.` });
    loadBase();
  }

  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const pending = pays.filter((x) => x.status === "pending");
  const inPeriod = (x: Payment) => x.paid_on >= from && x.paid_on <= to;
  // Projects shown: the chosen one, or every project with payments or site activity in the period.
  const shown = projects.filter((p) => pid ? p.id === pid
    : pays.some((x) => x.project_id === p.id && inPeriod(x)) || visits.some((v) => v.project_id === p.id) || weekly.some((w) => w.project_id === p.id));

  function downloadCsv() {
    const rows: unknown[][] = [["Project", "Client", "Currency", "Date paid", "Paid to", "Type", "Stage", "What for", "Reference", "Amount",
      "Status", "Balance after", "Recorded by", "Review note", "Receipt matches"]];
    for (const p of shown) {
      const b = budget(p.value, pays.filter((x) => x.project_id === p.id));
      for (const x of pays.filter((x) => x.project_id === p.id && inPeriod(x))) {
        rows.push([p.name, p.client_name, p.currency, x.paid_on, x.payee, x.category === "contractor" ? "Contractor / vendor" : "Miscellaneous",
          x.stage, x.description, x.reference, Number(x.amount).toFixed(2), PAYMENT_STATUS[x.status][0],
          b.running.has(x.id) ? b.running.get(x.id)!.toFixed(2) : "", personName(x.recorder), x.review_note, receiptMatches(x) ? "Yes" : "No"]);
      }
    }
    saveCsv(`360-ledger-${from}-to-${to}.csv`, rows);
  }

  if (!profile?.is_super_admin) return <p className="mute">The ledger is for the Super Admin.</p>;
  const label = period === "week" ? "Weekly" : period === "month" ? "Monthly" : "Annual";

  return (
    <div>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
      <div className="titlebar no-print">
        <h1>Payments and ledger</h1>
      </div>

      <div className="panel no-print">
        <h2 style={{ marginTop: 0, borderTop: 0, paddingTop: 0 }}>Payments waiting for your approval</h2>
        {pending.map((x) => {
          const p = byId.get(x.project_id);
          const b = p ? budget(p.value, pays.filter((y) => y.project_id === p.id)) : null;
          const matched = receiptMatches(x);
          return (
            <form key={x.id} className="stack-form approval" onSubmit={(e) => e.preventDefault()}>
              <p><b>{p ? money(x.amount, p.currency) : x.amount}</b> to <b>{x.payee}</b> · {x.stage}
                {p && <> · <Link to={`/admin/projects/${p.id}`}>{p.name}</Link></>}
                <br /><span className="small">{x.description}{x.reference ? ` · Ref ${x.reference}` : ""} · paid {fmtDate(x.paid_on)} · recorded by {personName(x.recorder)}</span>
                {p && b && <><br /><span className={`small ${b.remaining - Number(x.amount) < 0 ? "bad-t" : "mute"}`}>
                  Remaining budget {money(b.remaining, p.currency)} now, {money(b.remaining - Number(x.amount), p.currency)} after approving.</span></>}
                <br />{x.receipt_path && <button type="button" className="link small" onClick={async () => {
                  const url = await signedUrl("project-docs", x.receipt_path!);
                  if (url) window.open(url, "_blank", "noopener"); else setMsg({ t: "Could not open the receipt", err: true });
                }}>Open receipt</button>}
                {matched ? <span className="small ok-t"> · receipt total matches</span>
                  : <span className="small bad-t">{x.receipt_path ? " · receipt total not confirmed" : "No receipt"}: cannot be approved until a receipt
                    totalling exactly {p ? money(x.amount, p.currency) : x.amount} is attached on the project page.</span>}
              </p>
              <div className="row-btns tight">
                <button type="button" disabled={busy || !matched} title={matched ? undefined : "Needs a matching receipt first"}
                  onClick={() => review(x, true, "")}>Approve</button>
                <input name="note" placeholder="Reason to deny" />
                <button type="button" className="danger" disabled={busy}
                  onClick={(e) => review(x, false, String(new FormData(e.currentTarget.form!).get("note") || ""))}>Deny</button>
              </div>
            </form>);
        })}
        {!pending.length && <p className="small mute">No payments waiting.</p>}
      </div>

      <div className="panel no-print ledger-filters">
        <label>Period<select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          <option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Annual</option>
        </select></label>
        <label>{period === "week" ? "Any day in the week" : period === "month" ? "Any day in the month" : "Any day in the year"}
          <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>
        <label>Project<select value={pid} onChange={(e) => setPid(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.client_name}</option>)}
        </select></label>
        <button onClick={() => window.print()}>Print or save as PDF</button>
        <button className="ghost" onClick={downloadCsv}>Download CSV</button>
      </div>

      <div className="ledger">
        <h1>{label} expenditure ledger</h1>
        <p className="mute">{fmtDate(from)} to {fmtDate(to)} · {pid ? byId.get(pid)?.name : "All projects"} · printed {fmtTime(new Date().toISOString())} by {personName(profile)}</p>
        <p className="small mute">Only approved payments are deducted from each project's total approved cost. Payments waiting for approval, denied or withdrawn are listed for review but not deducted.</p>

        {shown.map((p) => {
          const all = pays.filter((x) => x.project_id === p.id);
          const b = budget(p.value, all);
          const rows = all.filter(inPeriod);
          const approvedBefore = all.filter((x) => x.status === "approved" && x.paid_on < from).reduce((s, x) => s + Number(x.amount), 0);
          const approvedIn = rows.filter((x) => x.status === "approved").reduce((s, x) => s + Number(x.amount), 0);
          const pv = visits.filter((v) => v.project_id === p.id), pw = weekly.filter((w) => w.project_id === p.id);
          const stages = new Map<string, number>();
          for (const x of rows) if (x.status === "approved") stages.set(x.stage, (stages.get(x.stage) ?? 0) + Number(x.amount));
          const hrs = pv.reduce((s, v) => s + (hours(v) ?? 0), 0);
          return (
            <Fragment key={p.id}>
              <h2>{p.name} <span className="small mute">· {p.client_name} · {p.address}</span></h2>
              <div className="facts">
                <div><span>Total approved cost</span><b>{money(p.value, p.currency)}</b></div>
                <div><span>Remaining at start of period</span><b>{money(p.value - approvedBefore, p.currency)}</b></div>
                <div><span>Spent this period</span><b>{money(approvedIn, p.currency)}</b></div>
                <div><span>Remaining at end of period</span><b className={p.value - approvedBefore - approvedIn < 0 ? "bad-t" : ""}>{money(p.value - approvedBefore - approvedIn, p.currency)}</b></div>
                <div><span>Total spent to date</span><b>{money(b.spent, p.currency)}</b></div>
                <div><span>Waiting for approval</span><b>{money(b.pending, p.currency)}</b></div>
                <div><span>Spent without a matching receipt</span><b className={b.unreceipted ? "bad-t" : ""}>{money(b.unreceipted, p.currency)}</b></div>
              </div>

              <h3>Expenditure</h3>
              <div className="scroll"><table>
                <thead><tr><th>Date</th><th>Paid to</th><th>Stage</th><th>What for</th><th className="num">Amount</th><th className="num">Balance after</th><th>Status</th></tr></thead>
                <tbody>
                  {rows.map((x) => (
                    <tr key={x.id}>
                      <td className="nowrap">{fmtDate(x.paid_on)}</td>
                      <td>{x.payee}<div className="small mute">{x.category === "contractor" ? "Contractor / vendor" : "Miscellaneous"}</div></td>
                      <td>{x.stage}</td>
                      <td>{x.description}{x.reference && <div className="small mute">Ref {x.reference}</div>}<div className="small mute">Recorded by {personName(x.recorder)}</div></td>
                      <td className="num nowrap">{money(x.amount, p.currency)}</td>
                      <td className="num nowrap">{b.running.has(x.id) ? money(b.running.get(x.id)!, p.currency) : "—"}</td>
                      <td>{PAYMENT_STATUS[x.status][0]}{x.review_note && x.status === "denied" && <div className="small mute">{x.review_note}</div>}
                        {x.status === "approved" && !receiptMatches(x) && <div className="small bad-t">No matching receipt</div>}</td>
                    </tr>))}
                  {!rows.length && <tr><td colSpan={7} className="mute">No payments in this period.</td></tr>}
                  {rows.length > 0 && <tr><td colSpan={4}><b>Approved this period</b></td><td className="num nowrap"><b>{money(approvedIn, p.currency)}</b></td><td colSpan={2}></td></tr>}
                </tbody>
              </table></div>
              {stages.size > 0 && <p className="small">By stage: {[...stages.entries()].map(([s, v]) => `${s} ${money(v, p.currency)}`).join(" · ")}</p>}

              <h3>Contractor site activity</h3>
              <p className="small mute">{pv.length} site visit{pv.length === 1 ? "" : "s"} · {hrs.toFixed(1)} hours on site · {pw.length} weekly report{pw.length === 1 ? "" : "s"}</p>
              <div className="scroll"><table>
                <thead><tr><th>Contractor</th><th>Check-in</th><th>Check-out</th><th className="num">Hours</th><th>Delivery log</th></tr></thead>
                <tbody>
                  {pv.map((v) => (
                    <tr key={v.id}><td>{v.vendors.company}</td><td className="nowrap">{fmtTime(v.check_in_at)}</td>
                      <td className="nowrap">{v.check_out_at ? fmtTime(v.check_out_at) : "On site"}{v.auto_closed && <div className="small mute">Auto-closed</div>}</td>
                      <td className="num">{hours(v)?.toFixed(1) ?? "—"}</td>
                      <td>{v.delivery_log ?? "—"}{v.photo_paths.length > 0 && <span className="small mute"> · {v.photo_paths.length} photo{v.photo_paths.length === 1 ? "" : "s"}</span>}</td></tr>))}
                  {!pv.length && <tr><td colSpan={5} className="mute">No site check-ins in this period.</td></tr>}
                </tbody>
              </table></div>
              {pw.length > 0 && (
                <div className="scroll"><table>
                  <thead><tr><th>Contractor</th><th>Week ending</th><th>Complete</th><th>Work done</th><th>Issues</th></tr></thead>
                  <tbody>{pw.map((w) => (
                    <tr key={w.id}><td>{w.vendors.company}</td><td className="nowrap">{fmtDate(w.week_ending)}</td><td>{w.percent_complete}%</td>
                      <td>{w.work_done}</td><td>{w.issues ?? "—"}</td></tr>))}
                  </tbody>
                </table></div>)}
            </Fragment>);
        })}
        {!shown.length && <p className="mute">No payments or site activity in this period.</p>}

        <div className="print-only signoff">
          <p>Reviewed by (Super Admin): ______________________________ Signature: ____________________ Date: ______________</p>
        </div>
      </div>
    </div>
  );
}

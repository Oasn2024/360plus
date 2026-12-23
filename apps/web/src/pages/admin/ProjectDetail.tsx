import { Fragment, useEffect, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import ProjectActivity from "../../components/ActivityLog";
import EditProject from "../../components/EditProject";
import ProjectFinance from "../../components/ProjectFinance";
import PhotoGrid from "../../components/PhotoGrid";
import ProjectPayments from "../../components/ProjectPayments";
import QrSign from "../../components/QrSign";
import SiteLogSummary from "../../components/SiteLogSummary";
import StaffActivity from "../../components/StaffActivity";
import WeeklyReports, { WEEKLY_COLS, type Weekly } from "../../components/WeeklyReports";
import { can, useAuth } from "../../lib/auth";
import { buildCompletionPdf } from "../../lib/completionPdf";
import { buildContractPdf, contractTemplate } from "../../lib/contractPdf";
import {
  daysUntil, DELETION_COLS, errText, fmtDate, fmtTime, money, PROJECT_COLS, signedUrl, supabase, TRADES,
  type Deletion, type Project, type Profile, type Stage,
} from "../../lib/supabase";

type Doc = { id: string; kind: string; name: string; file_path: string; expires_on: string | null; status: string; matches_ids: boolean | null; review_note: string | null };
type Member = { id: string; full_name: string; email: string; phone: string | null; job_title: string | null; user_id: string | null; active: boolean };
type Vendor = { id: string; company: string; trade: string; email: string; status: string; review_note: string | null; vendor_documents: Doc[]; vendor_team_members: Member[] };
type Assignment = {
  id: string; stage: Stage; boq_amount: number | null; boq_file_path: string | null; contract_file_path: string | null;
  contract_signed_at: string | null; signer_name: string | null; signature_path: string | null; mobilized_at: string | null;
  contract_terms: string | null; contract_generated_at: string | null; vendors: Vendor;
};
type Visit = { id: string; check_in_at: string; check_out_at: string | null; check_in_lat: number | null; check_in_lng: number | null;
  delivery_log: string | null; photo_paths: string[]; auto_closed: boolean; vendors: { company: string }; vendor_team_members: { full_name: string } | null };
type Report = { id: string; kind: string; percent_complete: number; summary: string; contractors: string[]; assigned_at: string; shared_at: string | null; jcf_signed_at: string | null;
  jcf_signer_name: string | null; jcf_signature_path: string | null; payment_approved_at: string | null;
  pdf_path: string | null; balance_due: number | null; issued_at: string | null; payment_due_on: string | null; balance_paid_at: string | null };

const STAGE_LABEL: Record<Stage, string> = {
  boq_due: "BOQ due", boq_review: "BOQ review", contract_to_sign: "Contract to sign",
  awaiting_mobilization: "Awaiting mobilization", mobilized: "Mobilized",
};
const STAGES: Stage[] = ["boq_due", "boq_review", "contract_to_sign", "awaiting_mobilization", "mobilized"];

function progress(a: Assignment) {
  const v = a.vendors.status;
  if (v === "invited" || v === "rejected") return 0;
  if (v === "submitted") return 1;
  return 2 + STAGES.indexOf(a.stage);
}
function statusLabel(a: Assignment) {
  const v = a.vendors.status;
  if (v === "invited") return ["Invited", "muted"];
  if (v === "rejected") return ["Profile returned", "bad"];
  if (v === "submitted") return ["Profile review", "warn"];
  return [STAGE_LABEL[a.stage], a.stage === "mobilized" ? "ok" : a.stage.endsWith("review") ? "warn" : "muted"];
}

export default function ProjectDetail() {
  const { id } = useParams();
  const { profile } = useAuth();
  const [p, setP] = useState<Project | null>(null);
  const [as, setAs] = useState<Assignment[]>([]);
  const [visits, setVisits] = useState<Visit[]>([]);
  const [weekly, setWeekly] = useState<Weekly[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const canV = can(profile, "vendors"), canR = can(profile, "reports"), canPay = can(profile, "payments");

  async function load() {
    const [a, b, c, d, e] = await Promise.all([
      supabase.from("projects").select(PROJECT_COLS).eq("id", id!).single(),
      supabase.from("project_vendors")
        .select("id,stage,boq_amount,boq_file_path,contract_file_path,contract_signed_at,signer_name,signature_path,mobilized_at,contract_terms,contract_generated_at,vendors(id,company,trade,email,status,review_note,vendor_documents(id,kind,name,file_path,expires_on,status,matches_ids,review_note),vendor_team_members(id,full_name,email,phone,job_title,user_id,active))")
        .eq("project_id", id!).order("created_at"),
      supabase.from("site_visits").select("id,check_in_at,check_out_at,check_in_lat,check_in_lng,delivery_log,photo_paths,auto_closed,vendors(company),vendor_team_members(full_name)")
        .eq("project_id", id!).order("check_in_at", { ascending: false }).limit(100),
      supabase.from("weekly_reports").select(WEEKLY_COLS)
        .eq("project_id", id!).order("week_ending", { ascending: false }).limit(100),
      supabase.from("client_reports").select("id,kind,percent_complete,summary,contractors,assigned_at,shared_at,jcf_signed_at,jcf_signer_name,jcf_signature_path,payment_approved_at,pdf_path,balance_due,issued_at,payment_due_on,balance_paid_at")
        .eq("project_id", id!).order("assigned_at", { ascending: false }),
    ]);
    const firstErr = [a, b, c, d, e].find((r) => r.error)?.error;
    if (firstErr) setMsg({ t: errText(firstErr), err: true });
    setP(a.data as Project);
    setAs((b.data ?? []) as unknown as Assignment[]);
    setVisits((c.data ?? []) as unknown as Visit[]);
    setWeekly((d.data ?? []) as unknown as Weekly[]);
    setReports((e.data ?? []) as Report[]);
  }
  useEffect(() => { load(); }, [id]);

  async function run(label: string, fn: () => PromiseLike<{ error: unknown }>) {
    setMsg(null);
    const { error } = await fn();
    if (error) setMsg({ t: errText(error), err: true }); else { setMsg({ t: label }); await load(); }
  }
  async function openFile(bucket: string, path: string) {
    const url = await signedUrl(bucket, path);
    if (url) window.open(url, "_blank", "noopener"); else setMsg({ t: "Could not open file", err: true });
  }

  async function invite(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    const { data, error } = await supabase.rpc("invite_vendor", {
      pid: id, p_company: String(f.get("company")), p_email: String(f.get("email")), p_trade: String(f.get("trade")),
    });
    if (error) return setMsg({ t: errText(error), err: true });
    const sent = await supabase.functions.invoke("send-invite", { body: { assignment_id: data } });
    setMsg({ t: sent.error ? `Vendor added, but the invite email could not be sent. Ask them to sign in at ${window.location.origin} with ${f.get("email")}.` : `Invite sent to ${f.get("email")}.` });
    form.reset(); load();
  }
  async function resendInvite(assignmentId: string, email: string) {
    const sent = await supabase.functions.invoke("send-invite", { body: { assignment_id: assignmentId } });
    setMsg(sent.error ? { t: "Could not send the invite email. Try again in a minute.", err: true } : { t: `Invite sent again to ${email}.` });
  }

  async function uploadContract(a: Assignment, file: File) {
    const path = `${id}/${a.id}/contract-${Date.now()}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
    const up = await supabase.storage.from("contracts").upload(path, file);
    if (up.error) return setMsg({ t: errText(up.error), err: true });
    run("Contract documents uploaded.", () => supabase.from("project_vendors").update({ contract_file_path: path }).eq("id", a.id));
  }

  async function signedCopy(a: Assignment) {
    if (!p) return;
    try {
      let png: ArrayBuffer | null = null;
      if (a.signature_path) { const d = await supabase.storage.from("signatures").download(a.signature_path); png = d.data ? await d.data.arrayBuffer() : null; }
      const blob = await buildContractPdf({ project: p, company: a.vendors.company, trade: TRADES[a.vendors.trade] ?? a.vendors.trade, boq_amount: a.boq_amount },
        a.contract_terms!, { name: a.signer_name ?? "", at: a.contract_signed_at!, png });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url; link.download = `Contract - ${a.vendors.company} - ${p.name} - signed.pdf`; link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setMsg({ t: errText(e), err: true }); }
  }

  async function compile(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    run("Draft report compiled. Check it below, then send it to the client.", () => supabase.rpc("compile_client_report", {
      pid: id, p_kind: f.get("kind"), p_summary: String(f.get("summary") || "") || null,
    }));
  }

  // Step 1 for a completion report: build the PDF and keep it for checking. Nothing is emailed.
  async function generate(r: Report, balance: number) {
    if (!p) return;
    setMsg(null);
    try {
      const blob = await buildCompletionPdf(p, r, balance);
      const path = `${p.id}/completion-${r.id}-${Date.now()}.pdf`;
      const up = await supabase.storage.from("project-docs").upload(path, blob, { contentType: "application/pdf", upsert: false });
      if (up.error) return setMsg({ t: errText(up.error), err: true });
      await run("Completion report PDF generated. Open it to check, then send it to the client.",
        () => supabase.rpc("save_completion_pdf", { report: r.id, p_pdf_path: path, p_balance: balance }));
    } catch (e) { setMsg({ t: errText(e), err: true }); }
  }
  // Step 2: share with the client. A completion report is also emailed to the client representative.
  function send(r: Report) {
    if (!p) return;
    const to = r.kind === "completion" ? `Email the completion report to ${p.client_rep_email} with all Admins copied?` : `Share this progress report with ${p.client_name}?`;
    if (!window.confirm(to)) return;
    run(r.kind === "completion"
      ? `Completion report emailed to ${p.client_rep_email} with all Admins copied. Payment is due in 30 days.`
      : `Progress report shared with ${p.client_name}.`,
      () => supabase.rpc("send_client_report", { report: r.id }));
  }

  if (!p) return <p className="mute">Loading…</p>;
  const active = p.status === "active";
  const since7 = Date.now() - 7 * 864e5;
  const onSite = visits.filter((v) => !v.check_out_at).length;
  // Every photo on the project in one place, newest first.
  const allPhotos = [
    ...visits.flatMap((v) => v.photo_paths.map((path) => ({ path, at: v.check_out_at ?? v.check_in_at, caption: `${v.vendors.company} · site visit ${fmtDate(v.check_in_at)}` }))),
    ...weekly.flatMap((w) => w.photo_paths.map((path) => ({ path, at: w.submitted_at, caption: `${w.vendors.company} · week ending ${fmtDate(w.week_ending)}` }))),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
      <div className="head">
        <div>
          <div className="titlebar"><h1>{p.name}</h1>
            {can(profile, "projects") && !editing && <button className="ghost small" onClick={() => setEditing(true)}>Edit project</button>}</div>
          <p className="mute">{p.address} · Client: {p.client_name} · Work order {p.work_order_ref ?? ""} approved {fmtDate(p.work_order_approved_on)}</p>
          <p className="small">Client representative: {p.client_rep_name ?? "—"}{p.client_rep_email ? ` · ${p.client_rep_email}` : ""}
            {p.approval_doc_path
              ? <> · <button className="link" onClick={() => openFile("project-docs", p.approval_doc_path!)}>Signed approval document</button></>
              : <span className="warn-t"> · No approval document on file</span>}</p>
          <div className="facts">
            <div><span>Total project cost</span><b>{money(p.value, p.currency)}</b></div>
            <div><span>Vendors mobilized</span><b>{as.filter((a) => a.stage === "mobilized").length} of {as.length}</b></div>
            <div><span>On site now</span><b>{onSite}</b></div>
            <div><span>Site visits, 7 days</span><b>{visits.filter((v) => new Date(v.check_in_at).getTime() > since7).length}</b></div>
            <div><span>Client access code</span><b>{p.client_code}</b></div>
            <div><span>Status</span><b className="cap">{p.status}</b></div>
          </div>
          {p.status === "closed" && p.closed_at && <p className="small mute">Closed {fmtDate(p.closed_at)}. Client access ends {fmtDate(new Date(new Date(p.closed_at).getTime() + 30 * 864e5).toISOString())}.</p>}
        </div>
        <QrSign project={p} canManage={can(profile, "projects")} />
      </div>

      {editing && <EditProject p={p} onCancel={() => setEditing(false)}
        onSaved={(np, m) => { setP(np); setEditing(false); setMsg({ t: m }); load(); }} />}

      <h2>Vendors and contractors</h2>
      <div className="scroll"><table>
        <thead><tr><th>Vendor</th><th>Progress</th><th>Status</th><th>Documents</th><th>Action</th></tr></thead>
        <tbody>
          {as.map((a) => {
            const v = a.vendors, [label, tone] = statusLabel(a), n = progress(a);
            const docs = v.vendor_documents.filter((d) => d.status !== "rejected");
            const expired = docs.filter((d) => d.expires_on && daysUntil(d.expires_on) < 0).length;
            const soon = docs.filter((d) => d.expires_on && daysUntil(d.expires_on) >= 0 && daysUntil(d.expires_on) <= 30).length;
            return (
              <Fragment key={a.id}>
                <tr>
                  <td><b>{v.company}</b><div className="small mute">{TRADES[v.trade]} · {v.email}</div></td>
                  <td><div className="track">{Array.from({ length: 6 }, (_, i) => <i key={i} className={i < n ? "on" : i === n ? "now" : ""} />)}</div></td>
                  <td><span className={`stamp ${tone}`}>{label}</span></td>
                  <td className="small">{docs.length} on file
                    {expired > 0 && <div className="bad-t">{expired} expired</div>}
                    {!expired && soon > 0 && <div className="warn-t">{soon} expiring ≤30 days</div>}</td>
                  <td><button className="ghost small" onClick={() => setOpen(open === a.id ? null : a.id)}>{open === a.id ? "Close" : "Open"}</button></td>
                </tr>
                {open === a.id && (
                  <tr className="expand"><td colSpan={5}>
                    <div className="cols">
                      <div>
                        <h3>Documents</h3>
                        <ul className="docs">{v.vendor_documents.map((d) => (
                          <li key={d.id}><button className="link" onClick={() => openFile("vendor-docs", d.file_path)}>{d.name}</button>
                            <span className="small mute"> · {d.kind.replace("_", " ")}{d.expires_on ? ` · expires ${fmtDate(d.expires_on)}` : ""}{d.kind === "utility_bill" ? (d.matches_ids ? " · matches IDs" : " · does not match IDs") : ""} · </span>
                            <span className={`stamp ${d.status === "approved" ? "ok" : d.status === "rejected" ? "bad" : "warn"}`}>{d.status === "pending" ? "to review" : d.status}</span>
                            {d.status === "rejected" && d.review_note && <div className="small bad-t">Reason: {d.review_note}</div>}
                            {canV && <DocReview d={d} onDone={(t) => { setMsg({ t }); load(); }} onError={(t) => setMsg({ t, err: true })} />}</li>))}
                          {!v.vendor_documents.length && <li className="mute">Nothing uploaded yet.</li>}
                        </ul>
                        <p className="small mute">Rejecting a document tells the contractor why and lets them upload a replacement. A profile waiting for review goes back to them.</p>
                        {v.status === "invited" && canV && (
                          <p className="small">Not signed up yet. <button className="link" onClick={() => resendInvite(a.id, v.email)}>Resend invite email</button></p>)}
                        {v.status === "submitted" && canV && (
                          <form className="row-btns" onSubmit={(e) => { e.preventDefault(); const note = String(new FormData(e.currentTarget).get("note") || "");
                            run(`${v.company} returned for changes.`, () => supabase.rpc("review_vendor", { p_vendor: v.id, approve: false, note })); }}>
                            <button type="button" onClick={() => run(`${v.company} approved. Contract documents released.`, () => supabase.rpc("review_vendor", { p_vendor: v.id, approve: true }))}>Approve profile</button>
                            <input name="note" placeholder="Reason to return" /><button className="danger">Return</button>
                          </form>)}
                        {v.review_note && <p className="small bad-t">Note sent: {v.review_note}</p>}
                      </div>
                      <div>
                        <h3>Contract</h3>
                        {a.contract_file_path
                          ? <p><button className="link" onClick={() => openFile("contracts", a.contract_file_path!)}>Initial contract documents</button></p>
                          : <p className="small mute">Upload the contract pack; the vendor sees it once approved.</p>}
                        {a.contract_generated_at && <p className="small">Contract generated and sent {fmtDate(a.contract_generated_at)}.</p>}
                        {a.contract_signed_at && a.contract_terms && <p><button className="link" onClick={() => signedCopy(a)}>Download signed contract</button></p>}
                        {canV && active && !a.contract_signed_at && <ContractEditor p={p} a={a} onDone={(t) => { setMsg({ t }); load(); }} onError={(t) => setMsg({ t, err: true })} />}
                        {canV && active && !a.contract_signed_at && <label className="small">Or upload your own contract pack<input type="file" accept=".pdf,.zip,.docx" onChange={(e) => e.target.files?.[0] && uploadContract(a, e.target.files[0])} /></label>}
                        {a.boq_amount != null && <p>BOQ {money(a.boq_amount, p.currency)} {a.boq_file_path && <button className="link" onClick={() => openFile("contracts", a.boq_file_path!)}>view file</button>}</p>}
                        {a.stage === "boq_review" && canV && (
                          <div className="row-btns">
                            <button onClick={() => run("BOQ approved.", () => supabase.rpc("review_boq", { assignment: a.id, approve: true }))}>Approve BOQ</button>
                            <button className="danger" onClick={() => run("BOQ returned.", () => supabase.rpc("review_boq", { assignment: a.id, approve: false, note: "Please revise and resubmit." }))}>Return BOQ</button>
                          </div>)}
                        {a.contract_signed_at && <p className="small">Signed by {a.signer_name} on {fmtDate(a.contract_signed_at)}</p>}
                        {a.stage === "awaiting_mobilization" && canV && (
                          <form onSubmit={(e) => { e.preventDefault(); const plan = String(new FormData(e.currentTarget).get("plan"));
                            run(`Mobilization plan issued to ${v.company}.`, () => supabase.rpc("issue_mobilization", { assignment: a.id, plan })); }} className="stack-form">
                            <label>Mobilization plan<textarea name="plan" required placeholder="Start date, site access, schedule, safety rules" /></label>
                            <button>Issue mobilization plan</button>
                          </form>)}
                        {a.mobilized_at && <p className="small">Mobilized {fmtDate(a.mobilized_at)}</p>}
                      </div>
                    </div>
                    <div className="cols">
                      <div>
                        <h3>Team members</h3>
                        <ul className="docs">{v.vendor_team_members.filter((m) => m.active).map((m) => (
                          <li key={m.id}><b>{m.full_name}</b><span className="small mute">{m.job_title ? ` · ${m.job_title}` : ""} · {m.email}{m.phone ? ` · ${m.phone}` : ""} · {m.user_id ? "signed in" : "not signed in yet"}</span>
                            {canV && <> <button className="link small" onClick={() => {
                              if (window.confirm(`Remove ${m.full_name} from ${v.company}'s team? They will no longer be able to check in.`))
                                run(`${m.full_name} removed from the team.`, () => supabase.rpc("remove_team_member", { member: m.id }));
                            }}>Remove</button></>}</li>))}
                          {!v.vendor_team_members.some((m) => m.active) && <li className="mute small">No team members yet. The contractor adds them from their portal.</li>}
                        </ul>
                      </div>
                      <div>
                        {canV && <RemoveVendor company={v.company} projectName={p.name}
                          onRemove={(reason) => run(`${v.company} removed from ${p.name}.`, () => supabase.rpc("remove_vendor_from_project", { assignment: a.id, p_reason: reason }))} />}
                      </div>
                    </div>
                  </td></tr>)}
              </Fragment>);
          })}
          {!as.length && <tr><td colSpan={5} className="mute">No vendors yet.</td></tr>}
        </tbody>
      </table></div>
      {active && canV && (
        <form onSubmit={invite} className="inline-form">
          <label>Company<input name="company" required /></label>
          <label>Email<input name="email" type="email" required /></label>
          <label>Trade<select name="trade">{Object.entries(TRADES).map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
          <button className="ghost">Invite approved vendor</button>
        </form>)}

      <SiteLogSummary projectId={p.id} vendors={as.filter((a) => a.vendors.status !== "rejected").map((a) => ({ id: a.vendors.id, company: a.vendors.company }))} />

      <h2>Site activity <span className="small mute">· Admin only</span></h2>
      <div className="scroll"><table>
        <thead><tr><th>Vendor</th><th>Check-in</th><th>Check-out</th><th>Location</th><th>Delivery log</th><th>Photos</th></tr></thead>
        <tbody>{visits.map((v) => (
          <tr key={v.id}>
            <td><b>{v.vendors.company}</b>{v.vendor_team_members && <div className="small mute">{v.vendor_team_members.full_name} (team)</div>}</td>
            <td className="nowrap">{fmtTime(v.check_in_at)}</td>
            <td className="nowrap">{v.check_out_at ? fmtTime(v.check_out_at) : <span className="stamp ok">On site</span>}{v.auto_closed && <div className="small warn-t">Auto-closed</div>}</td>
            <td className="small">{v.check_in_lat != null ? `${v.check_in_lat.toFixed(4)}, ${v.check_in_lng!.toFixed(4)}` : "—"}</td>
            <td>{v.delivery_log ?? "—"}</td>
            <td>{v.photo_paths.length ? <PhotoGrid compact bucket="site-photos" photos={v.photo_paths.map((path) => ({ path }))} /> : "—"}</td>
          </tr>))}
          {!visits.length && <tr><td colSpan={6} className="mute">No QR check-ins yet.</td></tr>}
        </tbody>
      </table></div>

      <StaffActivity projectId={p.id} currency={p.currency} />

      <WeeklyReports weekly={weekly} canReview={canR} onChanged={load} />

      <h2>Project photos <span className="small mute">· {allPhotos.length} from check-outs and weekly reports</span></h2>
      <PhotoGrid bucket="site-photos" photos={allPhotos} empty="No photos yet. Contractors add them when they check out or send a weekly report." />

      <ProjectPayments p={p} vendors={as.filter((a) => a.vendors.status !== "rejected")
        .map((a) => ({ id: a.vendors.id, company: a.vendors.company, boq: a.boq_amount }))} />

      <ProjectFinance p={p} />

      <h2>Client reports and closeout</h2>
      {reports.map((r) => <ReportCard key={r.id} r={r} p={p} canPay={canPay} canIssue={canR}
        onPay={() => run("Payment approved.", () => supabase.rpc("approve_payment", { report: r.id }))}
        onBalancePaid={() => run("Balance recorded as paid. Reminders stopped.", () => supabase.rpc("record_balance_paid", { report: r.id }))}
        onGenerate={(balance) => generate(r, balance)} onSend={() => send(r)}
        onDiscard={() => window.confirm("Discard this draft report?") && run("Draft discarded.", () => supabase.rpc("discard_client_report", { report: r.id }))}
        onOpen={(path) => openFile("project-docs", path)} />)}
      {active && canR && (
        <form onSubmit={compile} className="panel stack-form">
          <p className="small mute">Compiling takes each vendor's latest weekly report that was not rejected and makes a draft only Admins can see. Check it, then use Send to client. A completion report asks the client to sign the Job Completion Form, which closes the project.</p>
          <label>Report type<select name="kind"><option value="progress">Progress report</option><option value="completion">Completion report (client signs JCF)</option></select></label>
          <label>Summary for the client (optional, otherwise built from vendor reports)<textarea name="summary" /></label>
          <div><button>Compile draft report</button></div>
        </form>)}

      {profile?.is_super_admin && <ProjectActivity projectId={p.id} />}

      {can(profile, "projects") && profile && (
        <DeleteProject p={p} profile={profile} activeVendors={as.filter((a) => a.vendors.status !== "rejected").length} />)}
    </div>
  );
}

// Admins delete a project with no active contractors or vendors. Otherwise they ask the Super Admin,
// who can delete any project. The database enforces the same rules.
function DeleteProject({ p, profile, activeVendors }: { p: Project; profile: Profile; activeVendors: number }) {
  const nav = useNavigate();
  const [req, setReq] = useState<Deletion | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const direct = activeVendors === 0 || profile.is_super_admin;

  async function load() {
    const { data } = await supabase.from("project_deletions").select(DELETION_COLS)
      .eq("project_id", p.id).eq("status", "pending").maybeSingle();
    setReq(data as unknown as Deletion | null);
  }
  useEffect(() => { load(); }, [p.id]);

  async function call(fn: () => PromiseLike<{ error: unknown }>, ok: string, after?: () => void) {
    setBusy(true); setMsg(null);
    const { error } = await fn();
    setBusy(false);
    if (error) return setMsg({ t: errText(error), err: true });
    setMsg({ t: ok }); if (after) after(); else load();
  }

  function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget), reason = String(f.get("reason") || "").trim();
    if (direct) {
      if (String(f.get("confirm") || "").trim() !== p.name.trim()) return setMsg({ t: "Type the project name exactly to confirm.", err: true });
      call(() => supabase.rpc("delete_project", { pid: p.id, p_reason: reason || null }), `${p.name} deleted.`, () => nav("/admin"));
    } else {
      call(() => supabase.rpc("request_project_deletion", { pid: p.id, p_reason: reason }),
        "Request sent. The Super Admin has been notified.");
    }
  }

  return (
    <>
      <h2>Delete project</h2>
      <div className="panel stack-form">
        {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
        {req ? (<>
          <p>A request to delete this project is waiting for the Super Admin. Asked by {req.requester?.full_name || req.requester?.email || "an Admin"} on {fmtTime(req.requested_at)}. Reason: {req.reason}</p>
          <div className="row-btns">
            {profile.is_super_admin && <button className="danger" disabled={busy} onClick={() => {
              if (window.confirm(`Delete ${p.name} permanently? This cannot be undone.`))
                call(() => supabase.rpc("review_project_deletion", { request: req.id, approve: true }), `${p.name} deleted.`, () => nav("/admin"));
            }}>Approve and delete</button>}
            {profile.is_super_admin && <button className="ghost" disabled={busy}
              onClick={() => call(() => supabase.rpc("review_project_deletion", { request: req.id, approve: false }), "Request declined.")}>Decline</button>}
            {!profile.is_super_admin && req.requested_by === profile.id && <button className="ghost" disabled={busy}
              onClick={() => call(() => supabase.rpc("cancel_project_deletion", { request: req.id }), "Request withdrawn.")}>Withdraw request</button>}
          </div>
        </>) : !open ? (<>
          <p className="small mute">{activeVendors === 0
            ? "This project has no active contractors or vendors, so it can be deleted now."
            : profile.is_super_admin
              ? `This project has ${activeVendors} active contractor${activeVendors === 1 ? "" : "s"} or vendor${activeVendors === 1 ? "" : "s"}. As Super Admin you can still delete it.`
              : `This project has ${activeVendors} active contractor${activeVendors === 1 ? "" : "s"} or vendor${activeVendors === 1 ? "" : "s"}, so deleting it needs the Super Admin's approval.`}</p>
          <div><button className="ghost danger" onClick={() => setOpen(true)}>{direct ? "Delete this project" : "Ask the Super Admin to delete it"}</button></div>
        </>) : (
          <form onSubmit={submit} className="stack-form">
            <p className="small">Deleting removes the project with its contractor assignments, site visits and reports. This cannot be undone.</p>
            <label>Reason{direct ? " (optional)" : ""}<textarea name="reason" required={!direct} /></label>
            {direct && <label>Type the project name to confirm: <b>{p.name}</b><input name="confirm" autoComplete="off" required /></label>}
            <div className="row-btns">
              <button className="danger" disabled={busy}>{direct ? "Delete permanently" : "Send request"}</button>
              <button type="button" className="ghost" onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </form>)}
      </div>
    </>
  );
}

function ReportCard({ r, p, canPay, canIssue, onPay, onBalancePaid, onGenerate, onSend, onDiscard, onOpen }: {
  r: Report; p: Project; canPay: boolean; canIssue: boolean; onPay: () => void; onBalancePaid: () => void;
  onGenerate: (balance: number) => Promise<void>; onSend: () => void; onDiscard: () => void; onOpen: (path: string) => void;
}) {
  const [sig, setSig] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (r.jcf_signature_path) signedUrl("signatures", r.jcf_signature_path).then((u) => setSig(u ?? null)); }, [r.jcf_signature_path]);
  const left = r.payment_due_on ? daysUntil(r.payment_due_on) : null;
  const draft = !r.shared_at;
  const completion = r.kind === "completion";
  return (
    <div className="panel report">
      <div className="titlebar"><b>{completion ? "Completion report" : "Progress report"} · {r.percent_complete}%</b>
        {draft ? <span className="stamp warn">Draft · not sent to client</span> : <span className="small mute">Sent to client {fmtDate(r.shared_at)}</span>}</div>
      <p className="pre">{r.summary}</p>
      {draft && completion && !r.issued_at && (canIssue ? (<>
        <form className="inline-form" onSubmit={async (e) => {
          e.preventDefault(); setBusy(true);
          await onGenerate(Number(new FormData(e.currentTarget).get("balance"))); setBusy(false);
        }}>
          <label>Balance due ({p.currency})<input name="balance" type="number" min="0" step="0.01" required defaultValue={r.balance_due ?? undefined} /></label>
          <button className={r.pdf_path ? "ghost" : ""} disabled={busy}>{busy ? "Generating…" : r.pdf_path ? "Generate PDF again" : "Generate PDF"}</button>
        </form>
        {r.pdf_path && <p className="small" style={{ marginTop: 10 }}>PDF ready · balance due {money(r.balance_due ?? 0, p.currency)} · <button className="link" onClick={() => onOpen(r.pdf_path!)}>Open PDF to check</button></p>}
        <div className="row-btns">
          <button onClick={onSend} disabled={busy || !r.pdf_path || !p.client_rep_email}>Send to client</button>
          <button className="ghost small" onClick={onDiscard} disabled={busy}>Discard draft</button>
        </div>
        <p className="small mute">{!r.pdf_path ? "Generate the PDF first. " : ""}Send to client emails the completion report to {p.client_rep_email ?? "the client representative (add one to the project first)"} with every Admin copied. Payment is due in 30 days, with reminders on day 14 and day 29.</p>
      </>) : <span className="stamp warn">Completion report not yet sent</span>)}
      {draft && !completion && canIssue && (
        <div className="row-btns">
          <button onClick={onSend}>Send to client</button>
          <button className="ghost small" onClick={onDiscard}>Discard draft</button>
          <span className="small mute">The client can't see this report until you send it.</span>
        </div>)}
      {r.issued_at && (
        <div className="cols">
          <div>
            <p className="small">Emailed {fmtDate(r.issued_at)} · {r.pdf_path && <button className="link" onClick={() => onOpen(r.pdf_path!)}>Download PDF</button>}</p>
            <p>Balance due <b>{money(r.balance_due ?? 0, p.currency)}</b> by <b>{fmtDate(r.payment_due_on)}</b></p>
          </div>
          <div>{r.balance_paid_at ? <span className="stamp ok">Balance paid {fmtDate(r.balance_paid_at)}</span>
            : <>
                <span className={`stamp ${left !== null && left < 0 ? "bad" : left !== null && left <= 16 ? "warn" : "muted"}`}>
                  {left === null ? "" : left < 0 ? `Overdue by ${-left} days` : `${left} days left`}</span>
                {canPay && <div><button className="ghost small" onClick={onBalancePaid}>Mark balance paid</button></div>}
              </>}
          </div>
        </div>)}
      {r.kind === "completion" && !r.jcf_signed_at && r.issued_at && <span className="stamp warn">Waiting for client JCF signature</span>}
      {r.jcf_signed_at && (
        <div className="cols">
          <div><p className="small">JCF signed by {r.jcf_signer_name} on {fmtDate(r.jcf_signed_at)}</p>{sig && <img className="sigimg" src={sig} alt="Client signature" />}</div>
          <div>{r.payment_approved_at ? <span className="stamp ok">Payment approved {fmtDate(r.payment_approved_at)}</span>
            : canPay ? <button onClick={onPay}>Approve payment</button> : <p className="small mute">Payment approval needs the Super Admin or an Admin with payment access.</p>}</div>
        </div>)}
    </div>
  );
}

function DocReview({ d, onDone, onError }: { d: Doc; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [rejecting, setRejecting] = useState(false);
  const [busy, setBusy] = useState(false);
  async function review(approve: boolean, note?: string) {
    setBusy(true);
    const { error } = await supabase.rpc("review_document", { doc: d.id, approve, note: note ?? null });
    setBusy(false);
    if (error) onError(errText(error)); else { setRejecting(false); onDone(approve ? `${d.name} approved.` : `${d.name} rejected. The contractor has been told why.`); }
  }
  if (rejecting) return (
    <form className="inline-form" onSubmit={(e) => { e.preventDefault(); review(false, String(new FormData(e.currentTarget).get("note") || "")); }}>
      <input name="note" required placeholder="Why? e.g. photo is blurry, ID has expired" autoFocus />
      <button className="danger small" disabled={busy}>Reject</button>
      <button type="button" className="ghost small" onClick={() => setRejecting(false)}>Cancel</button>
    </form>);
  return (
    <span className="row-btns">
      {d.status !== "approved" && <button className="ghost small" disabled={busy} onClick={() => review(true)}>Approve</button>}
      {d.status !== "rejected" && <button className="ghost small danger" disabled={busy} onClick={() => setRejecting(true)}>Reject</button>}
    </span>);
}

// Generates the contractor agreement from a template, lets the Admin edit it, builds the PDF and
// assigns it to the contractor, who reads and signs it on the website before mobilization.
function ContractEditor({ p, a, onDone, onError }: { p: Project; a: Assignment; onDone: (t: string) => void; onError: (t: string) => void }) {
  const [terms, setTerms] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const info = { project: p, company: a.vendors.company, trade: TRADES[a.vendors.trade] ?? a.vendors.trade, boq_amount: a.boq_amount };
  async function preview() {
    try {
      const url = URL.createObjectURL(await buildContractPdf(info, terms!));
      window.open(url, "_blank", "noopener");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) { onError(errText(e)); }
  }
  async function assign() {
    setBusy(true);
    try {
      const blob = await buildContractPdf(info, terms!);
      const path = `${p.id}/${a.id}/contract-${Date.now()}.pdf`;
      const up = await supabase.storage.from("contracts").upload(path, blob, { contentType: "application/pdf" });
      if (up.error) throw up.error;
      const { error } = await supabase.rpc("assign_contract", { assignment: a.id, p_terms: terms, p_pdf_path: path });
      if (error) throw error;
      setTerms(null);
      onDone(`Contract sent to ${a.vendors.company}. They'll sign it on the website${a.stage === "contract_to_sign" ? "" : " once their BOQ is approved"}.`);
    } catch (e) { onError(errText(e)); }
    setBusy(false);
  }
  if (terms === null) return (
    <p><button className="ghost small" onClick={() => setTerms(a.contract_terms ?? contractTemplate(info))}>
      {a.contract_terms ? "Edit and resend contract" : "Generate contract"}</button></p>);
  return (
    <div className="stack-form">
      <label>Contract terms (edit anything before sending)<textarea rows={14} value={terms} onChange={(e) => setTerms(e.target.value)} /></label>
      {a.boq_amount == null && <p className="small warn-t">No approved BOQ yet, so the price says "the amount in the BOQ approved by Gohit 360". Generate after approving the BOQ to put the amount in.</p>}
      <div className="row-btns">
        <button disabled={busy || !terms.trim()} onClick={assign}>{busy ? "Sending…" : "Assign to contractor for signing"}</button>
        <button type="button" className="ghost" onClick={preview}>Preview PDF</button>
        <button type="button" className="ghost" onClick={() => setTerms(contractTemplate(info))}>Reset to template</button>
        <button type="button" className="ghost" onClick={() => setTerms(null)}>Cancel</button>
      </div>
    </div>);
}

function RemoveVendor({ company, projectName, onRemove }: { company: string; projectName: string; onRemove: (reason: string) => void }) {
  const [open, setOpen] = useState(false);
  if (!open) return <p><button className="ghost small danger" onClick={() => setOpen(true)}>Remove from project</button></p>;
  return (
    <form className="stack-form" onSubmit={(e) => {
      e.preventDefault();
      const reason = String(new FormData(e.currentTarget).get("reason") || "").trim();
      if (window.confirm(`Remove ${company} from ${projectName}?`)) onRemove(reason);
    }}>
      <p className="small">Removing takes {company} and their team off this project and checks out anyone still on site. Their site visits, weekly reports and payments stay on record. They are told the reason.</p>
      <label>Reason<textarea name="reason" required /></label>
      <div className="row-btns"><button className="danger">Remove {company}</button><button type="button" className="ghost" onClick={() => setOpen(false)}>Cancel</button></div>
    </form>);
}

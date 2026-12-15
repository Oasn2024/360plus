import { useEffect, useRef, useState } from "react";
import { useParams } from "react-router-dom";
import SignaturePad, { type SignaturePadHandle } from "../../components/SignaturePad";
import { useAuth } from "../../lib/auth";
import { errText, fmtDate, money, PROJECT_COLS, signedUrl, supabase, TRADES, type Project } from "../../lib/supabase";

type Report = { id: string; kind: "progress" | "completion"; percent_complete: number; summary: string; contractors: string[];
  assigned_at: string; shared_at: string | null; jcf_signed_at: string | null; jcf_signer_name: string | null; jcf_signature_path: string | null; payment_approved_at: string | null;
  pdf_path: string | null; balance_due: number | null; issued_at: string | null; payment_due_on: string | null; balance_paid_at: string | null };

export default function ClientProject() {
  const { id } = useParams();
  const { profile } = useAuth();
  const [p, setP] = useState<Project | null>(null);
  const [reports, setReports] = useState<Report[]>([]);
  const [contractors, setContractors] = useState<{ company: string; trade: string }[]>([]);
  const [sig, setSig] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const pad = useRef<SignaturePadHandle>(null);

  async function load() {
    const [a, b, c] = await Promise.all([
      supabase.from("projects").select(PROJECT_COLS).eq("id", id!).single(),
      supabase.from("client_reports").select("id,kind,percent_complete,summary,contractors,assigned_at,shared_at,jcf_signed_at,jcf_signer_name,jcf_signature_path,payment_approved_at,pdf_path,balance_due,issued_at,payment_due_on,balance_paid_at")
        .eq("project_id", id!).order("shared_at", { ascending: false }),
      supabase.rpc("project_contractors", { pid: id }),
    ]);
    setP(a.data as Project); setReports((b.data ?? []) as Report[]); setContractors((c.data ?? []) as { company: string; trade: string }[]);
    const signed = ((b.data ?? []) as Report[]).find((r) => r.jcf_signature_path);
    if (signed) setSig((await signedUrl("signatures", signed.jcf_signature_path!)) ?? null);
  }
  useEffect(() => { load(); }, [id]);

  async function sign(e: React.FormEvent<HTMLFormElement>, r: Report) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get("name"));
    if (pad.current?.isEmpty()) return setMsg({ t: "Draw your signature first.", err: true });
    setBusy(true);
    const blob = await pad.current!.toBlob();
    const path = `${profile!.id}/jcf-${r.id}.png`;
    const up = await supabase.storage.from("signatures").upload(path, blob!, { contentType: "image/png", upsert: false });
    if (up.error) { setBusy(false); return setMsg({ t: errText(up.error), err: true }); }
    const { error } = await supabase.rpc("sign_jcf", { report: r.id, p_signer: name, p_signature_path: path });
    setBusy(false);
    if (error) return setMsg({ t: errText(error), err: true });
    setMsg({ t: "Job Completion Form signed. The project is closed and payment approval has started." });
    load();
  }

  if (!p) return <p className="mute">Loading…</p>;
  const latest = reports[0];
  const completion = reports.find((r) => r.kind === "completion");

  return (
    <div className="client">
      {msg && <div className={`flash ${msg.err ? "err" : ""}`}>{msg.t}</div>}
      <div>
        <h1>{p.name}</h1>
        <p className="mute">{p.address}</p>
        {latest ? (
          <div className="panel">
            <span className="small mute">Overall progress · report shared {fmtDate(latest.shared_at ?? latest.assigned_at)}</span>
            <div className="big">{latest.percent_complete}%</div>
            <div className="meter"><i style={{ width: `${latest.percent_complete}%` }} /></div>
            <p className="pre">{latest.summary}</p>
          </div>
        ) : <div className="panel"><p>No report shared yet. Your Gohit 360 admin will post progress reports here.</p></div>}
        <h2>Contractors on site</h2>
        <ul>{contractors.map((c) => <li key={c.company}><b>{c.company}</b> · {TRADES[c.trade] ?? c.trade}</li>)}</ul>
        {reports.length > 1 && (<><h2>Earlier reports</h2>
          <ul>{reports.slice(1).map((r) => <li key={r.id}>{fmtDate(r.shared_at ?? r.assigned_at)} · {r.kind} · {r.percent_complete}%</li>)}</ul></>)}
      </div>
      <div>
        {completion?.issued_at && (
          <div className="panel">
            <h2>Completion report and balance</h2>
            {completion.pdf_path && <p><button onClick={async () => {
              const u = await signedUrl("project-docs", completion.pdf_path!);
              if (u) window.open(u, "_blank", "noopener"); else setMsg({ t: "Could not open the report", err: true });
            }}>Download completion report (PDF)</button></p>}
            {completion.balance_paid_at
              ? <p><span className="stamp ok">Balance paid {fmtDate(completion.balance_paid_at)}</span></p>
              : <p>Balance due <b>{money(completion.balance_due ?? 0, p.currency)}</b> by <b>{fmtDate(completion.payment_due_on)}</b>.</p>}
          </div>)}
        <div className="panel">
          <h2>Job Completion Form</h2>
          {!completion && <p className="mute">Available when Gohit 360 shares the completion report.</p>}
          {completion?.jcf_signed_at && (<>
            <p><span className="stamp ok">Signed {fmtDate(completion.jcf_signed_at)}</span></p>
            {sig && <img className="sigimg" src={sig} alt="Your signature" />}
            <p>Project closed. Payment {completion.payment_approved_at ? "approved" : "is with Gohit 360 for approval"}.</p>
            {p.closed_at && <p className="small mute">You can view this project until {fmtDate(new Date(new Date(p.closed_at).getTime() + 30 * 864e5).toISOString())}.</p>}
          </>)}
          {completion && !completion.jcf_signed_at && (
            <form onSubmit={(e) => sign(e, completion)} className="stack-form">
              <p className="small">Signing confirms the work in the completion report is done and starts payment approval. The project then closes.</p>
              <label>Full name<input name="name" required /></label>
              <label className="chk"><input type="checkbox" required /> I confirm the work is complete</label>
              <SignaturePad ref={pad} />
              <div className="row-btns"><button disabled={busy}>{busy ? "Signing…" : "Sign JCF"}</button>
                <button type="button" className="ghost" onClick={() => pad.current?.clear()}>Clear</button></div>
            </form>)}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { can, useAuth } from "../../lib/auth";
import DeletionRequests from "../../components/DeletionRequests";
import { errText, fmtDate, money, PROJECT_COLS, safeName, supabase, type Client, type Project } from "../../lib/supabase";

type Fin = { project_id: string; capital: number; interest: number; spent: number; profit: number; projected_profit: number };

export default function Projects() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const [rows, setRows] = useState<Project[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [clients, setClients] = useState<Client[]>([]);
  const [clientFilter, setClientFilter] = useState("");
  const [fin, setFin] = useState<Map<string, Fin>>(new Map());
  // Filled from an existing client when the representative email matches one.
  const [clientName, setClientName] = useState("");
  const [repName, setRepName] = useState("");
  const [repEmail, setRepEmail] = useState("");

  function load() {
    supabase.from("projects").select(PROJECT_COLS).order("created_at", { ascending: false })
      .then(({ data, error }) => { if (error) setMsg(errText(error)); else setRows((data ?? []) as Project[]); });
    supabase.rpc("project_finance_summary")
      .then(({ data }) => setFin(new Map(((data ?? []) as Fin[]).map((f) => [f.project_id, f]))));
    supabase.from("clients").select("id,name,rep_name,rep_email").order("name")
      .then(({ data }) => setClients((data ?? []) as Client[]));
  }
  useEffect(load, []);

  const existing = clients.find((c) => c.rep_email === repEmail.trim().toLowerCase());
  const countFor = (cid: string) => rows.filter((r) => r.client_id === cid).length;
  function pickEmail(v: string) {
    setRepEmail(v);
    const c = clients.find((x) => x.rep_email === v.trim().toLowerCase());
    if (c) { setClientName(c.name); setRepName(c.rep_name ?? ""); }
  }

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const doc = f.get("approval") as File | null;
    if (!doc || !doc.size) return setMsg("Attach the approval document signed by the client.");
    setBusy(true); setMsg(null);
    // The project id is chosen here so the approval document can be stored under it before the project exists.
    const id = crypto.randomUUID();
    const path = `${id}/approval-${Date.now()}-${safeName(doc.name)}`;
    const up = await supabase.storage.from("project-docs").upload(path, doc);
    if (up.error) { setBusy(false); return setMsg(errText(up.error)); }
    const lat = String(f.get("lat") || ""), lng = String(f.get("lng") || "");
    const { error } = await supabase.from("projects").insert({
      id,
      name: String(f.get("name")).trim(),
      address: String(f.get("address")).trim(),
      client_name: String(f.get("client")).trim(),  // the database attaches the project to the client that owns this email
      client_rep_name: String(f.get("rep_name")).trim(),
      client_rep_email: String(f.get("rep_email")).trim().toLowerCase(),
      approval_doc_path: path,
      value: Number(f.get("value")),
      currency: f.get("currency"),
      timezone: String(f.get("tz")),
      work_order_ref: String(f.get("wo") || "") || null,
      work_order_approved_on: String(f.get("wo_date")),
      site_lat: lat ? Number(lat) : null,
      site_lng: lng ? Number(lng) : null,
      created_by: profile!.id,
    });
    setBusy(false);
    if (error) return setMsg(errText(error));
    nav(`/admin/projects/${id}`);
  }

  const active = rows.filter((r) => r.status === "active");
  const shown = clientFilter ? rows.filter((r) => r.client_id === clientFilter) : rows;
  return (
    <div>
      <div className="titlebar">
        <h1>Projects</h1>
        {can(profile, "projects") && <button onClick={() => setShowNew(!showNew)}>{showNew ? "Cancel" : "New project"}</button>}
      </div>
      {msg && <p className="error">{msg}</p>}
      {profile?.is_super_admin && <DeletionRequests onChange={load} />}
      {showNew && (
        <form onSubmit={create} className="panel grid-form">
          <p className="span mute small">Create a project only after the client has approved it. Attach the approval document the client signed. A site QR code and client access code are generated automatically.</p>
          <label className="span">Project name<input name="name" required /></label>
          <label className="span">Site address<input name="address" required /></label>
          <label className="span">Client representative email
            <input name="rep_email" type="email" required list="client-emails" value={repEmail} onChange={(e) => pickEmail(e.target.value)} autoComplete="off" />
            <datalist id="client-emails">{clients.map((c) => <option key={c.id} value={c.rep_email}>{c.name}</option>)}</datalist>
          </label>
          {existing && <p className="span small ok-t">Existing client: {existing.name} already has {countFor(existing.id)} project{countFor(existing.id) === 1 ? "" : "s"}. This project will be added under them, and their representative will see it in their client portal.</p>}
          <label>Client name<input name="client" required value={clientName} onChange={(e) => setClientName(e.target.value)} /></label>
          <label>Client representative<input name="rep_name" required placeholder="Full name" value={repName} onChange={(e) => setRepName(e.target.value)} /></label>
          <label>Client time zone<select name="tz" defaultValue="Africa/Lagos">
            {["Africa/Lagos", "Africa/Accra", "Europe/London", "America/New_York", "America/Chicago", "America/Los_Angeles"].map((z) => <option key={z}>{z}</option>)}
          </select></label>
          <label>Total project cost<input name="value" type="number" min="0.01" step="0.01" required /></label>
          <label>Currency<select name="currency"><option>USD</option><option>NGN</option></select></label>
          <label>Work order reference<input name="wo" /></label>
          <label>Approved by client on<input name="wo_date" type="date" required /></label>
          <label className="span">Approval document signed by the client<input name="approval" type="file" required accept=".pdf,.jpg,.jpeg,.png,.docx" /></label>
          <label>Site latitude (optional)<input name="lat" type="number" step="any" placeholder="6.4413" /></label>
          <label>Site longitude (optional)<input name="lng" type="number" step="any" placeholder="3.4722" /></label>
          <p className="span small mute">With site coordinates, vendors can only check in within 500 m of the site.</p>
          <div className="span"><button disabled={busy}>{busy ? "Creating…" : "Create project"}</button></div>
        </form>
      )}
      {clients.length > 1 && (
        <label className="inline-form">Client
          <select value={clientFilter} onChange={(e) => setClientFilter(e.target.value)}>
            <option value="">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name} · {c.rep_email} ({countFor(c.id)})</option>)}
          </select>
        </label>)}
      <div className="scroll">
        <table>
          <thead><tr><th>Project</th><th>Client</th><th>Total cost</th><th>Capital raised</th><th>Spent</th><th>Profit</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/admin/projects/${p.id}`}><b>{p.name}</b></Link><div className="small mute">{p.address}</div></td>
                <td>{p.client_name}<div className="small mute">{p.client_rep_email}</div></td>
                <td className="nowrap">{money(p.value, p.currency)}</td>
                <FinCells f={fin.get(p.id)} c={p.currency} />
                <td><span className={`stamp ${p.status === "active" ? "ok" : "muted"}`}>{p.status}</span></td>
                <td className="nowrap">{fmtDate(p.created_at)}</td>
              </tr>
            ))}
            {!shown.length && <tr><td colSpan={8} className="mute">No projects yet.</td></tr>}
          </tbody>
        </table>
      </div>
      {shown.length > 0 && <FinTotals rows={shown} fin={fin} />}
      <p className="small mute">{active.length} active · {rows.length - active.length} closed or archived</p>
    </div>
  );
}

function FinCells({ f, c }: { f?: Fin; c: string }) {
  if (!f) return <><td className="mute">—</td><td className="mute">—</td><td className="mute">—</td></>;
  return <>
    <td className="nowrap">{money(f.capital, c)}{Number(f.interest) > 0 && <div className="small mute">interest {money(f.interest, c)}</div>}</td>
    <td className="nowrap">{money(f.spent, c)}</td>
    <td className="nowrap"><span className={f.profit < 0 ? "bad-t" : ""}>{money(f.profit, c)}</span>
      <div className={`small ${f.projected_profit < 0 ? "bad-t" : "mute"}`}>projected {money(f.projected_profit, c)}</div></td>
  </>;
}

// Totals across the listed projects, one line per currency.
function FinTotals({ rows, fin }: { rows: Project[]; fin: Map<string, Fin> }) {
  const by = new Map<string, { value: number; capital: number; interest: number; spent: number; profit: number; projected: number }>();
  rows.forEach((p) => {
    const f = fin.get(p.id); if (!f) return;
    const t = by.get(p.currency) ?? { value: 0, capital: 0, interest: 0, spent: 0, profit: 0, projected: 0 };
    t.value += Number(p.value); t.capital += Number(f.capital); t.interest += Number(f.interest); t.spent += Number(f.spent);
    t.profit += Number(f.profit); t.projected += Number(f.projected_profit);
    by.set(p.currency, t);
  });
  if (!by.size) return null;
  return (
    <div className="scroll"><table>
      <thead><tr><th>Totals</th><th>Total cost</th><th>Capital raised</th><th>Interest</th><th>Spent</th><th>Profit so far</th><th>Projected profit</th></tr></thead>
      <tbody>{[...by.entries()].map(([c, t]) => (
        <tr key={c}><td><b>{c}</b></td><td className="nowrap">{money(t.value, c)}</td><td className="nowrap">{money(t.capital, c)}</td>
          <td className="nowrap">{money(t.interest, c)}</td><td className="nowrap">{money(t.spent, c)}</td>
          <td className={`nowrap ${t.profit < 0 ? "bad-t" : ""}`}>{money(t.profit, c)}</td>
          <td className={`nowrap ${t.projected < 0 ? "bad-t" : ""}`}>{money(t.projected, c)}</td></tr>))}
      </tbody>
    </table></div>);
}

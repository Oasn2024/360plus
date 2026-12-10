import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { can, useAuth } from "../../lib/auth";
import { errText, fmtDate, money, PROJECT_COLS, safeName, supabase, type Project } from "../../lib/supabase";

export default function Projects() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const [rows, setRows] = useState<Project[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    supabase.from("projects").select(PROJECT_COLS).order("created_at", { ascending: false })
      .then(({ data, error }) => { if (error) setMsg(errText(error)); else setRows((data ?? []) as Project[]); });
  }, []);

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
      client_name: String(f.get("client")).trim(),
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
  return (
    <div>
      <div className="titlebar">
        <h1>Projects</h1>
        {can(profile, "projects") && <button onClick={() => setShowNew(!showNew)}>{showNew ? "Cancel" : "New project"}</button>}
      </div>
      {msg && <p className="error">{msg}</p>}
      {showNew && (
        <form onSubmit={create} className="panel grid-form">
          <p className="span mute small">Create a project only after the client has approved it. Attach the approval document the client signed. A site QR code and client access code are generated automatically.</p>
          <label className="span">Project name<input name="name" required /></label>
          <label className="span">Site address<input name="address" required /></label>
          <label>Client name<input name="client" required /></label>
          <label>Client representative<input name="rep_name" required placeholder="Full name" /></label>
          <label>Client representative email<input name="rep_email" type="email" required /></label>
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
      <div className="scroll">
        <table>
          <thead><tr><th>Project</th><th>Client</th><th>Total cost</th><th>Status</th><th>Created</th></tr></thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/admin/projects/${p.id}`}><b>{p.name}</b></Link><div className="small mute">{p.address}</div></td>
                <td>{p.client_name}</td>
                <td className="nowrap">{money(p.value, p.currency)}</td>
                <td><span className={`stamp ${p.status === "active" ? "ok" : "muted"}`}>{p.status}</span></td>
                <td className="nowrap">{fmtDate(p.created_at)}</td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={5} className="mute">No projects yet.</td></tr>}
          </tbody>
        </table>
      </div>
      <p className="small mute">{active.length} active · {rows.length - active.length} closed or archived</p>
    </div>
  );
}

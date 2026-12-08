import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { can, useAuth } from "../../lib/auth";
import { errText, fmtDate, money, PROJECT_COLS, supabase, type Project } from "../../lib/supabase";

export default function Projects() {
  const { profile } = useAuth();
  const nav = useNavigate();
  const [rows, setRows] = useState<Project[]>([]);
  const [showNew, setShowNew] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    supabase.from("projects").select(PROJECT_COLS).order("created_at", { ascending: false })
      .then(({ data, error }) => { if (error) setMsg(errText(error)); else setRows((data ?? []) as Project[]); });
  }, []);

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const lat = String(f.get("lat") || ""), lng = String(f.get("lng") || "");
    const { data, error } = await supabase.from("projects").insert({
      name: String(f.get("name")).trim(),
      address: String(f.get("address")).trim(),
      client_name: String(f.get("client")).trim(),
      value: Number(f.get("value")),
      currency: f.get("currency"),
      timezone: String(f.get("tz")),
      work_order_ref: String(f.get("wo") || "") || null,
      work_order_approved_on: String(f.get("wo_date")),
      site_lat: lat ? Number(lat) : null,
      site_lng: lng ? Number(lng) : null,
      created_by: profile!.id,
    }).select("id").single();
    if (error) return setMsg(errText(error));
    nav(`/admin/projects/${data.id}`);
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
          <p className="span mute small">Create a project only after the client has approved the work order. A site QR code and client access code are generated automatically.</p>
          <label className="span">Project name<input name="name" required /></label>
          <label className="span">Site address<input name="address" required /></label>
          <label>Client name<input name="client" required /></label>
          <label>Client time zone<select name="tz" defaultValue="Africa/Lagos">
            {["Africa/Lagos", "Africa/Accra", "Europe/London", "America/New_York", "America/Chicago", "America/Los_Angeles"].map((z) => <option key={z}>{z}</option>)}
          </select></label>
          <label>Contract value<input name="value" type="number" min="0" step="0.01" required /></label>
          <label>Currency<select name="currency"><option>USD</option><option>NGN</option></select></label>
          <label>Work order reference<input name="wo" /></label>
          <label>Work order approved on<input name="wo_date" type="date" required /></label>
          <label>Site latitude (optional)<input name="lat" type="number" step="any" placeholder="6.4413" /></label>
          <label>Site longitude (optional)<input name="lng" type="number" step="any" placeholder="3.4722" /></label>
          <p className="span small mute">With site coordinates, vendors can only check in within 500 m of the site.</p>
          <div className="span"><button>Create project</button></div>
        </form>
      )}
      <div className="scroll">
        <table>
          <thead><tr><th>Project</th><th>Client</th><th>Value</th><th>Status</th><th>Created</th></tr></thead>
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

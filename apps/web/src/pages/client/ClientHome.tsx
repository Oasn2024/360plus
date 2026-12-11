import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { errText, fmtDate, PROJECT_COLS, supabase, type Project } from "../../lib/supabase";

export default function ClientHome() {
  const [rows, setRows] = useState<Project[]>([]);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const { data } = await supabase.from("projects").select(PROJECT_COLS).order("created_at", { ascending: false });
    setRows((data ?? []) as Project[]);
  }
  useEffect(() => { load(); }, []);

  async function redeem(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, code = String(new FormData(form).get("code"));
    const { error } = await supabase.rpc("redeem_client_code", { code });
    if (error) return setMsg(errText(error));
    setMsg(null); form.reset(); load();
  }

  return (
    <div className="narrow">
      <h1>My projects</h1>
      {rows.map((p) => (
        <Link key={p.id} to={`/client/projects/${p.id}`} className="panel card-link">
          <b>{p.name}</b><span className="small mute">{p.address}</span>
          <span className={`stamp ${p.status === "active" ? "ok" : "muted"}`}>{p.status === "active" ? "In progress" : `Closed ${fmtDate(p.closed_at)}`}</span>
        </Link>))}
      {!rows.length && <p className="mute">No projects yet. Projects for your company appear here automatically when you sign in with the email your Gohit 360 admin has on file. You can also enter an access code.</p>}
      <form onSubmit={redeem} className="inline-form">
        <label>Project access code<input name="code" required placeholder="GH-XXXXXX" autoComplete="off" /></label>
        <button>Add project</button>
      </form>
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}

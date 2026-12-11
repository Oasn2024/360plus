import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { DELETION_COLS, errText, fmtTime, supabase, type Deletion } from "../lib/supabase";

// Super Admin: project deletion requests from Admins, for projects that have active contractors or vendors.
export default function DeletionRequests({ onChange }: { onChange?: () => void }) {
  const [rows, setRows] = useState<Deletion[]>([]);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function load() {
    const { data, error } = await supabase.from("project_deletions").select(DELETION_COLS)
      .eq("status", "pending").order("requested_at");
    if (error) setMsg({ t: errText(error), err: true }); else setRows((data ?? []) as unknown as Deletion[]);
  }
  useEffect(() => { load(); }, []);

  async function review(d: Deletion, approve: boolean, note: string) {
    if (approve && !window.confirm(`Delete ${d.project_name} permanently? Its contractors, site visits and reports are removed too. This cannot be undone.`)) return;
    setBusy(d.id); setMsg(null);
    const { error } = await supabase.rpc("review_project_deletion", { request: d.id, approve, note: note || null });
    setBusy(null);
    if (error) return setMsg({ t: errText(error), err: true });
    setMsg({ t: approve ? `${d.project_name} deleted.` : `Request to delete ${d.project_name} declined.` });
    await load(); onChange?.();
  }

  if (!rows.length && !msg) return null;
  return (
    <div className="panel">
      <h2>Project deletion requests</h2>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
      {rows.map((d) => (
        <form key={d.id} className="stack-form" onSubmit={(e) => e.preventDefault()}>
          <p>
            <b>{d.project_id ? <Link to={`/admin/projects/${d.project_id}`}>{d.project_name}</Link> : d.project_name}</b>
            {d.client_name && <span className="mute"> · {d.client_name}</span>}
            <br /><span className="small">Asked by {d.requester?.full_name || d.requester?.email || "an Admin"} on {fmtTime(d.requested_at)}
              {d.had_active_vendors && <span className="warn-t"> · has active contractors or vendors</span>}</span>
            <br />Reason: {d.reason}
          </p>
          <div className="row-btns">
            <button type="button" className="danger" disabled={busy === d.id}
              onClick={(e) => review(d, true, String(new FormData(e.currentTarget.form!).get("note") || ""))}>Approve and delete</button>
            <input name="note" placeholder="Note to the Admin (optional)" />
            <button type="button" className="ghost" disabled={busy === d.id}
              onClick={(e) => review(d, false, String(new FormData(e.currentTarget.form!).get("note") || ""))}>Decline</button>
          </div>
        </form>))}
      {!rows.length && <p className="small mute">No requests waiting.</p>}
    </div>
  );
}

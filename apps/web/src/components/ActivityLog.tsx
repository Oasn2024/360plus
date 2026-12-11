import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { errText, fmtTime, supabase } from "../lib/supabase";

export type Activity = {
  id: number; at: string; actor_id: string | null; actor_name: string | null; project_id: string | null; project_name: string | null;
  entity: string; action: string; summary: string; changes: Record<string, [unknown, unknown]>;
};
export const ACTIVITY_COLS = "id,at,actor_id,actor_name,project_id,project_name,entity,action,summary,changes";

const FIELD: Record<string, string> = {
  name: "Name", address: "Address", client_name: "Client", value: "Total cost", currency: "Currency", status: "Status",
  client_rep_name: "Client rep", client_rep_email: "Client rep email", work_order_ref: "Work order",
  work_order_approved_on: "Work order approved", site_lat: "Site latitude", site_lng: "Site longitude",
  checkin_radius_m: "Check-in radius (m)", timezone: "Time zone", approval_doc_path: "Approval document", stage: "Stage",
  amount: "Amount", review_note: "Note", closed_at: "Closed", qr_active: "QR code on",
};
const show = (v: unknown) => v == null || v === "" ? "—" : typeof v === "boolean" ? (v ? "yes" : "no") : String(v);

// The changed fields of an edit, for the entries whose summary does not already say it all.
export function changeText(a: Activity) {
  if (a.action !== "update" || (a.entity !== "projects" && !a.summary.startsWith("Edited"))) return "";
  return Object.entries(a.changes)
    .filter(([k]) => !k.endsWith("_by") && !k.endsWith("_path") || k === "approval_doc_path")
    .map(([k, [o, n]]) => `${FIELD[k] ?? k.replace(/_/g, " ")}: ${show(o)} → ${show(n)}`).join("; ");
}

export function ActivityTable({ rows, showProject }: { rows: Activity[]; showProject?: boolean }) {
  return (
    <div className="scroll"><table>
      <thead><tr><th>When</th><th>Admin</th>{showProject && <th>Project</th>}<th>What they did</th></tr></thead>
      <tbody>
        {rows.map((a) => {
          const detail = changeText(a);
          return (
            <tr key={a.id}>
              <td className="nowrap">{fmtTime(a.at)}</td>
              <td>{a.actor_name ?? "Removed account"}</td>
              {showProject && <td>{a.project_id ? <Link to={`/admin/projects/${a.project_id}`}>{a.project_name ?? "Project"}</Link>
                : a.project_name ?? <span className="mute">Vendor profile</span>}</td>}
              <td>{a.summary}{detail && <div className="small mute">{detail}</div>}</td>
            </tr>);
        })}
        {!rows.length && <tr><td colSpan={showProject ? 4 : 3} className="mute">No Admin activity yet.</td></tr>}
      </tbody>
    </table></div>
  );
}

// Super Admin only: what each Admin changed on this project. The database only returns rows to the Super Admin.
export default function ProjectActivity({ projectId }: { projectId: string }) {
  const [rows, setRows] = useState<Activity[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    supabase.from("admin_activity").select(ACTIVITY_COLS).eq("project_id", projectId).order("at", { ascending: false }).limit(all ? 1000 : 25)
      .then(({ data, error }) => { if (error) setErr(errText(error)); else setRows((data ?? []) as Activity[]); });
  }, [projectId, all]);
  return (
    <>
      <h2>Admin activity <span className="small mute">· Super Admin only</span></h2>
      {err && <p className="error">{err}</p>}
      <ActivityTable rows={rows} />
      <div className="row-btns">
        {!all && rows.length >= 25 && <button className="ghost small" onClick={() => setAll(true)}>Show all</button>}
        <Link to={`/admin/activity?project=${projectId}`} className="small">Open in the activity log to filter or print</Link>
      </div>
    </>
  );
}

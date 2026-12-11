import { useState } from "react";
import { errText, PROJECT_COLS, safeName, supabase, type Project } from "../lib/supabase";

const ZONES = ["Africa/Lagos", "Africa/Accra", "Europe/London", "America/New_York", "America/Chicago", "America/Los_Angeles"];

// Edit a project's details in place (Admins with project access). Every change is recorded in the
// Super Admin's activity log with the old and new values.
export default function EditProject({ p, onSaved, onCancel }: { p: Project; onSaved: (p: Project, msg: string) => void; onCancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setErr(null);
    const lat = String(f.get("lat") || "").trim(), lng = String(f.get("lng") || "").trim();
    const changes: Record<string, unknown> = {
      name: String(f.get("name")).trim(),
      address: String(f.get("address")).trim(),
      client_name: String(f.get("client")).trim(),
      client_rep_name: String(f.get("rep_name")).trim(),
      client_rep_email: String(f.get("rep_email")).trim().toLowerCase(),
      value: Number(f.get("value")),
      currency: f.get("currency"),
      timezone: String(f.get("tz")),
      work_order_ref: String(f.get("wo") || "").trim() || null,
      work_order_approved_on: String(f.get("wo_date")),
      site_lat: lat ? Number(lat) : null,
      site_lng: lng ? Number(lng) : null,
      checkin_radius_m: Number(f.get("radius")) || 500,
    };
    const doc = f.get("approval") as File | null;
    if (doc && doc.size) {
      const path = `${p.id}/approval-${Date.now()}-${safeName(doc.name)}`;
      const up = await supabase.storage.from("project-docs").upload(path, doc);
      if (up.error) { setBusy(false); return setErr(errText(up.error)); }
      changes.approval_doc_path = path;
    }
    // Only send what changed, so the activity log shows exactly what was edited.
    const diff = Object.fromEntries(Object.entries(changes).filter(([k, v]) => (p as unknown as Record<string, unknown>)[k] !== v
      && !(typeof v === "number" && Number((p as unknown as Record<string, unknown>)[k]) === v)));
    if (!Object.keys(diff).length) { setBusy(false); return onCancel(); }
    const { data, error } = await supabase.from("projects").update(diff).eq("id", p.id).select(PROJECT_COLS).maybeSingle();
    setBusy(false);
    if (error) return setErr(errText(error));
    if (!data) return setErr("You don't have permission to edit this project.");
    onSaved(data as Project, "Project saved.");
  }

  return (
    <form onSubmit={save} className="panel grid-form">
      <h3 className="span">Edit project</h3>
      {err && <p className="span error">{err}</p>}
      <label className="span">Project name<input name="name" required defaultValue={p.name} /></label>
      <label className="span">Site address<input name="address" required defaultValue={p.address} /></label>
      <label>Client name<input name="client" required defaultValue={p.client_name} /></label>
      <label>Client representative<input name="rep_name" required defaultValue={p.client_rep_name ?? ""} /></label>
      <label className="span">Client representative email<input name="rep_email" type="email" required defaultValue={p.client_rep_email ?? ""} /></label>
      <p className="span small mute">Changing the email moves this project to the client that owns the new email; that client's representative will see it in their portal.</p>
      <label>Total project cost<input name="value" type="number" min="0.01" step="0.01" required defaultValue={p.value} /></label>
      <label>Currency<select name="currency" defaultValue={p.currency}><option>USD</option><option>NGN</option></select></label>
      <label>Work order reference<input name="wo" defaultValue={p.work_order_ref ?? ""} /></label>
      <label>Approved by client on<input name="wo_date" type="date" required defaultValue={p.work_order_approved_on} /></label>
      <label>Client time zone<select name="tz" defaultValue={p.timezone}>
        {(ZONES.includes(p.timezone) ? ZONES : [p.timezone, ...ZONES]).map((z) => <option key={z}>{z}</option>)}
      </select></label>
      <label>Check-in distance from site (m)<input name="radius" type="number" min="50" step="1" defaultValue={p.checkin_radius_m} /></label>
      <label>Site latitude<input name="lat" type="number" step="any" defaultValue={p.site_lat ?? ""} /></label>
      <label>Site longitude<input name="lng" type="number" step="any" defaultValue={p.site_lng ?? ""} /></label>
      <label className="span">Replace the signed approval document (optional)<input name="approval" type="file" accept=".pdf,.jpg,.jpeg,.png,.docx" /></label>
      <div className="span row-btns">
        <button disabled={busy}>{busy ? "Saving…" : "Save changes"}</button>
        <button type="button" className="ghost" onClick={onCancel} disabled={busy}>Cancel</button>
      </div>
    </form>
  );
}

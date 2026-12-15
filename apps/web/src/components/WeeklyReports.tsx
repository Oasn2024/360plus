import { Fragment, useState } from "react";
import { errText, fmtDate, fmtTime, supabase } from "../lib/supabase";
import PhotoGrid from "./PhotoGrid";

// Admin review of contractors' weekly progress reports: open, edit, delete, and approve or reject
// with a comment that tells the contractor why. The database checks permissions and sends the
// contractor a notification with the comment.

export type Weekly = {
  id: string; week_ending: string; percent_complete: number; work_done: string; issues: string | null; next_week: string | null;
  photo_paths: string[]; submitted_at: string; status: "submitted" | "approved" | "rejected"; review_comment: string | null;
  reviewed_at: string | null; edited_at: string | null; resubmitted_at: string | null;
  vendors: { company: string }; reviewer: { full_name: string | null; email: string } | null;
};
export const WEEKLY_COLS = "id,week_ending,percent_complete,work_done,issues,next_week,photo_paths,submitted_at,status,review_comment,reviewed_at,edited_at,resubmitted_at,vendors(company),reviewer:profiles!weekly_reports_reviewed_by_fkey(full_name,email)";

const STATUS: Record<Weekly["status"], [string, string]> = {
  submitted: ["Waiting for review", "warn"], approved: ["Approved", "ok"], rejected: ["Rejected", "bad"],
};

export default function WeeklyReports({ weekly, canReview, onChanged }: { weekly: Weekly[]; canReview: boolean; onChanged: () => Promise<void> | void }) {
  const [open, setOpen] = useState<string | null>(null);
  const waiting = weekly.filter((w) => w.status === "submitted").length;
  return (
    <>
      <h2>Weekly progress reports {waiting > 0 && <span className="stamp warn">{waiting} waiting for review</span>}</h2>
      <div className="scroll"><table>
        <thead><tr><th>Vendor</th><th>Week ending</th><th>Complete</th><th>Work done</th><th>Status</th><th>Photos</th><th></th></tr></thead>
        <tbody>{weekly.map((w) => {
          const [label, tone] = STATUS[w.status];
          return (
            <Fragment key={w.id}>
              <tr>
                <td><b>{w.vendors.company}</b></td>
                <td className="nowrap">{fmtDate(w.week_ending)}</td>
                <td><b>{w.percent_complete}%</b></td>
                <td>{w.work_done.length > 140 ? w.work_done.slice(0, 140) + "…" : w.work_done}</td>
                <td><span className={`stamp ${tone}`}>{label}</span>
                  {w.resubmitted_at && w.status === "submitted" && <div className="small warn-t">Fixed and resent</div>}</td>
                <td>{w.photo_paths.length || "—"}</td>
                <td><button className="ghost small" onClick={() => setOpen(open === w.id ? null : w.id)}>{open === w.id ? "Close" : "Open"}</button></td>
              </tr>
              {open === w.id && <tr className="expand"><td colSpan={7}>
                <WeeklyDetail w={w} canReview={canReview} onChanged={onChanged} onDeleted={() => setOpen(null)} />
              </td></tr>}
            </Fragment>);
        })}
          {!weekly.length && <tr><td colSpan={7} className="mute">No weekly reports yet.</td></tr>}
        </tbody>
      </table></div>
    </>
  );
}

function WeeklyDetail({ w, canReview, onChanged, onDeleted }: { w: Weekly; canReview: boolean; onChanged: () => Promise<void> | void; onDeleted: () => void }) {
  const [mode, setMode] = useState<"view" | "edit" | "delete">("view");
  const [photos, setPhotos] = useState<string[]>(w.photo_paths);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);

  async function call(fn: () => PromiseLike<{ error: unknown }>, ok: string, after?: () => void) {
    setBusy(true); setMsg(null);
    const { error } = await fn();
    setBusy(false);
    if (error) return setMsg({ t: errText(error), err: true });
    setMsg({ t: ok }); after?.(); await onChanged();
  }

  function review(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const approve = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "approve";
    const comment = String(new FormData(form).get("comment") || "").trim();
    if (!comment) return setMsg({ t: `Write a comment on why you ${approve ? "approve" : "reject"} this report.`, err: true });
    call(() => supabase.rpc("review_weekly_report", { report: w.id, approve, p_comment: comment }),
      approve ? `Approved. ${w.vendors.company} has been notified.` : `Rejected. ${w.vendors.company} has been asked to fix and resend it.`,
      () => form.reset());
  }

  function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    call(() => supabase.rpc("admin_update_weekly_report", {
      report: w.id, p_percent: Number(f.get("pct")), p_work_done: String(f.get("done")),
      p_issues: String(f.get("issues") || ""), p_next_week: String(f.get("next") || ""), p_photos: photos,
    }), "Report updated.", () => setMode("view"));
  }

  function remove(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const reason = String(new FormData(e.currentTarget).get("reason") || "").trim();
    if (!window.confirm(`Delete ${w.vendors.company}'s report for the week ending ${fmtDate(w.week_ending)}? This cannot be undone.`)) return;
    call(() => supabase.rpc("delete_weekly_report", { report: w.id, p_reason: reason || null }),
      "Report deleted. The contractor has been told and can submit that week again.", onDeleted);
  }

  const who = w.reviewer ? (w.reviewer.full_name || w.reviewer.email) : "an Admin";
  return (
    <div className="cols">
      <div>
        {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
        {mode === "edit" ? (
          <form className="stack-form" onSubmit={save}>
            <label>Percent complete<input name="pct" type="number" min={0} max={100} required defaultValue={w.percent_complete} /></label>
            <label>Work done<textarea name="done" required defaultValue={w.work_done} /></label>
            <label>Issues or delays<input name="issues" defaultValue={w.issues ?? ""} /></label>
            <label>Plan for next week<input name="next" defaultValue={w.next_week ?? ""} /></label>
            {w.photo_paths.length > 0 && <div><span className="small"><b>Photos</b> (remove any that don't belong)</span>
              <PhotoGrid bucket="site-photos" photos={photos.map((path) => ({ path }))} empty="All photos removed."
                onRemove={(path) => setPhotos((ps) => ps.filter((p) => p !== path))} /></div>}
            <div className="row-btns"><button disabled={busy}>Save changes</button>
              <button type="button" className="ghost" onClick={() => { setMode("view"); setPhotos(w.photo_paths); }}>Cancel</button></div>
          </form>
        ) : (<>
          <p className="small mute">Submitted {fmtTime(w.submitted_at)}{w.resubmitted_at ? ` · resent ${fmtTime(w.resubmitted_at)}` : ""}{w.edited_at ? ` · edited by Admin ${fmtTime(w.edited_at)}` : ""}</p>
          <h3>Work done · {w.percent_complete}% complete</h3>
          <p className="pre">{w.work_done}</p>
          <p><b className="small">Issues or delays:</b> {w.issues ?? "—"}</p>
          <p><b className="small">Plan for next week:</b> {w.next_week ?? "—"}</p>
          <h3>Photos</h3>
          <PhotoGrid bucket="site-photos" photos={w.photo_paths.map((path, i) => ({ path, caption: `Photo ${i + 1}` }))} empty="No photos attached." />
        </>)}
      </div>
      <div>
        <h3>Review</h3>
        {w.review_comment && (
          <div className={`review-box ${w.status}`}>
            <p className="small"><b>{w.status === "approved" ? "Approved" : w.status === "rejected" ? "Rejected" : "Last decision"}</b> by {who}{w.reviewed_at ? ` on ${fmtTime(w.reviewed_at)}` : ""}</p>
            <p className="pre">{w.review_comment}</p>
            {w.status === "submitted" && <p className="small warn-t">The contractor has fixed and resent the report since this comment.</p>}
          </div>)}
        {canReview ? (<>
          <form className="stack-form" onSubmit={review}>
            <label>Comment for the contractor (required)
              <textarea name="comment" required placeholder={w.status === "submitted" ? "Why you approve, or what they must fix" : "Why you are changing the decision"} /></label>
            <div className="row-btns">
              <button name="decision" value="approve" disabled={busy}>Approve</button>
              <button name="decision" value="reject" className="danger" disabled={busy}>Reject</button>
            </div>
            <p className="small mute">The contractor is notified by email with your comment. A rejected report goes back to them to fix and resend.</p>
          </form>
          {mode !== "edit" && <div className="row-btns">
            <button className="ghost small" onClick={() => setMode("edit")}>Edit report</button>
            {mode === "view" && <button className="ghost small danger" onClick={() => setMode("delete")}>Delete report</button>}
          </div>}
          {mode === "delete" && (
            <form className="stack-form" onSubmit={remove} style={{ marginTop: 12 }}>
              <label>Reason (sent to the contractor)<input name="reason" placeholder="Optional" /></label>
              <div className="row-btns"><button className="danger" disabled={busy}>Delete permanently</button>
                <button type="button" className="ghost" onClick={() => setMode("view")}>Cancel</button></div>
            </form>)}
        </>) : <p className="small mute">Reviewing weekly reports needs report access.</p>}
      </div>
    </div>
  );
}

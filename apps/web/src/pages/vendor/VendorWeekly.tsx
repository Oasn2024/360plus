import { useEffect, useState } from "react";
import PhotoGrid from "../../components/PhotoGrid";
import { compressImage } from "../../lib/image";
import { errText, fmtDate, fmtTime, supabase } from "../../lib/supabase";

// Contractor's weekly progress reports for one project: send this week's report with site photos,
// see whether Gohit 360 approved or rejected each one and why, and fix and resend a rejected one.

type Mine = {
  id: string; week_ending: string; percent_complete: number; work_done: string; issues: string | null; next_week: string | null;
  photo_paths: string[]; submitted_at: string; status: "submitted" | "approved" | "rejected"; review_comment: string | null;
  reviewed_at: string | null; resubmitted_at: string | null;
};
const MAX_PHOTOS = 8;
const STATUS: Record<Mine["status"], [string, string]> = {
  submitted: ["Waiting for review", "warn"], approved: ["Approved", "ok"], rejected: ["Rejected: fix and resend", "bad"],
};

export default function VendorWeekly({ projectId, vendorId, timezone }: { projectId: string; vendorId: string; timezone: string }) {
  const [mine, setMine] = useState<Mine[]>([]);
  const [week, setWeek] = useState<string | null>(null);
  const [fixing, setFixing] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);

  async function load() {
    const [r, w] = await Promise.all([
      supabase.from("weekly_reports")
        .select("id,week_ending,percent_complete,work_done,issues,next_week,photo_paths,submitted_at,status,review_comment,reviewed_at,resubmitted_at")
        .eq("project_id", projectId).eq("vendor_id", vendorId).order("week_ending", { ascending: false }).limit(52),
      supabase.rpc("current_week_ending", { pid: projectId }),
    ]);
    setMine((r.data ?? []) as Mine[]);
    setWeek((w.data as string | null) ?? null);
  }
  useEffect(() => { load(); }, [projectId, vendorId]);

  const thisWeek = week ? mine.find((m) => m.week_ending === week) : undefined;
  const rejected = mine.filter((m) => m.status === "rejected");

  return (
    <>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`} role="status">{msg.t}</div>}
      {rejected.length > 0 && !fixing && (
        <div className="flash err">{rejected.length === 1 ? "A weekly report was" : `${rejected.length} weekly reports were`} rejected. Read the comment below, then fix and resend.</div>)}

      {!thisWeek && (
        <div className="panel">
          <h3>Weekly progress report</h3>
          <p className="small mute">Due Friday 7 pm ({timezone} time){week ? ` for the week ending ${fmtDate(week)}` : ""}.</p>
          <WeeklyForm projectId={projectId} vendorId={vendorId} submitLabel="Submit report"
            onSubmit={async (vals) => {
              const { data: wk, error: wErr } = await supabase.rpc("current_week_ending", { pid: projectId });
              if (wErr) throw wErr;
              const { error } = await supabase.from("weekly_reports").insert({
                project_id: projectId, vendor_id: vendorId, week_ending: wk, percent_complete: vals.pct,
                work_done: vals.done, issues: vals.issues || null, next_week: vals.next || null, photo_paths: vals.photos,
              });
              if (error) throw error.code === "23505" ? new Error("You already sent this week's report.") : error;
              setMsg({ t: "Weekly report submitted. Gohit 360 will review it." });
              await load();
            }} />
        </div>)}

      <div className="panel">
        <h3>Your weekly reports</h3>
        {!mine.length && <p className="small mute">None sent yet.</p>}
        {mine.map((m) => {
          const [label, tone] = STATUS[m.status];
          return (
            <div key={m.id} className="approval">
              <div className="titlebar" style={{ marginBottom: 4 }}>
                <b>Week ending {fmtDate(m.week_ending)} · {m.percent_complete}%</b>
                <span className={`stamp ${tone}`}>{label}</span>
              </div>
              {m.review_comment && m.status !== "submitted" && (
                <div className={`review-box ${m.status}`}>
                  <p className="small"><b>Comment from Gohit 360</b>{m.reviewed_at ? ` · ${fmtTime(m.reviewed_at)}` : ""}</p>
                  <p className="pre">{m.review_comment}</p>
                </div>)}
              {fixing === m.id ? (
                <WeeklyForm projectId={projectId} vendorId={vendorId} initial={m} submitLabel="Resend report"
                  onCancel={() => setFixing(null)}
                  onSubmit={async (vals) => {
                    const { error } = await supabase.rpc("resubmit_weekly_report", {
                      report: m.id, p_percent: vals.pct, p_work_done: vals.done, p_issues: vals.issues, p_next_week: vals.next, p_photos: vals.photos,
                    });
                    if (error) throw error;
                    setFixing(null);
                    setMsg({ t: "Report resent. Gohit 360 will review it again." });
                    await load();
                  }} />
              ) : (<>
                <p className="pre small">{m.work_done}</p>
                <PhotoGrid compact bucket="site-photos" photos={m.photo_paths.map((path) => ({ path }))} />
                {m.status === "rejected" && <div className="row-btns"><button className="small" onClick={() => { setMsg(null); setFixing(m.id); }}>Fix and resend</button></div>}
              </>)}
            </div>);
        })}
      </div>
    </>
  );
}

type Vals = { pct: number; done: string; issues: string; next: string; photos: string[] };

function WeeklyForm({ projectId, vendorId, initial, submitLabel, onSubmit, onCancel }: {
  projectId: string; vendorId: string; initial?: Mine; submitLabel: string;
  onSubmit: (v: Vals) => Promise<void>; onCancel?: () => void;
}) {
  const [kept, setKept] = useState<string[]>(initial?.photo_paths ?? []);
  const [added, setAdded] = useState<{ blob: Blob; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const room = MAX_PHOTOS - kept.length - added.length;

  useEffect(() => () => added.forEach((a) => URL.revokeObjectURL(a.url)), []);

  async function addPhotos(files: FileList | null) {
    if (!files) return;
    const small = await Promise.all([...files].slice(0, Math.max(0, room)).map(compressImage));
    setAdded((a) => [...a, ...small.map((blob) => ({ blob, url: URL.createObjectURL(blob) }))]);
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    setBusy(true); setErr(null);
    try {
      const paths = [...kept];
      for (const [i, a] of added.entries()) {
        const path = `${projectId}/${vendorId}/weekly-${Date.now()}-${i}.jpg`;
        const up = await supabase.storage.from("site-photos").upload(path, a.blob, { contentType: "image/jpeg" });
        if (up.error) throw up.error;
        paths.push(path);
      }
      await onSubmit({
        pct: Math.min(100, Math.max(0, Number(f.get("pct")))), done: String(f.get("done")).trim(),
        issues: String(f.get("issues") || "").trim(), next: String(f.get("next") || "").trim(), photos: paths,
      });
      if (!initial) { form.reset(); setAdded([]); }
    } catch (e) { setErr(errText(e)); }
    setBusy(false);
  }

  return (
    <form className="stack-form" onSubmit={submit}>
      <label>Percent complete (0-100)<input name="pct" type="number" min={0} max={100} required defaultValue={initial?.percent_complete} /></label>
      <label>Work done this week<textarea name="done" required rows={3} defaultValue={initial?.work_done} /></label>
      <label>Issues or delays<input name="issues" defaultValue={initial?.issues ?? ""} /></label>
      <label>Plan for next week<input name="next" defaultValue={initial?.next_week ?? ""} /></label>
      {kept.length > 0 && <div><span className="small"><b>Photos already sent</b></span>
        <PhotoGrid bucket="site-photos" photos={kept.map((path) => ({ path }))} onRemove={(path) => setKept((k) => k.filter((x) => x !== path))} /></div>}
      {added.length > 0 && <ul className="photo-grid">{added.map((a, i) => (
        <li key={a.url}><span className="thumb"><img src={a.url} alt={`New photo ${i + 1}`} /></span>
          <button type="button" className="link small" onClick={() => { URL.revokeObjectURL(a.url); setAdded((x) => x.filter((y) => y !== a)); }}>Remove</button></li>))}
      </ul>}
      <label>Site photos ({kept.length + added.length} of {MAX_PHOTOS})
        <input type="file" accept="image/*" multiple disabled={room <= 0} onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} /></label>
      {err && <p className="error">{err}</p>}
      <div className="row-btns">
        <button disabled={busy}>{busy ? "Sending…" : submitLabel}</button>
        {onCancel && <button type="button" className="ghost" onClick={onCancel} disabled={busy}>Cancel</button>}
      </div>
    </form>
  );
}

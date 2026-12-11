import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ACTIVITY_COLS, ActivityTable, changeText, type Activity } from "../../components/ActivityLog";
import { useAuth } from "../../lib/auth";
import { downloadCsv, PERIOD_LABEL, periodBounds, periodRange, ymd, type Period } from "../../lib/period";
import { errText, fmtDate, fmtTime, personName, supabase } from "../../lib/supabase";

type Admin = { id: string; full_name: string | null; email: string | null };
type ProjectOpt = { id: string; name: string; client_name: string; status: string };

// Super Admin: every change each Admin made to every project (active, closed or archived),
// filtered by week, month or year, Admin and project, with print and CSV.
export default function ActivityPage() {
  const { profile } = useAuth();
  const [params] = useSearchParams();
  const [rows, setRows] = useState<Activity[]>([]);
  const [admins, setAdmins] = useState<Admin[]>([]);
  const [projects, setProjects] = useState<ProjectOpt[]>([]);
  const [period, setPeriod] = useState<Period>("month");
  const [day, setDay] = useState(ymd(new Date()));
  const [actor, setActor] = useState("");
  const [pid, setPid] = useState(params.get("project") ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [from, to] = periodRange(period, day);

  useEffect(() => {
    supabase.from("profiles").select("id,full_name,email").eq("role", "admin").order("email")
      .then(({ data }) => setAdmins((data ?? []) as Admin[]));
    supabase.from("projects").select("id,name,client_name,status").order("name")
      .then(({ data }) => setProjects((data ?? []) as ProjectOpt[]));
  }, []);

  useEffect(() => {
    const [start, end] = periodBounds(from, to);
    let q = supabase.from("admin_activity").select(ACTIVITY_COLS).gte("at", start).lt("at", end).order("at", { ascending: false }).limit(5000);
    if (actor) q = q.eq("actor_id", actor);
    if (pid) q = q.eq("project_id", pid);
    q.then(({ data, error }) => { if (error) setErr(errText(error)); else { setErr(null); setRows((data ?? []) as Activity[]); } });
  }, [from, to, actor, pid]);

  if (!profile?.is_super_admin) return <p className="mute">The activity log is for the Super Admin.</p>;

  // Per-Admin counts for the period.
  const counts = new Map<string, number>();
  for (const a of rows) counts.set(a.actor_name ?? "Removed account", (counts.get(a.actor_name ?? "Removed account") ?? 0) + 1);
  const projectLabel = pid ? projects.find((p) => p.id === pid)?.name : "All projects";
  const actorLabel = actor ? personName(admins.find((a) => a.id === actor) ?? null) : "All Admins";

  return (
    <div>
      <div className="titlebar no-print"><h1>Admin activity log</h1></div>
      <div className="panel no-print ledger-filters">
        <label>Period<select value={period} onChange={(e) => setPeriod(e.target.value as Period)}>
          <option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Annual</option>
        </select></label>
        <label>Any day in the {period}<input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>
        <label>Admin<select value={actor} onChange={(e) => setActor(e.target.value)}>
          <option value="">All Admins</option>
          {admins.map((a) => <option key={a.id} value={a.id}>{personName(a)}</option>)}
        </select></label>
        <label>Project<select value={pid} onChange={(e) => setPid(e.target.value)}>
          <option value="">All projects</option>
          {projects.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.client_name} ({p.status})</option>)}
        </select></label>
        <button onClick={() => window.print()}>Print or save as PDF</button>
        <button className="ghost" onClick={() => downloadCsv(`360-admin-activity-${from}-to-${to}.csv`, [
          ["When", "Admin", "Project", "What they did", "Details"],
          ...rows.map((a) => [a.at, a.actor_name ?? "", a.project_name ?? "", a.summary, changeText(a)]),
        ])}>Download CSV</button>
      </div>

      <h1 className="print-only">{PERIOD_LABEL[period]} Admin activity report</h1>
      <p className="mute">{fmtDate(from)} to {fmtDate(to)} · {projectLabel} · {actorLabel}
        <span className="print-only">Printed {fmtTime(new Date().toISOString())} by {personName(profile)}</span></p>
      {err && <p className="error">{err}</p>}
      {counts.size > 0 && <p className="small">{rows.length} change{rows.length === 1 ? "" : "s"}: {[...counts.entries()].map(([n, c]) => `${n} ${c}`).join(" · ")}</p>}
      <ActivityTable rows={rows} showProject={!pid} />
      <p className="small mute">Changes made by contractors, clients and scheduled reminders are not Admin activity and are not listed. Logging started on 11 Dec 2026.</p>
    </div>
  );
}

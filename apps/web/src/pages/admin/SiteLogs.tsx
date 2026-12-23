import { useEffect, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import PhotoGrid from "../../components/PhotoGrid";
import { useAuth } from "../../lib/auth";
import { downloadCsv, periodBounds, periodRange, ymd, type Period } from "../../lib/period";
import { byPerson, KIND_LABEL, loadSiteLogs, visitHours, type SiteLog } from "../../lib/siteLogs";
import { errText, fmtDate, fmtTime, personName, safeName, supabase } from "../../lib/supabase";

const clock = (s: string) => new Date(s).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const sameDay = (a: string, b: string) => ymd(new Date(a)) === ymd(new Date(b));
const outText = (l: SiteLog) => !l.outAt ? "On site" : sameDay(l.inAt, l.outAt) ? clock(l.outAt) : fmtTime(l.outAt);

// Admin: the site log of every staff member and vendor on one project, by period and person,
// to read, print or download. "who" is empty, "staff", "vendor", c:<vendor id> (company and team) or one person.
export default function SiteLogs() {
  const { id } = useParams();
  const { profile } = useAuth();
  const [params, setParams] = useSearchParams();
  const who = params.get("who") ?? "";
  const [project, setProject] = useState<{ name: string; address: string } | null>(null);
  const [logs, setLogs] = useState<SiteLog[] | null>(null);
  const [period, setPeriod] = useState<Period | "all">("all");
  const [day, setDay] = useState(ymd(new Date()));
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setProject(null); setLogs(null);
    supabase.from("projects").select("name,address").eq("id", id!).single()
      .then(({ data, error }) => { if (!live) return; if (error) setErr(errText(error)); else setProject(data); });
    loadSiteLogs(id!).then((l) => { if (live) { setErr(null); setLogs(l); } }, (e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [id]);

  // Everyone who has ever checked in, so the person list does not change with the period.
  const everyone = useMemo(() => byPerson(logs ?? []), [logs]);
  const companies = [...new Map(everyone.filter((p) => p.vendorId).map((p) => [p.vendorId!, p.company!])).entries()];
  const [from, to] = period === "all" ? ["", ""] : periodRange(period, day);
  const people = useMemo(() => {
    const b = from ? periodBounds(from, to).map((s) => new Date(s).getTime()) : null;
    return byPerson((logs ?? []).filter((l) => {
      const t = new Date(l.inAt).getTime();
      return (!b || (t >= b[0] && t < b[1]))
        && (!who || who === l.kind || who === l.person || who === `c:${l.vendorId}`);
    }));
  }, [logs, from, to, who]);

  const visits = people.reduce((s, p) => s + p.logs.length, 0), hours = people.reduce((s, p) => s + p.hours, 0);
  const periodText = from ? `${fmtDate(from)} to ${fmtDate(to)}` : "All dates";
  const one = everyone.find((p) => p.person === who);
  const whoText = who === "staff" ? "All Gohit staff" : who === "vendor" ? "All vendors"
    : one ? one.name : companies.find(([c]) => `c:${c}` === who)?.[1] ?? "All staff and vendors";
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  function csv() {
    downloadCsv(`site-logs-${safeName(project?.name ?? "project")}${from ? `-${from}-to-${to}` : ""}.csv`, [
      ["Project", "Type", "Company", "Person", "Role", "Date", "Check-in", "Check-out", "Hours", "Closed automatically", "Log", "Photos", "Time zone"],
      ...people.flatMap((p) => p.logs.map((l) => [project?.name, KIND_LABEL[l.kind], l.company, l.name, l.role, ymd(new Date(l.inAt)), clock(l.inAt),
        l.outAt ? outText(l) : "On site", visitHours(l)?.toFixed(2), l.autoClosed ? "Yes" : "No", l.note, l.photos.length, zone])),
    ]);
  }

  return (
    <div>
      <p className="no-print small"><Link to={`/admin/projects/${id}`}>← Back to project</Link></p>
      <h1>Site logs{project ? ` · ${project.name}` : ""}</h1>
      <p className="mute">{project?.address && `${project.address} · `}{periodText} · {whoText}</p>
      <div className="panel no-print ledger-filters">
        <label>Staff or vendor<select value={who} onChange={(e) => setParams(e.target.value ? { who: e.target.value } : {}, { replace: true })}>
          <option value="">All staff and vendors</option>
          <option value="staff">All Gohit staff</option>
          <option value="vendor">All vendors</option>
          <optgroup label="Gohit staff">{everyone.filter((p) => p.kind === "staff").map((p) => <option key={p.person} value={p.person}>{p.name}</option>)}</optgroup>
          {companies.map(([cid, company]) => (
            <optgroup key={cid} label={company}>
              <option value={`c:${cid}`}>{company}: everyone</option>
              {everyone.filter((p) => p.vendorId === cid).map((p) => <option key={p.person} value={p.person}>{p.name}{p.person.startsWith("v:") ? " (company account)" : ""}</option>)}
            </optgroup>))}
        </select></label>
        <label>Period<select value={period} onChange={(e) => setPeriod(e.target.value as Period | "all")}>
          <option value="all">All dates</option><option value="week">Weekly</option><option value="month">Monthly</option><option value="year">Annual</option>
        </select></label>
        {period !== "all" && <label>Any day in the {period}<input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>}
        <button disabled={!visits} onClick={() => window.print()}>Print or save as PDF</button>
        <button className="ghost" disabled={!visits} onClick={csv}>Download CSV</button>
      </div>
      {err && <p className="error">{err}</p>}
      {!logs && !err && <p className="mute">Loading…</p>}
      {logs && <p className="small">{people.length} {people.length === 1 ? "person" : "people"} · {visits} visit{visits === 1 ? "" : "s"} · {hours.toFixed(1)} hours on site</p>}
      {logs && !visits && <p className="mute">No check-ins {from ? "in this period" : "yet"}.</p>}

      {people.map((p) => (
        <section key={p.person}>
          <h2>{p.name} <span className="small mute">· {[KIND_LABEL[p.kind], p.company !== p.name ? p.company : null, p.role].filter(Boolean).join(" · ")}</span></h2>
          <p className="small mute">{p.logs.length} visit{p.logs.length === 1 ? "" : "s"} · {p.hours.toFixed(1)} hours{p.unclosed > 0 && ` · ${p.unclosed} not checked out, hours not counted`}</p>
          <div className="scroll"><table>
            <thead><tr><th>Date</th><th>In</th><th>Out</th><th className="num">Hours</th><th>{p.kind === "staff" ? "Site log" : "Delivery log"}</th></tr></thead>
            <tbody>{p.logs.map((l) => (
              <tr key={l.id}>
                <td className="nowrap">{fmtDate(l.inAt)}</td>
                <td className="nowrap">{clock(l.inAt)}</td>
                <td className="nowrap">{l.outAt ? outText(l) : <span className="stamp ok">On site</span>}{l.autoClosed && <div className="small warn-t">Closed automatically</div>}</td>
                <td className="num">{visitHours(l)?.toFixed(1) ?? "—"}</td>
                <td><span className="pre">{l.note ?? "—"}</span>
                  {l.photos.length > 0 && <>
                    <div className="no-print"><PhotoGrid compact bucket={p.kind === "staff" ? "staff-uploads" : "site-photos"} photos={l.photos.map((path) => ({ path }))} /></div>
                    <span className="print-only small">{l.photos.length} photo{l.photos.length === 1 ? "" : "s"} on file</span></>}</td>
              </tr>))}</tbody>
          </table></div>
        </section>))}
      <p className="small mute">Times are in {zone}. A visit closed automatically has no real check-out time, so its hours are not counted.
        <span className="print-only">Printed {fmtTime(new Date().toISOString())} by {personName(profile)}</span></p>
    </div>
  );
}

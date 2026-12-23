import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { byPerson, KIND_LABEL, loadSiteLogs, type PersonLogs } from "../lib/siteLogs";
import { errText, fmtTime } from "../lib/supabase";

// Who has been on this site: one line per staff member and vendor, each opening their full log.
export default function SiteLogSummary({ projectId, vendors }: { projectId: string; vendors: { id: string; company: string }[] }) {
  const [people, setPeople] = useState<PersonLogs[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    loadSiteLogs(projectId).then((l) => { if (live) { setErr(null); setPeople(byPerson(l)); } }, (e) => { if (live) setErr(errText(e)); });
    return () => { live = false; };
  }, [projectId]);

  const page = `/admin/projects/${projectId}/site-logs`;
  const absent = people ? vendors.filter((v) => !people.some((p) => p.vendorId === v.id)) : [];
  return (
    <section>
      <h2>Site logs <span className="small mute">· each staff member and vendor · Admin only</span></h2>
      {err && <p className="error">{err}</p>}
      {!people && !err && <p className="mute small">Loading…</p>}
      {people && people.length === 0 && <p className="mute small">Nobody has checked in on this site yet.</p>}
      {people && people.length > 0 && <>
        <div className="scroll"><table>
          <thead><tr><th>Person</th><th>Type</th><th className="num">Visits</th><th className="num">Hours</th><th>Last check-in</th><th></th></tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.person}>
              <td><b>{p.name}</b><div className="small mute">{[p.role, p.company !== p.name ? p.company : null].filter(Boolean).join(" · ")}</div></td>
              <td>{KIND_LABEL[p.kind]}</td>
              <td className="num">{p.logs.length}</td>
              <td className="num">{p.hours.toFixed(1)}{p.unclosed > 0 && <div className="small warn-t">{p.unclosed} not checked out</div>}</td>
              <td className="nowrap">{fmtTime(p.last)}{p.onSite && <div><span className="stamp ok">On site</span></div>}</td>
              <td><Link className="small" to={`${page}?who=${p.person}`}>View log</Link></td>
            </tr>))}</tbody>
        </table></div>
        <p className="row-btns"><Link to={page} className="small">Open all site logs to filter, print or download</Link></p>
      </>}
      {absent.length > 0 && <p className="small mute">No check-ins yet: {absent.map((v) => v.company).join(", ")}.</p>}
    </section>);
}

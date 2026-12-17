import { useEffect, useState } from "react";
import { MOVEMENTS, STAFF_REPORT_KIND } from "../pages/staff/Staff";
import { errText, fmtDate, fmtTime, money, receiptMatches, supabase } from "../lib/supabase";

type Who = { staff_members: { full_name: string } | null };
type Visit = Who & { id: string; check_in_at: string; check_out_at: string | null; site_log: string | null; photo_paths: string[]; auto_closed: boolean };
type Report = Who & { id: string; kind: string; summary: string; findings: string | null; recommendations: string | null; photo_paths: string[]; submitted_at: string };
type Inv = Who & { id: string; movement: string; item: string; quantity: number; unit: string; note: string | null; photo_paths: string[]; recorded_at: string };
type Receipt = Who & { id: string; payee: string; amount: number; spent_on: string; description: string; receipt_path: string; receipt_amount: number | null; submitted_at: string };

const name = (x: Who) => x.staff_members?.full_name ?? "Staff";

// All photos of one entry in a grid; each opens full size.
function PhotoGrid({ paths }: { paths: string[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!paths.length) return;
    supabase.storage.from("staff-uploads").createSignedUrls(paths, 600).then(({ data }) => {
      const m: Record<string, string> = {};
      for (const d of data ?? []) if (d.path && d.signedUrl) m[d.path] = d.signedUrl;
      setUrls(m);
    });
  }, [paths]);
  if (!paths.length) return null;
  return (
    <div className="photo-grid">
      {paths.map((p, i) => urls[p]
        ? <a key={p} href={urls[p]} target="_blank" rel="noopener"><img src={urls[p]} alt={`Photo ${i + 1}`} loading="lazy" /></a>
        : <span key={p} className="ph" />)}
    </div>);
}

// Admin view of what Gohit staff submitted on a project.
export default function StaffActivity({ projectId, currency }: { projectId: string; currency: string }) {
  const [visits, setVisits] = useState<Visit[]>([]);
  const [reports, setReports] = useState<Report[]>([]);
  const [inv, setInv] = useState<Inv[]>([]);
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const who = "staff_members(full_name)";
    Promise.all([
      supabase.from("staff_visits").select(`id,check_in_at,check_out_at,site_log,photo_paths,auto_closed,${who}`).eq("project_id", projectId).order("check_in_at", { ascending: false }).limit(100),
      supabase.from("staff_reports").select(`id,kind,summary,findings,recommendations,photo_paths,submitted_at,${who}`).eq("project_id", projectId).order("submitted_at", { ascending: false }),
      supabase.from("staff_inventory").select(`id,movement,item,quantity,unit,note,photo_paths,recorded_at,${who}`).eq("project_id", projectId).order("recorded_at", { ascending: false }),
      supabase.from("staff_receipts").select(`id,payee,amount,spent_on,description,receipt_path,receipt_amount,submitted_at,${who}`).eq("project_id", projectId).order("submitted_at", { ascending: false }),
    ]).then(([v, r, i, c]) => {
      const e = v.error ?? r.error ?? i.error ?? c.error;
      if (e) { setErr(errText(e)); return; }
      setVisits((v.data ?? []) as unknown as Visit[]); setReports((r.data ?? []) as unknown as Report[]);
      setInv((i.data ?? []) as unknown as Inv[]); setReceipts((c.data ?? []) as unknown as Receipt[]);
    });
  }, [projectId]);

  async function openReceipt(path: string) {
    const { data } = await supabase.storage.from("staff-uploads").createSignedUrl(path, 600);
    if (data?.signedUrl) window.open(data.signedUrl, "_blank", "noopener");
  }

  const empty = !visits.length && !reports.length && !inv.length && !receipts.length;
  return (
    <section>
      <h2>Gohit staff on site</h2>
      {err && <p className="error">{err}</p>}
      {empty && !err && <p className="mute small">No staff check-ins, reports, inventory or receipts yet. Staff sign in with codes from the Staff codes page.</p>}

      {reports.length > 0 && <><h3>Inspection and site reports</h3>
        {reports.map((r) => (
          <div key={r.id} className="panel">
            <div className="titlebar"><b>{STAFF_REPORT_KIND[r.kind] ?? r.kind}</b><span className="small mute">{name(r)} · {fmtTime(r.submitted_at)}</span></div>
            <p className="pre">{r.summary}</p>
            {r.findings && <p className="pre small"><b>Findings:</b> {r.findings}</p>}
            {r.recommendations && <p className="pre small"><b>Recommendations:</b> {r.recommendations}</p>}
            <PhotoGrid paths={r.photo_paths} />
          </div>))}</>}

      {visits.length > 0 && <><h3>Check-ins</h3><div className="scroll"><table>
        <thead><tr><th>Staff</th><th>In</th><th>Out</th><th>Site log</th></tr></thead>
        <tbody>{visits.map((v) => (
          <tr key={v.id}><td>{name(v)}</td><td className="nowrap">{fmtTime(v.check_in_at)}</td>
            <td className="nowrap">{v.check_out_at ? fmtTime(v.check_out_at) : <span className="stamp ok">On site</span>}{v.auto_closed && <div className="small mute">closed automatically</div>}</td>
            <td><span className="pre">{v.site_log ?? "—"}</span><PhotoGrid paths={v.photo_paths} /></td></tr>))}</tbody>
      </table></div></>}

      {inv.length > 0 && <><h3>Inventory</h3><div className="scroll"><table>
        <thead><tr><th>When</th><th>Entry</th><th>Item</th><th className="num">Qty</th><th>Note</th><th>By</th></tr></thead>
        <tbody>{inv.map((x) => (
          <tr key={x.id}><td className="nowrap">{fmtTime(x.recorded_at)}</td><td>{MOVEMENTS[x.movement] ?? x.movement}</td><td>{x.item}</td>
            <td className="num nowrap">{Number(x.quantity)} {x.unit}</td><td>{x.note ?? ""}<PhotoGrid paths={x.photo_paths} /></td><td>{name(x)}</td></tr>))}</tbody>
      </table></div></>}

      {receipts.length > 0 && <><h3>Receipts</h3><div className="scroll"><table>
        <thead><tr><th>Date</th><th>Paid to</th><th>For</th><th className="num">Amount</th><th>By</th><th></th></tr></thead>
        <tbody>{receipts.map((x) => (
          <tr key={x.id}><td className="nowrap">{fmtDate(x.spent_on)}</td><td>{x.payee}</td><td>{x.description}</td>
            <td className="num nowrap">{money(x.amount, currency)}{receiptMatches(x) ? null
              : <div className="small bad-t">Receipt total not confirmed</div>}</td><td>{name(x)}</td>
            <td><button className="link small" onClick={() => openReceipt(x.receipt_path)}>Open receipt</button></td></tr>))}</tbody>
      </table></div>
        <p className="small mute">Total {money(receipts.reduce((s, x) => s + Number(x.amount), 0), currency)}. Receipts are not added to the payments ledger automatically.</p></>}
    </section>);
}

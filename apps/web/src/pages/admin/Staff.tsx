import { useEffect, useState } from "react";
import { errText, fmtDate, fmtTime, supabase } from "../../lib/supabase";

type StaffMember = {
  id: string; full_name: string; job_title: string | null; phone: string | null; code_last4: string;
  status: "active" | "revoked"; created_at: string; code_issued_at: string; revoked_at: string | null; last_sign_in_at: string | null;
};

// Admins give each Gohit staff member a personal access code. Staff sign in with it (no email needed)
// to submit site inspections and reports, scan site QR signs, record inventory and upload receipts.
export default function Staff() {
  const [list, setList] = useState<StaffMember[]>([]);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [fresh, setFresh] = useState<{ name: string; code: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  async function load() {
    const { data, error } = await supabase.from("staff_members")
      .select("id,full_name,job_title,phone,code_last4,status,created_at,code_issued_at,revoked_at,last_sign_in_at")
      .order("status").order("full_name");
    if (error) setMsg({ t: errText(error), err: true }); else setList((data ?? []) as StaffMember[]);
  }
  useEffect(() => { load(); }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true); setMsg(null);
    try { await fn(); await load(); } catch (e) { setMsg({ t: errText(e), err: true }); }
    setBusy(false);
  }
  const showCode = (name: string, code: string) => { setFresh({ name, code }); setCopied(false); window.scrollTo(0, 0); };

  const add = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    const name = String(f.get("name")).trim();
    run(async () => {
      const { data, error } = await supabase.rpc("create_staff_member", { p_name: name, p_title: String(f.get("title")), p_phone: String(f.get("phone")) });
      if (error) throw error;
      form.reset();
      showCode(name, (data as { code: string }).code);
    });
  };
  const newCode = (s: StaffMember) => {
    if (!confirmText(s.status === "active"
      ? `Give ${s.full_name} a new code? Their current code stops working and they are signed out.`
      : `Turn ${s.full_name}'s access back on with a new code?`)) return;
    run(async () => {
      const { data, error } = await supabase.rpc("reset_staff_code", { p_staff: s.id });
      if (error) throw error;
      showCode(s.full_name, data as string);
    });
  };
  const revoke = (s: StaffMember) => {
    if (!confirmText(`Revoke ${s.full_name}'s code? They are signed out at once and can no longer submit anything. Their past entries are kept.`)) return;
    run(async () => {
      const { error } = await supabase.rpc("revoke_staff_code", { p_staff: s.id });
      if (error) throw error;
      setMsg({ t: `${s.full_name}'s code is revoked.` });
    });
  };
  const save = (s: StaffMember) => (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    run(async () => {
      const { error } = await supabase.rpc("update_staff_member", {
        p_staff: s.id, p_name: String(f.get("name")), p_title: String(f.get("title")), p_phone: String(f.get("phone")) });
      if (error) throw error;
      setEditing(null); setMsg({ t: "Saved." });
    });
  };
  async function copy() {
    if (!fresh) return;
    try { await navigator.clipboard.writeText(fresh.code); setCopied(true); } catch { setCopied(false); }
  }

  const active = list.filter((s) => s.status === "active").length;
  return (
    <div>
      <h1>Staff access codes</h1>
      <p className="mute">Each Gohit staff member gets a personal code. With it they sign in at {window.location.origin} (no email needed)
        to submit initial site inspections and site reports, scan site QR signs to check in and out, record inventory and upload receipts on any active project.</p>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`}>{msg.t}</div>}

      {fresh && (
        <div className="panel code-reveal">
          <p><b>Code for {fresh.name}</b>. Copy it now and give it to them privately: it is shown only once.</p>
          <p className="staff-code">{fresh.code}</p>
          <div className="row-btns">
            <button type="button" onClick={copy}>{copied ? "Copied" : "Copy code"}</button>
            <button type="button" className="ghost" onClick={() => setFresh(null)}>Done</button>
          </div>
          <p className="small mute">They choose "Gohit staff? Sign in with your staff code" on the sign-in page. If it is lost or shared, issue a new code here.</p>
        </div>)}

      <form onSubmit={add} className="panel grid-form">
        <h3 className="span">Add a staff member</h3>
        <label>Full name<input name="name" required /></label>
        <label>Job title<input name="title" placeholder="Site engineer" /></label>
        <label>Phone (optional)<input name="phone" type="tel" placeholder="+234 803 555 0142" /></label>
        <div className="row-btns span"><button disabled={busy}>Create code</button></div>
      </form>

      <h2>Staff ({active} active)</h2>
      <div className="scroll"><table>
        <thead><tr><th>Name</th><th>Code</th><th>Status</th><th>Last sign-in</th><th></th></tr></thead>
        <tbody>{list.map((s) => editing === s.id ? (
          <tr key={s.id}><td colSpan={5}>
            <form className="inline-form" onSubmit={save(s)}>
              <label>Full name<input name="name" required defaultValue={s.full_name} /></label>
              <label>Job title<input name="title" defaultValue={s.job_title ?? ""} /></label>
              <label>Phone<input name="phone" defaultValue={s.phone ?? ""} /></label>
              <button disabled={busy}>Save</button><button type="button" className="ghost" onClick={() => setEditing(null)}>Cancel</button>
            </form></td></tr>
        ) : (
          <tr key={s.id}>
            <td><b>{s.full_name}</b><div className="small mute">{[s.job_title, s.phone].filter(Boolean).join(" · ") || "—"}</div></td>
            <td className="nowrap">GH-····-····-{s.code_last4}<div className="small mute">issued {fmtDate(s.code_issued_at)}</div></td>
            <td>{s.status === "active" ? <span className="stamp ok">Active</span>
              : <><span className="stamp bad">Revoked</span><div className="small mute">{fmtDate(s.revoked_at)}</div></>}</td>
            <td className="small">{s.last_sign_in_at ? fmtTime(s.last_sign_in_at) : "Never"}</td>
            <td><div className="row-btns tight">
              <button className="ghost small" disabled={busy} onClick={() => setEditing(s.id)}>Edit</button>
              <button className="ghost small" disabled={busy} onClick={() => newCode(s)}>{s.status === "active" ? "New code" : "Turn back on"}</button>
              {s.status === "active" && <button className="danger small" disabled={busy} onClick={() => revoke(s)}>Revoke</button>}
            </div></td>
          </tr>))}</tbody>
      </table></div>
      {!list.length && <p className="mute">No staff codes yet.</p>}
    </div>
  );
}

const confirmText = (t: string) => window.confirm(t);

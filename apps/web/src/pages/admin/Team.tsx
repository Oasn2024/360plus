import { useEffect, useState } from "react";
import { errText, supabase, type Perms, type Profile } from "../../lib/supabase";

const LABELS: [keyof Perms, string][] = [
  ["projects", "Create and edit projects"], ["vendors", "Invite and approve vendors"],
  ["reports", "Compile client reports"], ["payments", "Approve payments"],
];

// Super Admin only: add Admins and choose which panels each one can use.
export default function Team() {
  const [admins, setAdmins] = useState<Profile[]>([]);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);

  async function load() {
    const { data, error } = await supabase.from("profiles").select("id,role,full_name,email,is_super_admin,perms").eq("role", "admin").order("email");
    if (error) setMsg({ t: errText(error), err: true }); else setAdmins((data ?? []) as Profile[]);
  }
  useEffect(() => { load(); }, []);

  async function toggle(a: Profile, k: keyof Perms, on: boolean) {
    const { error } = await supabase.rpc("set_admin_perms", { p_user: a.id, p_perms: { ...a.perms, [k]: on } });
    if (error) setMsg({ t: errText(error), err: true }); else { setMsg({ t: `${a.email} updated.` }); load(); }
  }
  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, email = String(new FormData(form).get("email"));
    const { error } = await supabase.rpc("promote_to_admin", { p_email: email });
    if (error) setMsg({ t: errText(error), err: true }); else { setMsg({ t: `${email} is now an Admin. Choose their access below.` }); form.reset(); load(); }
  }

  return (
    <div>
      <h1>Team access</h1>
      <p className="mute">The Super Admin controls every panel and decides what each Admin can do.</p>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`}>{msg.t}</div>}
      <div className="scroll"><table>
        <thead><tr><th>Admin</th>{LABELS.map(([, l]) => <th key={l}>{l}</th>)}</tr></thead>
        <tbody>{admins.map((a) => (
          <tr key={a.id}>
            <td><b>{a.full_name || a.email}</b><div className="small mute">{a.is_super_admin ? "Super Admin" : "Admin"}</div></td>
            {LABELS.map(([k, l]) => (
              <td key={k}><input type="checkbox" aria-label={`${a.email}: ${l}`} checked={a.is_super_admin || !!a.perms?.[k]}
                disabled={a.is_super_admin} onChange={(e) => toggle(a, k, e.target.checked)} /></td>))}
          </tr>))}</tbody>
      </table></div>
      <form onSubmit={add} className="inline-form">
        <label>Add an Admin by email<input name="email" type="email" required placeholder="They must sign in once first" /></label>
        <button>Make Admin</button>
      </form>
    </div>
  );
}

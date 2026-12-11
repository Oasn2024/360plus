import { useEffect, useState } from "react";
import { errText, supabase, type Perms, type Profile } from "../../lib/supabase";

const LABELS: [keyof Perms, string][] = [
  ["projects", "Create and edit projects"], ["vendors", "Invite and approve vendors"],
  ["reports", "Compile client reports"], ["payments", "Approve payments"],
];

// Super Admin only: add Admins and choose which panels each one can use.
export default function Team() {
  const [admins, setAdmins] = useState<Profile[]>([]);
  const [invites, setInvites] = useState<{ email: string; created_at: string }[]>([]);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);

  async function load() {
    const { data, error } = await supabase.from("profiles").select("id,role,full_name,email,is_super_admin,perms").eq("role", "admin").order("email");
    if (error) { setMsg({ t: errText(error), err: true }); return; }
    const list = (data ?? []) as Profile[];
    setAdmins(list);
    const joined = new Set(list.map((a) => (a.email ?? "").toLowerCase()));
    const inv = await supabase.from("admin_invites").select("email,created_at").order("created_at");
    setInvites((inv.data ?? []).filter((i) => !joined.has(i.email)));
  }
  useEffect(() => { load(); }, []);

  async function toggle(a: Profile, k: keyof Perms, on: boolean) {
    const { error } = await supabase.rpc("set_admin_perms", { p_user: a.id, p_perms: { ...a.perms, [k]: on } });
    if (error) setMsg({ t: errText(error), err: true }); else { setMsg({ t: `${a.email} updated.` }); load(); }
  }
  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget, email = String(new FormData(form).get("email")).trim().toLowerCase();
    const { error } = await supabase.rpc("promote_to_admin", { p_email: email });
    if (!error) { setMsg({ t: `${email} is now an Admin. Choose their access below.` }); form.reset(); load(); return; }
    if (!/No non-vendor account/.test(error.message)) { setMsg({ t: errText(error), err: true }); return; }
    // They haven't signed in yet: save an invite so they become an Admin on their first sign-in.
    const { data: me } = await supabase.auth.getUser();
    const inv = await supabase.from("admin_invites").upsert({ email, invited_by: me.user?.id });
    if (inv.error) setMsg({ t: errText(inv.error), err: true });
    else { setMsg({ t: `Invite saved. ${email} becomes an Admin the first time they sign in at ${window.location.origin}.` }); form.reset(); load(); }
  }
  async function cancelInvite(email: string) {
    const { error } = await supabase.from("admin_invites").delete().eq("email", email);
    if (error) setMsg({ t: errText(error), err: true }); else { setMsg({ t: `Invite for ${email} cancelled.` }); load(); }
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
      {invites.length > 0 && (<>
        <h2>Waiting for first sign-in</h2>
        <p className="small mute">These people become Admins with full access the first time they sign in. Adjust their access here after that.</p>
        <ul>{invites.map((i) => (
          <li key={i.email}>{i.email} <span className="small mute">invited {new Date(i.created_at).toLocaleDateString()}</span>{" "}
            <button type="button" className="ghost small" onClick={() => cancelInvite(i.email)}>Cancel invite</button></li>))}</ul>
      </>)}
      <form onSubmit={add} className="inline-form">
        <label>Add an Admin by email<input name="email" type="email" required placeholder="name@company.com" /></label>
        <button>Make Admin</button>
      </form>
    </div>
  );
}

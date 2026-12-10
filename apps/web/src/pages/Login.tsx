import { useState } from "react";
import { errText, supabase } from "../lib/supabase";

// Passwordless sign-in for Admins and Clients: a 6-digit code is emailed (this also verifies the email).
export default function Login() {
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true, emailRedirectTo: window.location.origin } });
    setBusy(false);
    if (error) setMsg(errText(error)); else setSent(true);
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    const { error } = await supabase.auth.verifyOtp({ email: email.trim(), token: code.trim(), type: "email" });
    setBusy(false);
    if (error) setMsg(errText(error));
  }

  return (
    <div className="login">
      <div className="brand big">360<span>+</span></div>
      <p className="mute">Gohit 360 construction implementation</p>
      {!sent ? (
        <form onSubmit={send} className="panel stack-form">
          <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
          <button disabled={busy}>{busy ? "Sending…" : "Email me a sign-in code"}</button>
          <p className="small mute">Clients: after signing in, enter the project access code from your Gohit 360 admin.</p>
        </form>
      ) : (
        <form onSubmit={verify} className="panel stack-form">
          <p>We sent a sign-in email to <b>{email}</b>. Click the link in it, or type the 6-digit code if the email shows one.</p>
          <label>Code<input inputMode="numeric" required value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" /></label>
          <button disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
          <button type="button" className="ghost" onClick={() => { setSent(false); setCode(""); }}>Use a different email</button>
        </form>
      )}
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}

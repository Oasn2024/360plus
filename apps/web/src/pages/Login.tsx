import { useEffect, useState } from "react";
import { errText, supabase } from "../lib/supabase";

// Turn Supabase's sign-in errors into plain advice.
function friendly(e: unknown) {
  const m = errText(e);
  if (/rate limit|over_email_send_rate_limit|security purposes/i.test(m))
    return "Too many sign-in emails were sent in a short time. Use the most recent email you received, or try again in an hour.";
  if (/expired|invalid/i.test(m)) return "That code or link has expired or was already used. Request a new sign-in email.";
  return m;
}

// Passwordless sign-in for everyone: a one-time code is emailed (this also verifies the email).
// An invite email links here with ?email=… so the address is filled in.
export default function Login() {
  const [email, setEmail] = useState(() => new URLSearchParams(window.location.search).get("email") ?? "");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  // A sign-in link that was already used or has expired comes back with the error in the address.
  useEffect(() => {
    const q = new URLSearchParams(window.location.hash.slice(1) || window.location.search);
    const err = q.get("error_description") || q.get("error");
    if (err) {
      setMsg(friendly(err.replace(/\+/g, " ")));
      history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  async function send(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    const { error } = await supabase.auth.signInWithOtp({ email: email.trim(), options: { shouldCreateUser: true, emailRedirectTo: window.location.href.split("#")[0] } });
    setBusy(false);
    if (error) setMsg(friendly(error)); else setSent(true);
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    // "email" covers sign-in and first-time sign-up codes. Codes from an older "Confirm signup" or
    // "Invite user" email carry their own type, so try those before reporting a bad code.
    const token = code.replace(/\s/g, "");
    let { error } = await supabase.auth.verifyOtp({ email: email.trim(), token, type: "email" });
    for (const type of ["signup", "invite"] as const) {
      if (!error) break;
      ({ error } = await supabase.auth.verifyOtp({ email: email.trim(), token, type }));
    }
    setBusy(false);
    if (error) setMsg(friendly(error));
  }

  return (
    <div className="login">
      <div className="brand big">360<span>+</span></div>
      <p className="mute">Gohit 360 construction implementation</p>
      {!sent ? (
        <form onSubmit={send} className="panel stack-form">
          <label>Email<input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" /></label>
          <button disabled={busy}>{busy ? "Sending…" : "Email me a sign-in code"}</button>
          <p className="small mute">Contractors and clients: use the email address Gohit 360 invited. Clients then enter the project access code from your admin.</p>
        </form>
      ) : (
        <form onSubmit={verify} className="panel stack-form">
          <p>We sent a sign-in code to <b>{email}</b>. Type the code from that email below. It works once and expires in 1 hour. Not in your inbox? Check your Spam or Junk folder for an email from 360+.</p>
          <label>Code<input inputMode="numeric" required value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" autoFocus /></label>
          <button disabled={busy}>{busy ? "Checking…" : "Sign in"}</button>
          <button type="button" className="ghost" onClick={() => { setSent(false); setCode(""); }}>Use a different email</button>
        </form>
      )}
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}

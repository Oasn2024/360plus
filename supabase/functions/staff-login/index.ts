// Sign-in for Gohit staff with the personal access code an Admin gave them (no email needed).
// Body: { code }. Returns { token_hash } which the website exchanges for a session with
// supabase.auth.verifyOtp({ token_hash, type: "magiclink" }), or { error } with a plain message
// (always status 200, so the website can show the message).
// Deploy with --no-verify-jwt: callers are not signed in yet.
//
// The code check, lockouts and revocation all live in the database (staff_code_sign_in).
// Each staff member gets a sign-in account on first use, with an address that can never receive
// email (staff-<id>@staff.360plus.invalid); generateLink only makes a one-time token and sends nothing.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: cors });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  let code = "";
  try { code = String((await req.json())?.code ?? ""); } catch { /* bad body */ }
  if (code.length < 8 || code.length > 40) return reply({ error: "Enter the staff code your admin gave you." });

  const ip = req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: check, error: checkErr } = await admin.rpc("staff_code_sign_in", { p_code: code, p_ip: ip });
  if (checkErr) { console.error(checkErr); return reply({ error: "Sign-in failed. Try again." }); }
  if (!check?.ok) return reply({ error: check?.error ?? "That code is not right." });

  const email = `staff-${check.staff_id}@staff.360plus.invalid`;
  if (!check.user_id) {
    const { data: made, error: makeErr } = await admin.auth.admin.createUser({
      email, email_confirm: true, user_metadata: { staff: true, full_name: check.full_name },
    });
    if (makeErr || !made.user) { console.error(makeErr); return reply({ error: "Could not set up your sign-in. Try again." }); }
    const { error: linkUserErr } = await admin.rpc("link_staff_user", { p_staff: check.staff_id, p_user: made.user.id });
    if (linkUserErr) { console.error(linkUserErr); return reply({ error: "Could not set up your sign-in. Try again." }); }
  }

  const { data: link, error: linkErr } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (linkErr || !link?.properties?.hashed_token) { console.error(linkErr); return reply({ error: "Sign-in failed. Try again." }); }
  return reply({ token_hash: link.properties.hashed_token });
});

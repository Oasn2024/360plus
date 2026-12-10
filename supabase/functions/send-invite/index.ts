// Emails a vendor their invitation after an Admin calls invite_vendor().
// Body: { assignment_id }. The caller must be an Admin with the "vendors" permission.
// Secrets: RESEND_API_KEY, EMAIL_FROM, APP_ANDROID_URL, APP_IOS_URL.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = Deno.env.get("SUPABASE_URL")!;
  const asCaller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") ?? "" } },
  });
  const { data: allowed } = await asCaller.rpc("has_perm", { p: "vendors" });
  if (!allowed) return new Response("Forbidden", { status: 403, headers: cors });

  const { assignment_id } = await req.json();
  const { data: a, error } = await asCaller
    .from("project_vendors")
    .select("id, projects(name, address), vendors(company, email)")
    .eq("id", assignment_id)
    .single();
  if (error || !a) return new Response("Not found", { status: 404, headers: cors });

  // deno-lint-ignore no-explicit-any
  const p = (a as any).projects, v = (a as any).vendors;
  const text = [
    `Hello ${v.company},`,
    ``,
    `Gohit 360 has added you as an approved vendor on ${p.name} (${p.address}).`,
    ``,
    `1. Install the 360+ app: Android ${Deno.env.get("APP_ANDROID_URL") ?? "(link coming soon)"} · iPhone ${Deno.env.get("APP_IOS_URL") ?? "(link coming soon)"}`,
    `2. Sign in with this email address: ${v.email}`,
    `3. Complete your profile: mobile number, certification, two government IDs${""}.`,
    ``,
    `Once approved you will receive your contract documents in the app.`,
    ``,
    `— Gohit 360`,
  ].join("\n");

  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return Response.json({ sent: false, reason: "RESEND_API_KEY not set" }, { headers: cors });
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("EMAIL_FROM") ?? "360+ <noreply@mail.saltechapps.com>",
      to: v.email,
      subject: `You're invited to ${p.name} on 360+`,
      text,
    }),
  });
  return Response.json({ sent: res.ok }, { headers: cors });
});

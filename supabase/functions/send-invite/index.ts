// Emails a vendor their invitation after an Admin calls invite_vendor().
// Body: { assignment_id }. The caller must be an Admin with the "vendors" permission.
// Secrets: RESEND_API_KEY, EMAIL_FROM, APP_URL (defaults to https://360plus.pages.dev).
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
  const site = Deno.env.get("APP_URL") ?? "https://360plus.pages.dev";
  const text = [
    `Hello ${v.company},`,
    ``,
    `Gohit 360 has invited you as a contractor on ${p.name} (${p.address}).`,
    ``,
    `To get started, on your phone or computer:`,
    `1. Open ${site}`,
    `2. Enter this email address: ${v.email}`,
    `3. Type the 6-digit code we email you`,
    `4. Add your mobile number, trade certification and two government IDs, then submit for approval`,
    ``,
    `No app download is needed. Once approved, you'll submit your BOQ, sign your contract and check in on site from the same website.`,
    ``,
    `- Gohit 360`,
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

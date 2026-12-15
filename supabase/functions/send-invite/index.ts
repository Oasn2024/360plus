// Emails a vendor their invitation after an Admin calls invite_vendor().
// Body: { assignment_id }. The caller must be an Admin with the "vendors" permission.
// Body: { team_member_id } emails a contractor's new team member after add_team_member(). The caller must be
// that contractor (or an Admin): row-level security only returns the member to them.
// Secrets: RESEND_API_KEY, EMAIL_FROM, EMAIL_REPLY_TO (optional), APP_URL (defaults to https://360plus.pages.dev).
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
  const body = await req.json();
  if (body.team_member_id) return await inviteTeamMember(asCaller, String(body.team_member_id));
  const { data: allowed } = await asCaller.rpc("has_perm", { p: "vendors" });
  if (!allowed) return new Response("Forbidden", { status: 403, headers: cors });

  const { assignment_id } = body;
  const { data: a, error } = await asCaller
    .from("project_vendors")
    .select("id, projects(name, address), vendors(company, email)")
    .eq("id", assignment_id)
    .single();
  if (error || !a) return new Response("Not found", { status: 404, headers: cors });

  // deno-lint-ignore no-explicit-any
  const p = (a as any).projects, v = (a as any).vendors;
  const site = Deno.env.get("APP_URL") ?? "https://360plus.pages.dev";
  const signIn = `${site}/?email=${encodeURIComponent(v.email)}`;
  const text = [
    `Hello ${v.company},`,
    ``,
    `Gohit 360 has added you as a contractor on ${p.name} (${p.address}).`,
    ``,
    `To get started, on your phone or computer:`,
    `1. Open ${signIn}`,
    `2. Press "Email me a sign-in code"`,
    `3. Type the code from the 360+ sign-in email (check Spam or Junk if you don't see it)`,
    `4. Add your mobile number, trade certification and two government IDs, then submit for approval`,
    ``,
    `No app download is needed. Once approved, you'll submit your BOQ, sign your contract and check in on site from the same website.`,
    ``,
    `Questions? Reply to this email.`,
    ``,
    `Gohit 360`,
    `You received this because a Gohit 360 project admin added ${v.email} to a project.`,
  ].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#222;max-width:560px">
<p>Hello ${esc(v.company)},</p>
<p>Gohit 360 has added you as a contractor on <b>${esc(p.name)}</b> (${esc(p.address)}).</p>
<p>To get started, on your phone or computer:</p>
<ol>
<li>Open <a href="${esc(signIn)}">${esc(site.replace(/^https?:\/\//, ""))}</a></li>
<li>Press <b>Email me a sign-in code</b></li>
<li>Type the code from the 360+ sign-in email (check Spam or Junk if you don't see it)</li>
<li>Add your mobile number, trade certification and two government IDs, then submit for approval</li>
</ol>
<p>No app download is needed. Once approved, you'll submit your BOQ, sign your contract and check in on site from the same website.</p>
<p>Questions? Reply to this email.</p>
<p>Gohit 360</p>
<p style="font-size:12px;color:#777">You received this because a Gohit 360 project admin added ${esc(v.email)} to a project.</p>
</div>`;

  return await send(v.email, `${p.name}: your Gohit 360 contractor access`, text, html);
});

const esc = (x: string) => String(x).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

async function send(to: string, subject: string, text: string, html: string) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return Response.json({ sent: false, reason: "RESEND_API_KEY not set" }, { headers: cors });
  // A real reply-to address helps inbox placement and gives contractors someone to answer.
  const replyTo = Deno.env.get("EMAIL_REPLY_TO");
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("EMAIL_FROM") ?? "360+ <noreply@mail.saltechapps.com>",
      to,
      reply_to: replyTo || undefined,
      subject,
      text,
      html,
    }),
  });
  return Response.json({ sent: res.ok }, { headers: cors });
}

// deno-lint-ignore no-explicit-any
async function inviteTeamMember(asCaller: any, id: string) {
  const { data: m, error } = await asCaller
    .from("vendor_team_members")
    .select("id, full_name, email, active, vendor_id")
    .eq("id", id)
    .single();
  if (error || !m || !m.active) return new Response("Not found", { status: 404, headers: cors });
  const { data: v } = await asCaller.from("vendors").select("company").eq("id", m.vendor_id).single();
  if (!v) return new Response("Forbidden", { status: 403, headers: cors });
  const site = Deno.env.get("APP_URL") ?? "https://360plus.pages.dev";
  const signIn = `${site}/?email=${encodeURIComponent(m.email)}`;
  const text = [
    `Hello ${m.full_name},`,
    ``,
    `${v.company} has added you to their site team on 360+ (Gohit 360), so you can check in and out on site with the QR sign.`,
    ``,
    `To get started, on your phone:`,
    `1. Open ${signIn}`,
    `2. Press "Email me a sign-in code"`,
    `3. Type the code from the 360+ sign-in email (check Spam or Junk if you don't see it)`,
    ``,
    `On site, scan the QR sign at the entrance with your phone camera to check in, and again when you leave to check out. No app download is needed.`,
    ``,
    `Gohit 360`,
    `You received this because ${v.company} added ${m.email} to their team.`,
  ].join("\n");
  const html = `<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#222;max-width:560px">
<p>Hello ${esc(m.full_name)},</p>
<p><b>${esc(v.company)}</b> has added you to their site team on 360+ (Gohit 360), so you can check in and out on site with the QR sign.</p>
<p>To get started, on your phone:</p>
<ol>
<li>Open <a href="${esc(signIn)}">${esc(site.replace(/^https?:\/\//, ""))}</a></li>
<li>Press <b>Email me a sign-in code</b></li>
<li>Type the code from the 360+ sign-in email (check Spam or Junk if you don't see it)</li>
</ol>
<p>On site, scan the QR sign at the entrance with your phone camera to check in, and again when you leave to check out. No app download is needed.</p>
<p>Gohit 360</p>
<p style="font-size:12px;color:#777">You received this because ${esc(v.company)} added ${esc(m.email)} to their team.</p>
</div>`;
  return await send(m.email, `${v.company} added you to their Gohit 360 site team`, text, html);
}

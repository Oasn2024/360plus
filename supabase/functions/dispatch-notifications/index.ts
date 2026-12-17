// Sends pending notifications as Expo push messages, and as email for the kinds that need it.
// Called every 5 minutes by pg_cron (see supabase/cron.sql). Needs secret RESEND_API_KEY; EMAIL_FROM is optional.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const EMAIL_KINDS = new Set([
  "vendor_approved", "vendor_rejected", "report_assigned", "doc_expiring",
  "jcf_signed", "weekly_report_overdue", "vendor_submitted",
  "project_deletion_request", "project_deletion_approved", "project_deletion_rejected",
  "payment_approved", "payment_denied",  // payment_pending stays in the app only (Sal, Dec 17)
  "doc_rejected", "doc_uploaded", "contract_assigned", "vendor_removed",
  "weekly_report_approved", "weekly_report_rejected", "weekly_report_deleted", "weekly_report_resubmitted",
]);

Deno.serve(async (req) => {
  const auth = req.headers.get("Authorization") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const db = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey);
  // pg_cron sends the cron secret from Vault; a direct call with the service key also works.
  const token = auth.replace(/^Bearer\s+/i, "");
  const ok = token && (token === serviceKey || (await db.rpc("check_cron_secret", { s: token })).data === true);
  if (!ok) return new Response("Forbidden", { status: 403 });
  const { data: pending, error } = await db
    .from("notifications")
    .select("id, user_id, kind, title, body, profiles(email)")
    .is("dispatched_at", null)
    .order("created_at")
    .limit(200);
  if (error) return new Response(error.message, { status: 500 });
  const direct = await sendOutbound(db);
  if (!pending?.length) return Response.json({ sent: 0, direct });

  const userIds = [...new Set(pending.map((n) => n.user_id))];
  const { data: tokens } = await db.from("push_tokens").select("token, user_id").in("user_id", userIds);

  // Expo push: free, batches of up to 100
  const messages = pending.flatMap((n) =>
    (tokens ?? []).filter((t) => t.user_id === n.user_id)
      .map((t) => ({ to: t.token, title: n.title, body: n.body, data: { kind: n.kind } })));
  for (let i = 0; i < messages.length; i += 100) {
    await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(messages.slice(i, i + 100)),
    });
  }

  // Email (Resend free plan: 100/day), only for kinds that matter
  const resendKey = Deno.env.get("RESEND_API_KEY");
  const from = Deno.env.get("EMAIL_FROM") ?? "360+ <noreply@mail.saltechapps.com>";
  let emailed = 0;
  if (resendKey) {
    for (const n of pending) {
      // deno-lint-ignore no-explicit-any
      const email = (n as any).profiles?.email as string | undefined;
      if (!email || !EMAIL_KINDS.has(n.kind)) continue;
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ from, to: email, subject: n.title, text: `${n.body}\n\n— Gohit 360` }),
      });
      if (res.ok) emailed++;
    }
  }

  await db.from("notifications").update({ dispatched_at: new Date().toISOString() })
    .in("id", pending.map((n) => n.id));
  return Response.json({ sent: pending.length, push: messages.length, emailed, direct });
});

// Emails to people who may not have an account (client representative), with Admins cc'd and the
// completion report PDF attached. Queued by issue_completion_report() and the daily reminders.
// deno-lint-ignore no-explicit-any
async function sendOutbound(db: any) {
  const resendKey = Deno.env.get("RESEND_API_KEY");
  if (!resendKey) return 0;
  const from = Deno.env.get("EMAIL_FROM") ?? "360+ <noreply@mail.saltechapps.com>";
  const { data: rows } = await db.from("outbound_emails")
    .select("id, to_email, cc, subject, body, attachment_bucket, attachment_path, attachment_name")
    .is("sent_at", null).is("error", null).order("created_at").limit(50);
  let sent = 0;
  for (const m of rows ?? []) {
    const attachments = [];
    if (m.attachment_bucket && m.attachment_path) {
      const { data: file, error } = await db.storage.from(m.attachment_bucket).download(m.attachment_path);
      if (error || !file) {
        await db.from("outbound_emails").update({ error: `attachment: ${error?.message ?? "missing"}` }).eq("id", m.id);
        continue;
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      attachments.push({ filename: m.attachment_name ?? "attachment.pdf", content: btoa(bin) });
    }
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: m.to_email, cc: m.cc?.length ? m.cc : undefined, subject: m.subject, text: m.body, attachments }),
    });
    if (res.ok) {
      sent++;
      await db.from("outbound_emails").update({ sent_at: new Date().toISOString() }).eq("id", m.id);
    } else {
      await db.from("outbound_emails").update({ error: `resend ${res.status}: ${(await res.text()).slice(0, 300)}` }).eq("id", m.id);
    }
  }
  return sent;
}

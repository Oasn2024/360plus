// Sends pending notifications as Expo push messages, and as email for the kinds that need it.
// Called every 5 minutes by pg_cron (see supabase/cron.sql). Needs secrets: RESEND_API_KEY, EMAIL_FROM.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const EMAIL_KINDS = new Set([
  "vendor_approved", "vendor_rejected", "report_assigned", "doc_expiring",
  "jcf_signed", "weekly_report_overdue", "vendor_submitted",
]);

Deno.serve(async (req) => {
  const auth = req.headers.get("Authorization") ?? "";
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  if (auth !== `Bearer ${serviceKey}`) return new Response("Forbidden", { status: 403 });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey);
  const { data: pending, error } = await db
    .from("notifications")
    .select("id, user_id, kind, title, body, profiles(email)")
    .is("dispatched_at", null)
    .order("created_at")
    .limit(200);
  if (error) return new Response(error.message, { status: 500 });
  if (!pending?.length) return Response.json({ sent: 0 });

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
  const from = Deno.env.get("EMAIL_FROM") ?? "360+ <notifications@example.com>";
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
  return Response.json({ sent: pending.length, push: messages.length, emailed });
});

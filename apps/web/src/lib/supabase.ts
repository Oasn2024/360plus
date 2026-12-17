import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string;
if (!url || !key) console.error("Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in apps/web/.env");

// supabase-js shares one browser-wide lock across every open tab. If any tab gets stuck holding it
// (for example a tab opened from a sign-in email that is still running older code), every other tab
// waits forever on "Loading…". Use a lock that only orders calls inside this tab instead.
let tail: Promise<unknown> = Promise.resolve();
async function tabLock<R>(_name: string, _timeout: number, fn: () => Promise<R>): Promise<R> {
  const run = tail.then(fn, fn);
  tail = run.catch(() => undefined);
  return run;
}

export const supabase = createClient(url ?? "http://localhost", key ?? "missing", { auth: { lock: tabLock } });

export type Role = "admin" | "vendor" | "client" | "staff";
export type Perms = { projects: boolean; vendors: boolean; reports: boolean; payments: boolean };
export type Profile = {
  id: string; role: Role; full_name: string | null; email: string | null;
  is_super_admin: boolean; perms: Perms;
};
export type Project = {
  id: string; name: string; address: string; client_name: string; client_code: string;
  value: number; currency: "USD" | "NGN"; timezone: string; site_lat: number | null; site_lng: number | null; checkin_radius_m: number;
  work_order_ref: string | null; work_order_approved_on: string; status: "active" | "closed" | "archived";
  qr_active: boolean; created_at: string; closed_at: string | null;
  client_rep_name: string | null; client_rep_email: string | null; approval_doc_path: string | null;
  client_id: string | null;
};
export type Client = { id: string; name: string; rep_name: string | null; rep_email: string };
export type Deletion = {
  id: string; project_id: string | null; project_name: string; client_name: string | null; reason: string;
  had_active_vendors: boolean; status: "pending" | "approved" | "rejected"; requested_by: string | null;
  requested_at: string; reviewed_at: string | null; review_note: string | null;
  requester: { full_name: string | null; email: string | null } | null;
};
export const DELETION_COLS =
  "id,project_id,project_name,client_name,reason,had_active_vendors,status,requested_by,requested_at,reviewed_at,review_note,requester:profiles!project_deletions_requested_by_fkey(full_name,email)";
// projects.qr_token is not readable by apps; always select these columns explicitly.
export const PROJECT_COLS =
  "id,name,address,client_name,client_code,value,currency,timezone,site_lat,site_lng,checkin_radius_m,work_order_ref,work_order_approved_on,status,qr_active,created_at,closed_at,client_rep_name,client_rep_email,approval_doc_path,client_id";

export type Stage = "boq_due" | "boq_review" | "contract_to_sign" | "awaiting_mobilization" | "mobilized";
export const TRADES: Record<string, string> = {
  electrical: "Electrical", hvac: "HVAC", civil_construction: "Civil construction",
  welding: "Welding", product_supplier: "Product supplier", other: "Other",
};

export const money = (v: number, c: string) =>
  new Intl.NumberFormat(undefined, { style: "currency", currency: c, maximumFractionDigits: 0 }).format(v);
export const fmtDate = (s?: string | null) =>
  s ? new Date(s.length === 10 ? s + "T00:00:00" : s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";
export const fmtTime = (s?: string | null) =>
  s ? new Date(s).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const daysUntil = (d: string) => {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(d + "T00:00:00").getTime() - t.getTime()) / 864e5);
};
export const errText = (e: unknown) => (e as { message?: string })?.message ?? String(e);

export async function signedUrl(bucket: string, path: string) {
  const { data } = await supabase.storage.from(bucket).createSignedUrl(path, 600);
  return data?.signedUrl;
}

// Site QR signs open the website, so contractors can scan them with any phone camera (no app needed).
export function qrPayload(token: string) {
  return `${window.location.origin}/scan?t=${token}`;
}

export const safeName = (name: string) => name.replace(/[^\w.\-]+/g, "_");

// Receipts (Sal, Dec 17): every payment, expense and capital entry needs an uploaded receipt whose total
// equals the amount exactly. Same rule as receipt_matches() in the database.
export const toCents = (v: unknown) => Math.round(Number(String(v ?? "").replace(/[^\d.-]/g, "")) * 100);
export const receiptMatches = (x: { receipt_path: string | null; receipt_amount: number | null; amount: number }) =>
  !!x.receipt_path && x.receipt_amount != null && toCents(x.receipt_amount) === toCents(x.amount);
// Checks a receipt total typed in a form against the amount; returns an error message or null.
export function receiptTotalError(amount: unknown, total: unknown, currency: string) {
  if (String(total ?? "").trim() === "") return "Enter the total shown on the receipt.";
  if (toCents(total) !== toCents(amount))
    return `The receipt total ${money(toCents(total) / 100, currency)} does not match the amount ${money(toCents(amount) / 100, currency)}. They must be exactly the same.`;
  return null;
}
// Uploads a receipt to project-docs/{project}/{folder}/ and returns its path.
export async function uploadReceipt(projectId: string, folder: "payments" | "capital", file: File) {
  const path = `${projectId}/${folder}/${Date.now()}-${safeName(file.name)}`;
  const up = await supabase.storage.from("project-docs").upload(path, file);
  if (up.error) throw up.error;
  return path;
}

export type PaymentStatus = "pending" | "approved" | "denied" | "withdrawn";
export type Payment = {
  id: string; project_id: string; category: "contractor" | "miscellaneous"; vendor_id: string | null; payee: string;
  stage: string; description: string; amount: number; paid_on: string; reference: string | null; receipt_path: string | null;
  receipt_amount: number | null; status: PaymentStatus; recorded_by: string | null; recorded_at: string; reviewed_at: string | null; review_note: string | null;
  recorder: { full_name: string | null; email: string | null } | null;
};
export const PAYMENT_COLS =
  "id,project_id,category,vendor_id,payee,stage,description,amount,paid_on,reference,receipt_path,receipt_amount,status,recorded_by,recorded_at,reviewed_at,review_note,recorder:profiles!project_payments_recorded_by_fkey(full_name,email)";
// Suggested stages of work; Admins can also type their own.
export const PAYMENT_STAGES = [
  "Mobilization / advance", "Materials", "Labour", "Interim payment", "Variation", "Final payment", "Retention release", "Miscellaneous",
];
export const PAYMENT_STATUS: Record<PaymentStatus, [string, string]> = {
  pending: ["Waiting for approval", "warn"], approved: ["Approved", "ok"], denied: ["Denied", "bad"], withdrawn: ["Withdrawn", "muted"],
};
export const personName = (p: { full_name: string | null; email: string | null } | null) => p?.full_name || p?.email || "an Admin";

// Running budget: approved payments in date order, each deducted from the total approved project cost.
export function budget(value: number, pays: Payment[]) {
  const approved = pays.filter((x) => x.status === "approved")
    .sort((a, b) => a.paid_on.localeCompare(b.paid_on) || a.recorded_at.localeCompare(b.recorded_at));
  let left = Number(value);
  const running = new Map<string, number>();
  for (const x of approved) { left -= Number(x.amount); running.set(x.id, left); }
  const spent = approved.reduce((s, x) => s + Number(x.amount), 0);
  const pending = pays.filter((x) => x.status === "pending").reduce((s, x) => s + Number(x.amount), 0);
  // Money spent (approved) that has no receipt with a matching total.
  const unreceipted = approved.filter((x) => !receiptMatches(x)).reduce((s, x) => s + Number(x.amount), 0);
  const byStage = new Map<string, number>();
  for (const x of approved) byStage.set(x.stage, (byStage.get(x.stage) ?? 0) + Number(x.amount));
  return { spent, pending, unreceipted, remaining: Number(value) - spent, running, byStage };
}

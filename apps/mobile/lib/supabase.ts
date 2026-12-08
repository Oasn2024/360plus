import "react-native-url-polyfill/auto";
import AsyncStorage from "@react-native-async-storage/async-storage";
import Constants from "expo-constants";
import { createClient } from "@supabase/supabase-js";
import { AppState } from "react-native";

const extra = (Constants.expoConfig?.extra ?? {}) as { supabaseUrl: string; supabaseAnonKey: string };

export const supabase = createClient(extra.supabaseUrl, extra.supabaseAnonKey, {
  auth: { storage: AsyncStorage, autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
});

// Refresh the session only while the app is in the foreground.
AppState.addEventListener("change", (s) => {
  if (s === "active") supabase.auth.startAutoRefresh(); else supabase.auth.stopAutoRefresh();
});

export type Stage = "boq_due" | "boq_review" | "contract_to_sign" | "awaiting_mobilization" | "mobilized";
export type Doc = { id: string; kind: "certification" | "government_id" | "utility_bill"; name: string; expires_on: string | null; status: string; matches_ids: boolean | null };
export type Vendor = { id: string; company: string; trade: string; email: string; status: "invited" | "submitted" | "approved" | "rejected"; review_note: string | null };
export type Assignment = {
  id: string; project_id: string; stage: Stage; contract_file_path: string | null; boq_amount: number | null;
  review_note: string | null; contract_signed_at: string | null; mobilization_plan: string | null;
  projects: { id: string; name: string; address: string; value: number; currency: string; timezone: string; status: string };
};

export const HIGH_VALUE = 900000;
export const errText = (e: unknown) => (e as { message?: string })?.message ?? String(e);
export const daysUntil = (d: string) => {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  return Math.round((new Date(d + "T00:00:00").getTime() - t.getTime()) / 864e5);
};
export const fmtDate = (s?: string | null) =>
  s ? new Date(s.length === 10 ? s + "T00:00:00" : s).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";
export const money = (v: number, c: string) => `${c === "NGN" ? "₦" : "$"}${Number(v).toLocaleString()}`;

// Upload a local file (picker or camera uri) to a private bucket.
export async function uploadFile(bucket: string, path: string, uri: string, contentType: string) {
  const body = await (await fetch(uri)).arrayBuffer();
  const { error } = await supabase.storage.from(bucket).upload(path, body, { contentType, upsert: false });
  if (error) throw error;
  return path;
}

// Site QR codes carry threesixtyplus://scan?t=<token>
export function tokenFromQr(text: string): string | null {
  const m = text.match(/[?&]t=([0-9a-f-]{36})/i) ?? text.match(/^([0-9a-f-]{36})$/i);
  return m ? m[1] : null;
}

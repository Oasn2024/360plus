import { supabase } from "./supabase";

// One check-in on a project, by a Gohit staff member, a vendor's own account or a vendor's team member.
export type SiteLog = {
  id: string; kind: "staff" | "vendor";
  person: string;              // s:<staff id>, v:<vendor id> (company account) or m:<team member id>
  vendorId: string | null; company: string | null; name: string; role: string | null;
  inAt: string; outAt: string | null; autoClosed: boolean; note: string | null; photos: string[];
};
export type PersonLogs = {
  person: string; kind: SiteLog["kind"]; vendorId: string | null; company: string | null; name: string; role: string | null;
  logs: SiteLog[]; hours: number; unclosed: number; onSite: boolean; last: string;
};

type Row = { id: string; check_in_at: string; check_out_at: string | null; auto_closed: boolean; photo_paths: string[] };
type StaffRow = Row & { staff_id: string; site_log: string | null; staff_members: { full_name: string; job_title: string | null } | null };
type VendorRow = Row & { vendor_id: string; team_member_id: string | null; delivery_log: string | null;
  vendors: { company: string } | null; vendor_team_members: { full_name: string; job_title: string | null } | null };

// The API returns at most 1000 rows a call, so read page by page: a log must not silently stop short.
const PAGE = 1000;
async function readAll<T>(table: string, cols: string, projectId: string, bounds: [string, string] | null) {
  const out: T[] = [];
  for (;;) {
    let q = supabase.from(table).select(cols).eq("project_id", projectId);
    if (bounds) q = q.gte("check_in_at", bounds[0]).lt("check_in_at", bounds[1]);
    const { data, error } = await q.order("check_in_at", { ascending: false }).order("id").range(out.length, out.length + PAGE - 1);
    if (error) throw error;
    out.push(...((data ?? []) as unknown as T[]));
    if ((data ?? []).length < PAGE) return out;
  }
}

// Every check-in on a project, newest first. The database only returns all of them to Admins.
export async function loadSiteLogs(projectId: string, bounds: [string, string] | null = null): Promise<SiteLog[]> {
  const base = "id,check_in_at,check_out_at,auto_closed,photo_paths";
  const [staff, vendor] = await Promise.all([
    readAll<StaffRow>("staff_visits", `${base},staff_id,site_log,staff_members(full_name,job_title)`, projectId, bounds),
    readAll<VendorRow>("site_visits", `${base},vendor_id,team_member_id,delivery_log,vendors(company),vendor_team_members(full_name,job_title)`, projectId, bounds),
  ]);
  const common = (r: Row) => ({ id: r.id, inAt: r.check_in_at, outAt: r.check_out_at, autoClosed: r.auto_closed, photos: r.photo_paths });
  return [
    ...staff.map((r): SiteLog => ({ ...common(r), kind: "staff", person: `s:${r.staff_id}`, vendorId: null, company: null,
      name: r.staff_members?.full_name ?? "Staff", role: r.staff_members?.job_title ?? null, note: r.site_log })),
    ...vendor.map((r): SiteLog => ({ ...common(r), kind: "vendor", person: r.team_member_id ? `m:${r.team_member_id}` : `v:${r.vendor_id}`,
      vendorId: r.vendor_id, company: r.vendors?.company ?? "Vendor", name: r.vendor_team_members?.full_name ?? r.vendors?.company ?? "Vendor",
      role: r.team_member_id ? r.vendor_team_members?.job_title ?? null : "Company account", note: r.delivery_log })),
  ].sort((a, b) => b.inAt.localeCompare(a.inAt));
}

// Hours of a visit the person checked out of. A visit closed automatically has no real leaving time.
export const visitHours = (l: SiteLog) =>
  l.outAt && !l.autoClosed ? (new Date(l.outAt).getTime() - new Date(l.inAt).getTime()) / 36e5 : null;

// One entry per person: staff first, then vendors by company with the company account before its team.
export function byPerson(logs: SiteLog[]): PersonLogs[] {
  const map = new Map<string, PersonLogs>();
  for (const l of logs) {
    let p = map.get(l.person);
    if (!p) map.set(l.person, p = { person: l.person, kind: l.kind, vendorId: l.vendorId, company: l.company, name: l.name, role: l.role,
      logs: [], hours: 0, unclosed: 0, onSite: false, last: l.inAt });
    p.logs.push(l);
    p.hours += visitHours(l) ?? 0;
    if (l.autoClosed) p.unclosed++;
    if (!l.outAt) p.onSite = true;
    if (l.inAt > p.last) p.last = l.inAt;
  }
  const isCompany = (p: PersonLogs) => (p.person.startsWith("v:") ? 0 : 1);
  return [...map.values()].sort((a, b) => a.kind.localeCompare(b.kind)
    || (a.company ?? "").localeCompare(b.company ?? "") || (a.vendorId ?? "").localeCompare(b.vendorId ?? "")
    || isCompany(a) - isCompany(b) || a.name.localeCompare(b.name));
}
export const KIND_LABEL = { staff: "Gohit staff", vendor: "Vendor" } as const;

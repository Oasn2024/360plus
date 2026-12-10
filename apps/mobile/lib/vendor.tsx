import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, type Assignment, type Doc, type Vendor } from "./supabase";

type State = {
  session: Session | null; loading: boolean;
  vendor: Vendor | null; docs: Doc[]; assignments: Assignment[];
  phoneVerified: boolean; openVisitProject: string | null;
  reload: () => Promise<void>;
};
const Ctx = createContext<State>({} as State);

export function VendorProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [vendor, setVendor] = useState<Vendor | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [openVisitProject, setOpenVisit] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const { data: s } = await supabase.auth.getSession();
    if (!s.session) { setVendor(null); setLoading(false); return; }
    const uid = s.session.user.id;
    const [v, p] = await Promise.all([
      supabase.from("vendors").select("id,company,trade,email,status,review_note").eq("user_id", uid).maybeSingle(),
      supabase.from("profiles").select("phone_verified_at").eq("id", uid).single(),
    ]);
    setVendor((v.data as Vendor) ?? null);
    setPhoneVerified(!!p.data?.phone_verified_at);
    if (v.data) {
      const [d, a, o] = await Promise.all([
        supabase.from("vendor_documents").select("id,kind,name,expires_on,status,matches_ids").eq("vendor_id", v.data.id).order("created_at"),
        supabase.from("project_vendors")
          .select("id,project_id,stage,contract_file_path,boq_amount,review_note,contract_signed_at,mobilization_plan,projects(id,name,address,value,currency,timezone,status)")
          .eq("vendor_id", v.data.id),
        supabase.from("site_visits").select("project_id").eq("vendor_id", v.data.id).is("check_out_at", null).maybeSingle(),
      ]);
      setDocs((d.data ?? []) as Doc[]);
      setAssignments(((a.data ?? []) as unknown as Assignment[]).filter((x) => x.projects?.status === "active"));
      setOpenVisit(o.data?.project_id ?? null);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session); reload(); });
    const { data } = supabase.auth.onAuthStateChange((_e, s) => { setSession(s); setTimeout(reload, 0); }); // deferred: Supabase calls inside this callback can hang
    return () => data.subscription.unsubscribe();
  }, [reload]);

  return (
    <Ctx.Provider value={{ session, loading, vendor, docs, assignments, phoneVerified, openVisitProject, reload }}>
      {children}
    </Ctx.Provider>
  );
}

export const useVendor = () => useContext(Ctx);

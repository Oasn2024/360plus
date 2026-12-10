import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase, type Profile } from "./supabase";

type Ctx = { session: Session | null; profile: Profile | null; loading: boolean; refresh: () => Promise<void> };
const AuthCtx = createContext<Ctx>({ session: null, profile: null, loading: true, refresh: async () => {} });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  async function loadProfile(s: Session | null) {
    if (!s) { setProfile(null); setLoading(false); return; }
    try {
      const { data, error } = await supabase.from("profiles").select("id,role,full_name,email,is_super_admin,perms").eq("id", s.user.id).maybeSingle();
      if (error) console.error("Could not load profile:", error.message);
      setProfile(data as Profile | null);
    } catch (e) {
      console.error("Could not load profile:", e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    supabase.auth.getSession()
      .then(({ data }) => { setSession(data.session); loadProfile(data.session); })
      .catch((e) => { console.error("Could not read session:", e); setLoading(false); });
    // Supabase calls made inside this callback can hang the client (it holds an auth lock while the
    // callback runs), which left the app stuck on "Loading…" after sign-in. Defer them.
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => { setSession(s); setTimeout(() => loadProfile(s), 0); });
    return () => sub.subscription.unsubscribe();
  }, []);

  return (
    <AuthCtx.Provider value={{ session, profile, loading, refresh: () => loadProfile(session) }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);

export function can(p: Profile | null, perm: keyof Profile["perms"]) {
  return !!p && p.role === "admin" && (p.is_super_admin || !!p.perms?.[perm]);
}

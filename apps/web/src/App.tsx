import { Link, Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./lib/auth";
import { supabase } from "./lib/supabase";
import Login from "./pages/Login";
import Projects from "./pages/admin/Projects";
import ProjectDetail from "./pages/admin/ProjectDetail";
import SiteLogs from "./pages/admin/SiteLogs";
import Team from "./pages/admin/Team";
import Ledger from "./pages/admin/Ledger";
import ActivityPage from "./pages/admin/Activity";
import StaffCodes from "./pages/admin/Staff";
import ClientHome from "./pages/client/ClientHome";
import ClientProject from "./pages/client/ClientProject";
import { StaffHome, StaffProject, StaffProvider, StaffScan } from "./pages/staff/Staff";
import { VendorDocuments, VendorHome, VendorProject, VendorProvider, VendorScan } from "./pages/vendor/Vendor";

export default function App() {
  const { session, profile, loading } = useAuth();
  if (loading) return <div className="center mute">Loading…</div>;
  if (!session) return <Login />;
  if (!profile) return <div className="center">Your account is being set up. Refresh in a moment.</div>;

  return (
    <>
      <header className="top">
        <Link to="/" className="brand">360<span>+</span></Link>
        <nav>
          {profile.role === "admin" && <Link to="/admin">Projects</Link>}
          {profile.role === "admin" && <Link to="/admin/staff">Staff codes</Link>}
          {profile.is_super_admin && <Link to="/admin/ledger">Payments &amp; ledger</Link>}
          {profile.is_super_admin && <Link to="/admin/activity">Activity log</Link>}
          {profile.is_super_admin && <Link to="/admin/team">Team</Link>}
          {profile.role === "client" && <Link to="/client">My projects</Link>}
          {profile.role === "staff" && <Link to="/staff">My projects</Link>}
          {profile.role === "vendor" && <><Link to="/vendor">My projects</Link><Link to="/vendor/documents">Documents</Link></>}
        </nav>
        <span className="who">{profile.role === "staff" ? `${profile.full_name ?? "Staff"} · Gohit staff` : profile.email}{profile.role === "admin" && (profile.is_super_admin ? " · Super Admin" : " · Admin")}</span>
        <button className="ghost small" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </header>
      <main>
        <Routes>
          {profile.role === "admin" && (
            <>
              <Route path="/admin" element={<Projects />} />
              <Route path="/admin/projects/:id" element={<ProjectDetail />} />
              <Route path="/admin/projects/:id/site-logs" element={<SiteLogs />} />
              <Route path="/admin/team" element={<Team />} />
              <Route path="/admin/ledger" element={<Ledger />} />
              <Route path="/admin/activity" element={<ActivityPage />} />
              <Route path="/admin/staff" element={<StaffCodes />} />
              <Route path="*" element={<Navigate to="/admin" replace />} />
            </>
          )}
          {profile.role === "client" && (
            <>
              <Route path="/client" element={<ClientHome />} />
              <Route path="/client/projects/:id" element={<ClientProject />} />
              <Route path="*" element={<Navigate to="/client" replace />} />
            </>
          )}
          {profile.role === "staff" && (
            <>
              <Route path="/staff" element={<StaffProvider><StaffHome /></StaffProvider>} />
              <Route path="/staff/projects/:id" element={<StaffProvider><StaffProject /></StaffProvider>} />
              <Route path="/scan" element={<StaffProvider><StaffScan /></StaffProvider>} />
              <Route path="*" element={<Navigate to="/staff" replace />} />
            </>
          )}
          {profile.role === "vendor" && (
            <>
              <Route path="/vendor" element={<VendorProvider><VendorHome /></VendorProvider>} />
              <Route path="/vendor/documents" element={<VendorProvider><VendorDocuments /></VendorProvider>} />
              <Route path="/vendor/projects/:id" element={<VendorProvider><VendorProject /></VendorProvider>} />
              <Route path="/scan" element={<VendorProvider><VendorScan /></VendorProvider>} />
              <Route path="*" element={<Navigate to="/vendor" replace />} />
            </>
          )}
        </Routes>
      </main>
    </>
  );
}

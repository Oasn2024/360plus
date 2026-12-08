import { Link, Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./lib/auth";
import { supabase } from "./lib/supabase";
import Login from "./pages/Login";
import Projects from "./pages/admin/Projects";
import ProjectDetail from "./pages/admin/ProjectDetail";
import Team from "./pages/admin/Team";
import ClientHome from "./pages/client/ClientHome";
import ClientProject from "./pages/client/ClientProject";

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
          {profile.is_super_admin && <Link to="/admin/team">Team</Link>}
          {profile.role === "client" && <Link to="/client">My projects</Link>}
        </nav>
        <span className="who">{profile.email}{profile.role === "admin" && (profile.is_super_admin ? " · Super Admin" : " · Admin")}</span>
        <button className="ghost small" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </header>
      <main>
        <Routes>
          {profile.role === "admin" && (
            <>
              <Route path="/admin" element={<Projects />} />
              <Route path="/admin/projects/:id" element={<ProjectDetail />} />
              <Route path="/admin/team" element={<Team />} />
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
          {profile.role === "vendor" && (
            <Route path="*" element={
              <div className="narrow"><h1>Use the 360+ mobile app</h1>
                <p>Vendor accounts complete their profile, sign contracts, check in on site and send weekly reports in the 360+ app for Android and iPhone. Sign in there with {profile.email}.</p></div>
            } />
          )}
        </Routes>
      </main>
    </>
  );
}

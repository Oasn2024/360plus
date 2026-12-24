import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import QrScanner, { isSiteToken, ScanButton } from "../../components/QrScanner";
import { useAuth } from "../../lib/auth";
import { compressImage, phoneLocation, position } from "../../lib/media";
import { errText, fmtDate, fmtTime, money, receiptTotalError, safeName, supabase } from "../../lib/supabase";

// Gohit staff portal: staff sign in with the personal code an Admin gave them and work on any active project.

type StaffProject = { id: string; name: string; address: string; timezone: string; currency: string; checked_in: boolean };
type Me = { id: string; full_name: string; job_title: string | null };
type State = { loading: boolean; me: Me | null; projects: StaffProject[]; reload: () => Promise<void> };

export const STAFF_REPORT_KIND: Record<string, string> = { initial_inspection: "Initial site inspection", site_report: "Site report" };
export const MOVEMENTS: Record<string, string> = { received: "Received on site", used: "Used", returned: "Returned / removed", count: "Stock count" };

const Ctx = createContext<State>({} as State);
const useStaff = () => useContext(Ctx);

export function StaffProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [st, setSt] = useState<Omit<State, "reload">>({ loading: true, me: null, projects: [] });
  const reload = useCallback(async () => {
    if (!session) return;
    const [m, p] = await Promise.all([
      supabase.from("staff_members").select("id,full_name,job_title").eq("user_id", session.user.id).eq("status", "active").maybeSingle(),
      supabase.rpc("staff_projects"),
    ]);
    setSt({ loading: false, me: (m.data as Me) ?? null, projects: (p.data ?? []) as StaffProject[] });
  }, [session]);
  useEffect(() => { reload(); }, [reload]);
  return <Ctx.Provider value={{ ...st, reload }}>{children}</Ctx.Provider>;
}

function Gate({ children }: { children: ReactNode }) {
  const s = useStaff();
  if (s.loading) return <p className="mute">Loading…</p>;
  if (!s.me) return <div className="narrow"><h1>Your staff code is no longer active</h1>
    <p>Ask your Gohit 360 admin for a new code, then sign out and sign in again with it.</p>
    <button onClick={() => supabase.auth.signOut()}>Sign out</button></div>;
  return <>{children}</>;
}

// Upload files to staff-uploads/{project}/{staff}/... and return their paths.
async function uploadAll(pid: string, sid: string, files: Blob[], names: string[] = []) {
  const paths: string[] = [];
  for (const [i, b] of files.entries()) {
    const isJpeg = b.type === "image/jpeg";
    const name = names[i] ? safeName(names[i]) : `photo-${i}.jpg`;
    const path = `${pid}/${sid}/${Date.now()}-${i}-${isJpeg ? name.replace(/\.[^.]+$/, "") + ".jpg" : name}`;
    const up = await supabase.storage.from("staff-uploads").upload(path, b, { contentType: b.type || undefined });
    if (up.error) throw up.error;
    paths.push(path);
  }
  return paths;
}

function PhotoPicker({ photos, setPhotos, label = "Photos (up to 12)" }: { photos: Blob[]; setPhotos: (f: (p: Blob[]) => Blob[]) => void; label?: string }) {
  async function add(files: FileList | null) {
    if (!files) return;
    const small = await Promise.all([...files].map(compressImage));
    setPhotos((p) => [...p, ...small].slice(0, 12));
  }
  return (
    <div>
      <label>{label}<input type="file" accept="image/*" multiple onChange={(e) => { add(e.target.files); e.target.value = ""; }} /></label>
      {photos.length > 0 && <div className="row-btns"><span className="small mute">{photos.length} photo{photos.length === 1 ? "" : "s"} attached</span>
        <button type="button" className="link small" onClick={() => setPhotos(() => [])}>Remove all</button></div>}
    </div>);
}

// ---------- Home ----------
export function StaffHome() {
  const s = useStaff();
  const open = s.projects.find((p) => p.checked_in);
  return (
    <Gate>
      <div className="narrow vendor">
        <h1>Hello, {s.me?.full_name}</h1>
        <p className="mute">{s.me?.job_title ?? "Gohit 360 staff"}</p>
        {open ? <div className="panel"><b className="ok-t">You are checked in at {open.name}.</b>
          <p className="small">When you leave, scan the QR sign at the entrance again to check out.</p><ScanButton checkedIn /></div>
          : s.projects.length > 0 && <div className="panel"><h3>Site check-in</h3>
            <p className="small">When you arrive, scan the QR sign at the site entrance.</p><ScanButton checkedIn={false} /></div>}
        <h2>Projects</h2>
        {s.projects.map((p) => (
          <Link key={p.id} to={`/staff/projects/${p.id}`} className="panel card-link">
            <b>{p.name}</b><span className="small mute">{p.address}</span>
            {p.checked_in && <span><span className="stamp ok">Checked in</span></span>}
          </Link>))}
        {!s.projects.length && <p className="mute">No active projects right now.</p>}
      </div>
    </Gate>);
}

// ---------- Project ----------
type Tab = "report" | "inventory" | "receipt";
type MyEntry = { id: string; at: string; title: string; detail: string };

export function StaffProject() {
  const { id } = useParams();
  const s = useStaff();
  const [tab, setTab] = useState<Tab>("report");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [photos, setPhotos] = useState<Blob[]>([]);
  const [receipt, setReceipt] = useState<File | null>(null);
  const [mine, setMine] = useState<MyEntry[]>([]);
  const p = s.projects.find((x) => x.id === id);

  const loadMine = useCallback(async () => {
    if (!id) return;
    const [r, i, c] = await Promise.all([
      supabase.from("staff_reports").select("id,kind,summary,submitted_at").eq("project_id", id).order("submitted_at", { ascending: false }).limit(10),
      supabase.from("staff_inventory").select("id,movement,item,quantity,unit,recorded_at").eq("project_id", id).order("recorded_at", { ascending: false }).limit(10),
      supabase.from("staff_receipts").select("id,payee,amount,spent_on,submitted_at").eq("project_id", id).order("submitted_at", { ascending: false }).limit(10),
    ]);
    const cur = p?.currency ?? "USD";
    setMine([
      ...(r.data ?? []).map((x) => ({ id: x.id, at: x.submitted_at, title: STAFF_REPORT_KIND[x.kind], detail: x.summary })),
      ...(i.data ?? []).map((x) => ({ id: x.id, at: x.recorded_at, title: `Inventory: ${MOVEMENTS[x.movement]}`, detail: `${Number(x.quantity)} ${x.unit} ${x.item}` })),
      ...(c.data ?? []).map((x) => ({ id: x.id, at: x.submitted_at, title: "Receipt", detail: `${money(x.amount, cur)} to ${x.payee}, ${fmtDate(x.spent_on)}` })),
    ].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15));
  }, [id, p?.currency]);
  useEffect(() => { loadMine(); }, [loadMine]);

  if (s.loading) return <p className="mute">Loading…</p>;
  if (!p || !s.me) return <Gate><div className="narrow"><p className="mute">Project not found or no longer active.</p><Link to="/staff">← Back</Link></div></Gate>;
  const sid = s.me.id;

  async function act(form: HTMLFormElement, fn: () => Promise<void>, ok: string) {
    setBusy(true); setMsg(null);
    try { await fn(); form.reset(); setPhotos([]); setReceipt(null); setMsg({ t: ok }); loadMine(); window.scrollTo(0, 0); }
    catch (e) { setMsg({ t: errText(e), err: true }); }
    setBusy(false);
  }

  const submitReport = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    act(form, async () => {
      let lat: number | null = null, lng: number | null = null;
      try { ({ lat, lng } = await position()); } catch { /* location is optional on reports */ }
      const paths = await uploadAll(p.id, sid, photos);
      const { error } = await supabase.from("staff_reports").insert({
        project_id: p.id, staff_id: sid, kind: f.get("kind"), summary: String(f.get("summary")).trim(),
        findings: String(f.get("findings")).trim() || null, recommendations: String(f.get("recs")).trim() || null,
        photo_paths: paths, lat, lng,
      });
      if (error) throw error;
    }, "Report submitted.");
  };
  const submitInventory = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    act(form, async () => {
      const paths = await uploadAll(p.id, sid, photos);
      const { error } = await supabase.from("staff_inventory").insert({
        project_id: p.id, staff_id: sid, movement: f.get("movement"), item: String(f.get("item")).trim(),
        quantity: Number(String(f.get("qty")).replace(/[^\d.]/g, "")), unit: String(f.get("unit")).trim(),
        note: String(f.get("note")).trim() || null, photo_paths: paths,
      });
      if (error) throw error;
    }, "Inventory entry saved.");
  };
  const submitReceipt = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    if (!receipt) return setMsg({ t: "Attach a photo or PDF of the receipt.", err: true });
    const mismatch = receiptTotalError(f.get("amount"), f.get("total"), p.currency);
    if (mismatch) return setMsg({ t: mismatch, err: true });
    const amount = Number(String(f.get("amount")).replace(/[^\d.]/g, ""));
    act(form, async () => {
      const body = await compressImage(receipt);
      const [path] = await uploadAll(p.id, sid, [body], [receipt.name]);
      const { error } = await supabase.from("staff_receipts").insert({
        project_id: p.id, staff_id: sid, payee: String(f.get("payee")).trim(),
        amount, receipt_amount: amount, spent_on: f.get("date"),
        description: String(f.get("desc")).trim(), receipt_path: path,
      });
      if (error) throw error;
    }, "Receipt uploaded. Gohit 360 admins can see it on the project.");
  };
  const today = new Date().toISOString().slice(0, 10);

  return (
    <Gate>
      <div className="narrow vendor">
        <p><Link to="/staff">← Back</Link></p>
        <h1>{p.name}</h1>
        <p className="mute">{p.address}</p>
        {msg && <div className={`flash ${msg.err ? "err" : ""}`}>{msg.t}</div>}
        <div className="panel"><h3>Site check-in</h3>
          <p className="small">{p.checked_in ? "You're checked in. Scan the QR sign at the entrance again to check out."
            : "When you arrive, scan the QR sign at the site entrance. Scan it again when you leave."}</p>
          <ScanButton checkedIn={p.checked_in} /></div>

        <div className="tabs" role="tablist">
          {([["report", "Inspection / report"], ["inventory", "Inventory"], ["receipt", "Receipt"]] as [Tab, string][]).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? "" : "ghost"}
              onClick={() => { setTab(k); setPhotos([]); setMsg(null); }}>{l}</button>))}
        </div>

        {tab === "report" && (
          <form className="panel stack-form" onSubmit={submitReport}>
            <label>Type of report<select name="kind" defaultValue="initial_inspection">
              {Object.entries(STAFF_REPORT_KIND).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Summary<textarea name="summary" required rows={3} placeholder="Site condition, access, what you checked" /></label>
            <label>Findings and issues<textarea name="findings" rows={3} /></label>
            <label>Recommendations<textarea name="recs" rows={2} /></label>
            <PhotoPicker photos={photos} setPhotos={setPhotos} />
            <button className="big-btn" disabled={busy}>{busy ? "Sending…" : "Submit report"}</button>
          </form>)}

        {tab === "inventory" && (
          <form className="panel stack-form" onSubmit={submitInventory}>
            <label>Entry<select name="movement" defaultValue="received">
              {Object.entries(MOVEMENTS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Item or material<input name="item" required placeholder="Cement (Dangote 42.5R)" /></label>
            <div className="grid-form">
              <label>Quantity<input name="qty" required inputMode="decimal" /></label>
              <label>Unit<input name="unit" required placeholder="bags, m³, pcs" /></label>
            </div>
            <label>Note<input name="note" placeholder="Supplier, waybill number, where it is stored" /></label>
            <PhotoPicker photos={photos} setPhotos={setPhotos} label="Photos (optional)" />
            <button className="big-btn" disabled={busy}>{busy ? "Saving…" : "Save entry"}</button>
          </form>)}

        {tab === "receipt" && (
          <form className="panel stack-form" onSubmit={submitReceipt}>
            <label>Paid to<input name="payee" required /></label>
            <div className="grid-form">
              <label>Amount ({p.currency})<input name="amount" required inputMode="decimal" /></label>
              <label>Date<input name="date" type="date" required max={today} defaultValue={today} /></label>
            </div>
            <label>What it was for<input name="desc" required /></label>
            <label>Total printed on the receipt ({p.currency})<input name="total" required inputMode="decimal" /></label>
            <p className="small mute">The receipt total must be exactly the same as the amount.</p>
            <label>Receipt photo or PDF<input type="file" required accept="image/*,application/pdf" onChange={(e) => setReceipt(e.target.files?.[0] ?? null)} /></label>
            <button className="big-btn" disabled={busy}>{busy ? "Uploading…" : "Upload receipt"}</button>
          </form>)}

        <h2>My recent entries</h2>
        {mine.map((m) => <div key={m.id} className="panel"><b>{m.title}</b> <span className="small mute">{fmtTime(m.at)}</span>
          <div className="small">{m.detail}</div></div>)}
        {!mine.length && <p className="mute small">Nothing submitted on this project yet.</p>}
      </div>
    </Gate>);
}

// ---------- QR scan for staff: /scan opens the camera, /scan?t=<token> is a scanned site sign ----------
export function StaffScan() {
  const [q] = useSearchParams();
  const token = q.get("t") ?? "";
  const s = useStaff();
  if (isSiteToken(token)) return <StaffScanned key={token} token={token} />;
  return <Gate><QrScanner checkedIn={s.projects.some((p) => p.checked_in)} home="/staff" /></Gate>;
}

function StaffScanned({ token }: { token: string }) {
  const s = useStaff();
  const nav = useNavigate();
  const [status, setStatus] = useState<{ project_id: string; project_name: string; checked_in_here: boolean; checked_in_elsewhere: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [photos, setPhotos] = useState<Blob[]>([]);

  const load = useCallback(async () => {
    const { data, error } = await supabase.rpc("staff_scan_status", { p_qr: token });
    if (error) setMsg({ t: errText(error), err: true }); else setStatus(data);
  }, [token]);
  useEffect(() => { if (s.me) load(); }, [load, s.me]);

  async function checkIn() {
    setBusy(true); setMsg(null);
    try {
      const { lat, lng } = await phoneLocation();
      const { error } = await supabase.rpc("staff_check_in", { p_qr: token, lat, lng });
      if (error) throw error;
      await Promise.all([load(), s.reload()]);
      setMsg({ t: "Checked in. Your arrival time and location are recorded. Scan the sign again when you leave." });
    } catch (e) { setMsg({ t: errText(e), err: true }); }
    setBusy(false);
  }
  async function checkOut(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const log = String(new FormData(e.currentTarget).get("log")).trim();
    setBusy(true); setMsg(null);
    try {
      const { lat, lng } = await phoneLocation();
      const paths = await uploadAll(status!.project_id, s.me!.id, photos);
      const { error } = await supabase.rpc("staff_check_out", { p_qr: token, lat, lng, log, photos: paths });
      if (error) throw error;
      await s.reload();
      nav("/staff", { replace: true });
    } catch (err) { setMsg({ t: errText(err), err: true }); }
    setBusy(false);
  }

  return (
    <Gate>
      <div className="narrow vendor">
        {msg && <div className={`flash ${msg.err ? "err" : ""}`}>{msg.t}</div>}
        {status && status.checked_in_elsewhere && (
          <div className="panel"><p>You are still checked in at another site. Scan that site's sign to check out first.</p><ScanButton checkedIn /><Link to="/staff">Go to my projects</Link></div>)}
        {status && !status.checked_in_here && !status.checked_in_elsewhere && (
          <div className="panel stack-form">
            <h1>Check in: {status.project_name}</h1>
            <p>We'll record your arrival time and confirm your location matches the site. Your browser will ask to share your location.</p>
            <button className="big-btn" onClick={checkIn} disabled={busy}>{busy ? "Getting your location…" : "Check in now"}</button>
            <Link to={`/staff/projects/${status.project_id}`}>Submit a report, inventory or receipt instead</Link>
          </div>)}
        {status && status.checked_in_here && (
          <form className="panel stack-form" onSubmit={checkOut}>
            <h1>Check out: {status.project_name}</h1>
            <label>What you did on site today<textarea name="log" required rows={4} /></label>
            <PhotoPicker photos={photos} setPhotos={setPhotos} />
            <p className="small mute">We'll record your phone's location when you check out.</p>
            <button className="big-btn" disabled={busy}>{busy ? "Getting your location…" : "Check out"}</button>
            <Link to={`/staff/projects/${status.project_id}`}>Submit a report, inventory or receipt first</Link>
          </form>)}
      </div>
    </Gate>);
}

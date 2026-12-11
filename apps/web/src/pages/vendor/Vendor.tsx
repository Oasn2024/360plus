import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import SignaturePad, { type SignaturePadHandle } from "../../components/SignaturePad";
import { useAuth } from "../../lib/auth";
import { daysUntil, errText, fmtDate, money, safeName, signedUrl, supabase } from "../../lib/supabase";

// Contractor (vendor) portal: the same steps as the phone app, in any phone or computer browser.

type Stage = "boq_due" | "boq_review" | "contract_to_sign" | "awaiting_mobilization" | "mobilized";
type Doc = { id: string; kind: "certification" | "government_id" | "utility_bill"; name: string; expires_on: string | null; status: string; matches_ids: boolean | null };
type Vendor = { id: string; company: string; trade: string; email: string; status: "invited" | "submitted" | "approved" | "rejected"; review_note: string | null };
type Assignment = {
  id: string; project_id: string; stage: Stage; contract_file_path: string | null; boq_amount: number | null;
  review_note: string | null; contract_signed_at: string | null; mobilization_plan: string | null;
  projects: { id: string; name: string; address: string; value: number; currency: string; timezone: string; status: string };
};
type State = { loading: boolean; vendor: Vendor | null; docs: Doc[]; assignments: Assignment[]; phone: string | null; openVisitProject: string | null; reload: () => Promise<void> };

const HIGH_VALUE = 900000;
const STAGE: Record<Stage, [string, string]> = {
  boq_due: ["BOQ due", ""], boq_review: ["BOQ in review", "warn"], contract_to_sign: ["Contract to sign", "warn"],
  awaiting_mobilization: ["Awaiting mobilization", "warn"], mobilized: ["Mobilized", "ok"],
};
const CERT_NAME: Record<string, string> = {
  electrical: "Electrical licence", hvac: "HVAC installer certificate", civil_construction: "Civil construction licence",
  welding: "Certified welder card", product_supplier: "ISO standard certificate", other: "Trade certificate",
};
const ID_TYPES = ["National ID (NIN)", "International passport", "Driver's licence", "Voter's card"];

const Ctx = createContext<State>({} as State);
const useVendor = () => useContext(Ctx);

export function VendorProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth();
  const [st, setSt] = useState<Omit<State, "reload">>({ loading: true, vendor: null, docs: [], assignments: [], phone: null, openVisitProject: null });

  const reload = useCallback(async () => {
    if (!session) return;
    const uid = session.user.id;
    const [v, p] = await Promise.all([
      supabase.from("vendors").select("id,company,trade,email,status,review_note").eq("user_id", uid).maybeSingle(),
      supabase.from("profiles").select("phone").eq("id", uid).single(),
    ]);
    const vendor = (v.data as Vendor) ?? null;
    let docs: Doc[] = [], assignments: Assignment[] = [], open: string | null = null;
    if (vendor) {
      const [d, a, o] = await Promise.all([
        supabase.from("vendor_documents").select("id,kind,name,expires_on,status,matches_ids").eq("vendor_id", vendor.id).order("created_at"),
        supabase.from("project_vendors")
          .select("id,project_id,stage,contract_file_path,boq_amount,review_note,contract_signed_at,mobilization_plan,projects(id,name,address,value,currency,timezone,status)")
          .eq("vendor_id", vendor.id),
        supabase.from("site_visits").select("project_id").eq("vendor_id", vendor.id).is("check_out_at", null).maybeSingle(),
      ]);
      docs = (d.data ?? []) as Doc[];
      assignments = ((a.data ?? []) as unknown as Assignment[]).filter((x) => x.projects?.status === "active");
      open = o.data?.project_id ?? null;
    }
    setSt({ loading: false, vendor, docs, assignments, phone: p.data?.phone ?? null, openVisitProject: open });
  }, [session]);
  useEffect(() => { reload(); }, [reload]);

  return <Ctx.Provider value={{ ...st, reload }}>{children}</Ctx.Provider>;
}

function Gate({ children }: { children: ReactNode }) {
  const v = useVendor();
  if (v.loading) return <p className="mute">Loading…</p>;
  if (!v.vendor) return <div className="narrow"><h1>No contractor invitation found</h1>
    <p>Ask your Gohit 360 admin to invite this email address, then sign in again.</p></div>;
  return <>{children}</>;
}

// ---------- Home ----------
export function VendorHome() {
  const v = useVendor();
  return (
    <Gate>{v.vendor && (v.vendor.status === "invited" || v.vendor.status === "rejected") ? <Onboarding /> : <Dashboard />}</Gate>
  );
}

function Dashboard() {
  const v = useVendor();
  const vendor = v.vendor!;
  const expired = v.docs.filter((d) => d.status === "approved" && d.expires_on && daysUntil(d.expires_on) < 0);
  const soon = v.docs.filter((d) => d.status === "approved" && d.expires_on && daysUntil(d.expires_on) >= 0 && daysUntil(d.expires_on) <= 30);
  return (
    <div className="narrow vendor">
      <h1>{vendor.company}</h1>
      {vendor.status === "submitted" && <div className="flash">Your profile is with Gohit 360 for approval. Contract documents unlock once you're approved.</div>}
      {expired.map((d) => <div key={d.id} className="flash err">{d.name} expired {fmtDate(d.expires_on)}. Upload a valid replacement in My documents. Site check-in is blocked until it's approved.</div>)}
      {soon.map((d) => <div key={d.id} className="flash">{d.name} expires in {daysUntil(d.expires_on!)} days. Upload the renewal in My documents.</div>)}
      {v.openVisitProject && <div className="panel"><b className="ok-t">You are checked in on site.</b>
        <p className="small">When you leave, scan the QR sign at the entrance again with your phone camera to check out.</p></div>}

      <h2>Projects</h2>
      {v.assignments.map((a) => {
        const [label, tone] = vendor.status === "approved" ? STAGE[a.stage] : ["Waiting for approval", ""];
        return (
          <Link key={a.id} to={`/vendor/projects/${a.id}`} className="panel card-link">
            <b>{a.projects.name}</b><span className="small mute">{a.projects.address}</span>
            <span><span className={`stamp ${tone}`}>{label}</span></span>
          </Link>);
      })}
      {!v.assignments.length && <p className="mute">No active projects yet.</p>}
      {v.assignments.some((a) => a.stage === "mobilized") && !v.openVisitProject &&
        <p className="small mute">To check in on site, scan the QR sign at the entrance with your phone camera.</p>}
      <p><Link to="/vendor/documents">My documents</Link></p>
    </div>
  );
}

// ---------- Onboarding ----------
function Step({ n, title, done, summary, children }: { n: number; title: string; done: boolean; summary?: string; children?: ReactNode }) {
  return (
    <div className={`panel step ${done ? "done" : ""}`}>
      <div className="titlebar"><h3>{n}. {title}</h3>{done && <span className="stamp ok">Done</span>}</div>
      {done ? (summary ? <p className="small mute">{summary}</p> : null) : children}
    </div>);
}

function Onboarding() {
  const v = useVendor();
  const { session } = useAuth();
  const vendor = v.vendor!;
  const [phone, setPhone] = useState(v.phone ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const valid = (k: string) => v.docs.filter((d) => d.kind === k && d.status !== "rejected" && (!d.expires_on || daysUntil(d.expires_on) >= 0));
  const certs = valid("certification"), ids = valid("government_id");
  const needsBill = v.assignments.some((a) => a.projects.value >= HIGH_VALUE);
  const bill = v.docs.some((d) => d.kind === "utility_bill" && d.status !== "rejected" && d.matches_ids);
  const steps = [!!v.phone, true, certs.length > 0, ids.length >= 2, !needsBill || bill];

  async function savePhone(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg(null);
    const { error } = await supabase.rpc("set_my_phone", { p_phone: phone });
    setBusy(false);
    if (error) setMsg(errText(error)); else v.reload();
  }
  async function submit() {
    setBusy(true); setMsg(null);
    const { error } = await supabase.rpc("submit_vendor_profile");
    setBusy(false);
    if (error) setMsg(errText(error)); else { window.scrollTo(0, 0); v.reload(); }
  }

  return (
    <div className="narrow vendor">
      <h1>Welcome, {vendor.company}</h1>
      <p className="mute">{steps.filter(Boolean).length} of {steps.length} steps done. Complete each step, then submit your profile to Gohit 360 for approval. You can stop and come back any time.</p>
      {vendor.status === "rejected" && vendor.review_note && <div className="flash err">Returned by Gohit 360: {vendor.review_note}</div>}

      <Step n={1} title="Mobile number" done={!!v.phone} summary={v.phone ?? ""}>
        <form className="inline-form" onSubmit={savePhone}>
          <label>Mobile number with country code<input type="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+234 803 555 0142" autoComplete="tel" /></label>
          <button disabled={busy}>Save</button>
        </form>
      </Step>
      <Step n={2} title="Email" done summary={`${session?.user.email} confirmed when you signed in`} />
      <Step n={3} title="Trade certification" done={certs.length > 0} summary={certs.map((d) => d.name).join(", ")}>
        <DocUpload vendorId={vendor.id} kind="certification" defaultName={CERT_NAME[vendor.trade]} onDone={v.reload} />
      </Step>
      <Step n={4} title="Two government IDs" done={ids.length >= 2} summary={ids.map((d) => d.name).join(", ")}>
        <p className="small">{ids.length} of 2 uploaded</p>
        <DocUpload key={ids.length} vendorId={vendor.id} kind="government_id" onDone={v.reload} />
      </Step>
      {needsBill && (
        <Step n={5} title="Utility bill" done={bill} summary="Uploaded">
          <p className="small">Needed for larger projects. It must show the same name and address as your IDs.</p>
          <DocUpload vendorId={vendor.id} kind="utility_bill" onDone={v.reload} />
        </Step>)}

      <button className="big-btn" onClick={submit} disabled={busy || !steps.every(Boolean)}>Submit for approval</button>
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}

// Shrink phone photos before upload (about 200-300 KB each) to stay within free storage.
async function compressImage(f: File): Promise<Blob> {
  if (!/^image\/(jpeg|png|webp)$/.test(f.type)) return f;
  const bmp = await createImageBitmap(f);
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob((b) => r(b ?? f), "image/jpeg", 0.7));
}

function DocUpload({ vendorId, kind, defaultName, onDone }: { vendorId: string; kind: Doc["kind"]; defaultName?: string; onDone: () => void }) {
  const [name, setName] = useState(defaultName ?? (kind === "government_id" ? ID_TYPES[0] : kind === "utility_bill" ? "Utility bill" : ""));
  const [expiry, setExpiry] = useState("");
  const [matches, setMatches] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const needsExpiry = kind !== "utility_bill";
  const today = new Date().toISOString().slice(0, 10);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true); setMsg(null);
    try {
      const body = await compressImage(file);
      const isJpeg = body !== file;
      const ext = isJpeg ? "jpg" : (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
      const path = `${vendorId}/${kind}-${Date.now()}.${ext}`;
      const up = await supabase.storage.from("vendor-docs").upload(path, body, { contentType: isJpeg ? "image/jpeg" : file.type || undefined });
      if (up.error) throw up.error;
      const { error } = await supabase.from("vendor_documents").insert({
        vendor_id: vendorId, kind, name: name.trim(), file_path: path,
        expires_on: needsExpiry ? expiry : null, matches_ids: kind === "utility_bill" ? matches : null,
      });
      if (error) throw error;
      setFile(null); setExpiry(""); onDone();
    } catch (err) { setMsg(errText(err)); }
    setBusy(false);
  }

  return (
    <form className="stack-form" onSubmit={save}>
      {kind === "government_id" ? (
        <label>Type of ID<select value={name} onChange={(e) => setName(e.target.value)}>{ID_TYPES.map((t) => <option key={t}>{t}</option>)}</select></label>
      ) : <label>Document name<input required value={name} onChange={(e) => setName(e.target.value)} /></label>}
      {needsExpiry && <label>Expiry date<input type="date" required min={today} value={expiry} onChange={(e) => setExpiry(e.target.value)} /></label>}
      {kind === "utility_bill" && <label className="chk"><input type="checkbox" checked={matches} onChange={(e) => setMatches(e.target.checked)} />Name and address match my government IDs</label>}
      <label>Photo or PDF of the document
        <input type="file" required accept="image/*,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      <button disabled={busy || !file || (kind === "utility_bill" && !matches)}>{busy ? "Uploading…" : "Upload"}</button>
      {msg && <p className="error">{msg}</p>}
    </form>);
}

// ---------- Documents ----------
export function VendorDocuments() {
  const v = useVendor();
  const [kind, setKind] = useState<Doc["kind"]>("certification");
  return (
    <Gate>{v.vendor && (
      <div className="narrow vendor">
        <p><Link to="/vendor">← Back</Link></p>
        <h1>My documents</h1>
        {v.docs.map((d) => {
          const n = d.expires_on ? daysUntil(d.expires_on) : null;
          return (
            <div key={d.id} className="panel">
              <b>{d.name}</b>
              <div className="small mute">{d.kind.replace("_", " ")} · {d.expires_on ? `expires ${fmtDate(d.expires_on)}` : "no expiry"} · {d.status}</div>
              {n !== null && <span className={`stamp ${n < 0 ? "bad" : n <= 30 ? "warn" : "ok"}`}>{n < 0 ? "Expired" : n <= 30 ? `${n} days left` : "Valid"}</span>}
            </div>);
        })}
        {!v.docs.length && <p className="mute">Nothing uploaded yet.</p>}
        <h2>Upload a new or renewed document</h2>
        <p className="small mute">Renewals go to Gohit 360 for approval. You'll get reminders 30, 14 and 7 days before anything expires.</p>
        <label>Document type<select value={kind} onChange={(e) => setKind(e.target.value as Doc["kind"])}>
          <option value="certification">Certification</option><option value="government_id">Government ID</option><option value="utility_bill">Utility bill</option>
        </select></label>
        <div className="panel"><DocUpload key={kind} vendorId={v.vendor.id} kind={kind} onDone={v.reload} /></div>
      </div>)}
    </Gate>);
}

// ---------- Project ----------
export function VendorProject() {
  const { id } = useParams();
  const v = useVendor();
  const { session } = useAuth();
  const pad = useRef<SignaturePadHandle>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const a = v.assignments.find((x) => x.id === id);

  async function act(fn: () => Promise<void>, ok: string) {
    setBusy(true); setMsg(null);
    try { await fn(); await v.reload(); setMsg({ t: ok }); window.scrollTo(0, 0); } catch (e) { setMsg({ t: errText(e), err: true }); }
    setBusy(false);
  }

  if (v.loading) return <p className="mute">Loading…</p>;
  if (!a || !v.vendor) return <div className="narrow"><p className="mute">Project not found.</p><Link to="/vendor">← Back</Link></div>;
  const p = a.projects, approved = v.vendor.status === "approved";

  async function openContract() {
    const u = await signedUrl("contracts", a!.contract_file_path!);
    if (u) window.open(u, "_blank", "noopener"); else setMsg({ t: "Could not open the contract documents", err: true });
  }
  const submitBoq = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget), file = f.get("file") as File | null;
    const amount = Number(String(f.get("amount")).replace(/[^\d.]/g, ""));
    act(async () => {
      let path: string | null = null;
      if (file && file.size) {
        path = `${p.id}/${a.id}/boq-${Date.now()}-${safeName(file.name)}`;
        const up = await supabase.storage.from("contracts").upload(path, file);
        if (up.error) throw up.error;
      }
      const { error } = await supabase.rpc("submit_boq", { assignment: a.id, amount, file_path: path });
      if (error) throw error;
    }, "BOQ submitted. Gohit 360 will review it.");
  };
  const signContract = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const signer = String(new FormData(e.currentTarget).get("signer")).trim();
    if (pad.current?.isEmpty()) return setMsg({ t: "Draw your signature first.", err: true });
    act(async () => {
      const blob = await pad.current!.toBlob();
      const path = `${session!.user.id}/contract-${a.id}-${Date.now()}.png`;
      const up = await supabase.storage.from("signatures").upload(path, blob!, { contentType: "image/png" });
      if (up.error) throw up.error;
      const { error } = await supabase.rpc("sign_contract", { assignment: a.id, p_signer: signer, p_signature_path: path });
      if (error) throw error;
    }, "Contract signed. Gohit 360 will send your mobilization plan next.");
  };
  const submitWeekly = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget, f = new FormData(form);
    act(async () => {
      const { data: week, error: wErr } = await supabase.rpc("current_week_ending", { pid: p.id });
      if (wErr) throw wErr;
      const { error } = await supabase.from("weekly_reports").insert({
        project_id: p.id, vendor_id: v.vendor!.id, week_ending: week,
        percent_complete: Math.min(100, Math.max(0, Number(f.get("pct")))),
        work_done: String(f.get("done")).trim(), issues: String(f.get("issues")).trim() || null, next_week: String(f.get("next")).trim() || null,
      });
      if (error) throw error.code === "23505" ? new Error("You already sent this week's report.") : error;
      form.reset();
    }, "Weekly report submitted.");
  };

  return (
    <div className="narrow vendor">
      <p><Link to="/vendor">← Back</Link></p>
      <h1>{p.name}</h1>
      <p className="mute">{p.address}</p>
      {msg && <div className={`flash ${msg.err ? "err" : ""}`}>{msg.t}</div>}
      {!approved && <div className="flash">Contract documents unlock after Gohit 360 approves your profile.</div>}

      {approved && <div className="panel"><h3>Contract documents</h3>
        {a.contract_file_path ? <button className="ghost" onClick={openContract}>Open contract documents</button> : <p className="small mute">Gohit 360 hasn't uploaded them yet.</p>}
      </div>}

      {approved && a.stage === "boq_due" && (
        <form className="panel stack-form" onSubmit={submitBoq}>
          <h3>Submit your BOQ (bill of quantities)</h3>
          {a.review_note && <div className="flash err">Returned: {a.review_note}</div>}
          <label>BOQ total ({p.currency})<input name="amount" required inputMode="decimal" /></label>
          <label>BOQ file (PDF, Excel or photo)<input name="file" type="file" accept="application/pdf,.xlsx,.xls,.csv,image/*" /></label>
          <button disabled={busy}>Submit BOQ</button>
        </form>)}
      {a.stage === "boq_review" && <div className="flash">Your BOQ of {money(a.boq_amount ?? 0, p.currency)} is with Gohit 360 for approval.</div>}

      {a.stage === "contract_to_sign" && (
        <form className="panel stack-form" onSubmit={signContract}>
          <h3>Sign contract</h3>
          <p className="small">BOQ approved: {money(a.boq_amount ?? 0, p.currency)}. Read the contract documents above, then sign.</p>
          <label>Full name<input name="signer" required autoComplete="name" /></label>
          <div><span className="small">Signature (draw with your finger or mouse)</span><SignaturePad ref={pad} /></div>
          <div className="row-btns"><button type="button" className="ghost" onClick={() => pad.current?.clear()}>Clear</button><button disabled={busy}>Sign contract</button></div>
        </form>)}
      {a.stage === "awaiting_mobilization" && <div className="flash">Contract signed {fmtDate(a.contract_signed_at)}. Gohit 360 will send your mobilization plan.</div>}

      {a.stage === "mobilized" && (<>
        <div className="panel"><h3>Mobilization plan</h3><p style={{ whiteSpace: "pre-wrap" }}>{a.mobilization_plan}</p></div>
        <div className="panel"><h3>Site check-in</h3>
          <p className="small">{v.openVisitProject === p.id ? "You're checked in. Scan the QR sign at the entrance again with your phone camera to check out." :
            "When you arrive, scan the QR sign at the site entrance with your phone camera. Scan it again when you leave."}</p></div>
        <form className="panel stack-form" onSubmit={submitWeekly}>
          <h3>Weekly progress report</h3>
          <p className="small mute">Due Friday 7 pm ({p.timezone} time).</p>
          <label>Percent complete (0-100)<input name="pct" type="number" min={0} max={100} required /></label>
          <label>Work done this week<textarea name="done" required rows={3} /></label>
          <label>Issues or delays<input name="issues" /></label>
          <label>Plan for next week<input name="next" /></label>
          <button disabled={busy}>Submit report</button>
        </form>
      </>)}
    </div>);
}

// ---------- QR scan landing: /scan?t=<token> ----------
function position(): Promise<{ lat: number; lng: number }> {
  return new Promise((ok, fail) => {
    if (!navigator.geolocation) return fail(new Error("This browser can't share your location."));
    navigator.geolocation.getCurrentPosition(
      (p) => ok({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => fail(new Error("Allow location access so we can confirm you're at the site, then try again.")),
      { enableHighAccuracy: true, timeout: 20000 });
  });
}

export function VendorScan() {
  const [q] = useSearchParams();
  const token = q.get("t") ?? "";
  const v = useVendor();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ t: string; err?: boolean } | null>(null);
  const [photos, setPhotos] = useState<Blob[]>([]);

  if (v.loading) return <p className="mute">Loading…</p>;
  if (!/^[0-9a-f-]{36}$/i.test(token)) return <div className="narrow"><p>This QR link is incomplete. Scan the site sign again.</p></div>;
  const checkingOut = !!v.openVisitProject;

  async function checkIn() {
    setBusy(true); setMsg(null);
    try {
      const { lat, lng } = await position();
      const { error } = await supabase.rpc("check_in", { p_qr: token, lat, lng });
      if (error) throw error;
      await v.reload();
      setMsg({ t: "Checked in. Your arrival time and location are recorded. Scan the sign again when you leave." });
    } catch (e) { setMsg({ t: errText(e), err: true }); }
    setBusy(false);
  }
  async function addPhotos(files: FileList | null) {
    if (!files) return;
    const small = await Promise.all([...files].map(compressImage));
    setPhotos((p) => [...p, ...small].slice(0, 8));
  }
  async function checkOut(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const log = String(new FormData(e.currentTarget).get("log")).trim();
    setBusy(true); setMsg(null);
    try {
      const pid = v.openVisitProject!, vid = v.vendor!.id, paths: string[] = [];
      for (const [i, b] of photos.entries()) {
        const path = `${pid}/${vid}/${Date.now()}-${i}.jpg`;
        const up = await supabase.storage.from("site-photos").upload(path, b, { contentType: "image/jpeg" });
        if (up.error) throw up.error;
        paths.push(path);
      }
      let lat: number | null = null, lng: number | null = null;
      try { ({ lat, lng } = await position()); } catch { /* location is optional at check-out */ }
      const { error } = await supabase.rpc("check_out", { p_qr: token, lat, lng, log, photos: paths });
      if (error) throw error;
      await v.reload();
      nav("/vendor", { replace: true });
    } catch (err) { setMsg({ t: errText(err), err: true }); }
    setBusy(false);
  }

  return (
    <Gate>
      <div className="narrow vendor">
        {msg && <div className={`flash ${msg.err ? "err" : ""}`}>{msg.t}</div>}
        {!checkingOut ? (
          <div className="panel stack-form">
            <h1>Check in on site</h1>
            <p>We'll record your arrival time and confirm your location matches the site. Your browser will ask to share your location.</p>
            <button className="big-btn" onClick={checkIn} disabled={busy}>{busy ? "Recording…" : "Check in now"}</button>
            <Link to="/vendor">Go to my projects</Link>
          </div>
        ) : (
          <form className="panel stack-form" onSubmit={checkOut}>
            <h1>Check out</h1>
            <label>Work done and materials delivered today<textarea name="log" required rows={4} /></label>
            <label>Site photos (up to 8)<input type="file" accept="image/*" multiple onChange={(e) => addPhotos(e.target.files)} /></label>
            <p className="small mute">{photos.length} photo{photos.length === 1 ? "" : "s"} attached</p>
            <button className="big-btn" disabled={busy}>{busy ? "Sending…" : "Check out"}</button>
          </form>
        )}
      </div>
    </Gate>);
}

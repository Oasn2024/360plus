import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { errText, qrPayload, supabase, type Project } from "../lib/supabase";

// The printable site sign. The token is fetched by an Admin-only function and never stored in the browser.
export default function QrSign({ project, canManage }: { project: Project; canManage: boolean }) {
  const [img, setImg] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const { data, error } = await supabase.rpc("project_qr_token", { pid: project.id });
    if (error || !data) return setMsg(errText(error ?? "No QR token"));
    setImg(await QRCode.toDataURL(qrPayload(data as string), { errorCorrectionLevel: "M", margin: 1, width: 600 }));
  }
  useEffect(() => { load(); }, [project.id]);

  async function downloadPdf() {
    if (!img) return;
    const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([595.28, 841.89]); // A4
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const png = await pdf.embedPng(img);
    const W = page.getWidth();
    page.drawRectangle({ x: 40, y: 40, width: W - 80, height: 761.89, borderColor: rgb(0.09, 0.08, 0.07), borderWidth: 6 });
    page.drawRectangle({ x: 70, y: 720, width: W - 140, height: 50, color: rgb(0.78, 0.22, 0.12) });
    const head = "SCAN ON ARRIVAL AND EXIT";
    page.drawText(head, { x: (W - bold.widthOfTextAtSize(head, 24)) / 2, y: 737, size: 24, font: bold, color: rgb(1, 1, 1) });
    page.drawImage(png, { x: (W - 400) / 2, y: 290, width: 400, height: 400 });
    const fit = (t: string, size: number, f = font) => { let s = size; while (f.widthOfTextAtSize(t, s) > W - 140 && s > 10) s--; return s; };
    const ns = fit(project.name, 28, bold);
    page.drawText(project.name, { x: (W - bold.widthOfTextAtSize(project.name, ns)) / 2, y: 240, size: ns, font: bold });
    const as = fit(project.address, 16);
    page.drawText(project.address, { x: (W - font.widthOfTextAtSize(project.address, as)) / 2, y: 210, size: as, font });
    const foot = "Contractors: scan this code with your phone camera to check in on arrival and check out when leaving.";
    page.drawText(foot, { x: (W - font.widthOfTextAtSize(foot, 11)) / 2, y: 120, size: 11, font, color: rgb(0.35, 0.33, 0.3) });
    const bytes = await pdf.save();
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    const a = document.createElement("a");
    a.href = url; a.download = `${project.name.replace(/[^\w\- ]+/g, "")} - site QR.pdf`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function regenerate() {
    if (!confirm("Replace this QR code? The old printed sign will stop working.")) return;
    const { error } = await supabase.rpc("regenerate_qr", { pid: project.id });
    if (error) return setMsg(errText(error));
    load();
  }

  return (
    <div>
      <div className="sign">
        <span className="tag">SCAN ON ARRIVAL AND EXIT</span>
        {img ? <img src={img} alt={`Site QR code for ${project.name}`} /> : <div className="qr-empty" />}
        <strong>{project.name}</strong>
        <span className="small">{project.address}</span>
      </div>
      {project.status === "active" ? (
        <div className="row-btns">
          <button onClick={downloadPdf} disabled={!img}>Download print PDF</button>
          {canManage && <button className="ghost" onClick={regenerate}>Replace code</button>}
        </div>
      ) : <p className="small mute">QR deactivated: project {project.status}.</p>}
      {msg && <p className="error">{msg}</p>}
    </div>
  );
}

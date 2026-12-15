// Contractor agreements generated from a template. The Admin edits the terms, the browser builds the PDF,
// and the contractor reads and signs it on the website. A signed copy (terms + signature) can be rebuilt
// at any time from what is stored in the database.

export type ContractInfo = {
  project: { name: string; address: string; client_name: string; currency: string; work_order_ref?: string | null };
  company: string; trade: string; boq_amount: number | null;
};

const fmt = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
const amount = (v: number, c: string) =>
  new Intl.NumberFormat("en-US", { style: "currency", currency: c, currencyDisplay: "code", maximumFractionDigits: 2 }).format(v);

export function contractTemplate(c: ContractInfo): string {
  const price = c.boq_amount != null ? amount(c.boq_amount, c.project.currency) : `the amount in the BOQ approved by Gohit 360`;
  return [
    `CONTRACTOR AGREEMENT`,
    ``,
    `This agreement is between Gohit 360 ("the Company") and ${c.company} ("the Contractor") for ${c.trade} works on the project "${c.project.name}" at ${c.project.address}, for the client ${c.project.client_name}${c.project.work_order_ref ? ` (work order ${c.project.work_order_ref})` : ""}.`,
    ``,
    `1. Scope of work`,
    `The Contractor will carry out the ${c.trade} works described in its approved bill of quantities (BOQ) and any drawings and specifications issued by the Company.`,
    ``,
    `2. Contract price`,
    `The contract price is ${price}, covering all labour, materials, tools and transport unless the Company agrees otherwise in writing. Variations must be approved in writing before the work is done.`,
    ``,
    `3. Payment`,
    `The Company pays against completed work at the stages it sets, after inspection. Payments are recorded in 360+ and approved by the Company.`,
    ``,
    `4. Schedule and mobilization`,
    `The Contractor mobilizes only after the Company issues a mobilization plan, and keeps to the schedule in that plan.`,
    ``,
    `5. Site rules`,
    `Everyone from the Contractor checks in and out on site by scanning the project QR sign, follows all safety rules, wears protective equipment, and submits a weekly progress report every Friday by 7 pm.`,
    ``,
    `6. Documents`,
    `The Contractor keeps its trade certification and identity documents valid. Site access is blocked while a required document is expired.`,
    ``,
    `7. Quality and defects`,
    `Work must meet the specifications and applicable standards. The Contractor corrects defects found during the work and for 6 months after completion at its own cost.`,
    ``,
    `8. Termination`,
    `The Company may end this agreement or remove the Contractor from the project for poor performance, safety breaches, or breach of this agreement, paying only for work properly completed.`,
    ``,
    `9. Confidentiality`,
    `The Contractor keeps project and client information confidential.`,
    ``,
    `By signing, the Contractor accepts these terms.`,
  ].join("\n");
}

export async function buildContractPdf(c: ContractInfo, terms: string,
  signed?: { name: string; at: string; png: ArrayBuffer | null }): Promise<Blob> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(`Contractor agreement - ${c.company} - ${c.project.name}`);
  pdf.setAuthor("Gohit 360");
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const ink = rgb(0.09, 0.08, 0.07), mute = rgb(0.4, 0.4, 0.4), accent = rgb(0.78, 0.22, 0.12);
  const W = 595.28, H = 841.89, M = 50, maxW = W - 2 * M;
  let page = pdf.addPage([W, H]);
  let y = H - M;
  const safe = (t: string) => t.replace(/[  ]/g, " ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-").replace(/[^\x20-\x7E\n]/g, "?");
  function line(t: string, f = font, size = 10.5, color = ink) {
    const words = safe(t).split(/\s+/);
    let cur = "";
    const flush = () => {
      if (y < M + size) { page = pdf.addPage([W, H]); y = H - M; }
      page.drawText(cur, { x: M, y: y - size, size, font: f, color });
      y -= size + 5;
    };
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) > maxW && cur) { flush(); cur = w; } else cur = next;
    }
    flush();
  }

  page.drawRectangle({ x: 0, y: H - 8, width: W, height: 8, color: accent });
  line("GOHIT 360", bold, 10, accent);
  y -= 4;
  for (const para of terms.split("\n")) {
    if (!para.trim()) { y -= 6; continue; }
    const heading = /^(\d+\.\s|[A-Z][A-Z ]{6,}$)/.test(para.trim());
    line(para.trim(), heading ? bold : font, para.trim() === "CONTRACTOR AGREEMENT" ? 18 : heading ? 11.5 : 10.5);
  }

  y -= 24;
  if (y < M + 140) { page = pdf.addPage([W, H]); y = H - M; }
  line("Signed for the Contractor", bold, 11);
  if (signed) {
    if (signed.png) {
      const img = await pdf.embedPng(signed.png);
      const h = 60, w = Math.min(220, (img.width / img.height) * h);
      page.drawImage(img, { x: M, y: y - h, width: w, height: h });
      y -= h + 6;
    }
    line(`${signed.name}, ${c.company}`);
    line(`Signed electronically on 360+ on ${fmt(new Date(signed.at))}`, font, 9, mute);
  } else {
    y -= 40;
    page.drawLine({ start: { x: M, y }, end: { x: M + 240, y }, thickness: 0.7, color: mute });
    y -= 6;
    line("To be signed electronically by the Contractor on 360+", font, 9, mute);
  }
  y -= 10;
  line(`Generated by 360+ for Gohit 360 on ${fmt(new Date())}.`, font, 8.5, mute);

  const bytes = await pdf.save();
  return new Blob([bytes as BlobPart], { type: "application/pdf" });
}

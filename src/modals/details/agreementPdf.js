/*
 * The loan agreement LAS offers the customer at the checker's Approve (human, 2026-11-17), laid out as
 * the DSA app's partner agreement letter (human, 2026-11-18: DSA-APP engine/agreement.py) but signed
 * by the Borrower alone: no countersignature ("we dont need the counter agreement"). The Lender's
 * sanction is its acceptance (the Execution clause).
 *
 *   header band, title, "Reference … | Version … | Dated … at …", the parties, the Term, the numbered
 *   clauses of config/sanction-agreement-template.json (bold title, then the body), the Borrower's
 *   signature block with an EMPTY signing area, then Schedule 1 (the pledged securities) and Schedule 2
 *   (the fees) each on a page of its own, and on every page "Reference | title | Borrower … Page x of y".
 *
 * The signing area is reported as `signatureBlock` { page, x, y, width, height } in PDF points with the
 * origin bottom-left, as the DSA app reports it to DSA-SSP: the portal stamps the customer's signature
 * exactly there and adds its certificate page; nothing else on the page moves.
 *
 * Placeholders are {{name}}; one the values do not have is refused, never printed blank (a gap in a
 * clause is a defect in a legal document). The clause text is a DRAFT until the legal team approves it.
 *
 * Pure: no browser and no SAP.
 *   agreementValues(p, { template, today, version, fees, customer }) → values
 *   agreementPdf(template, values) → { bytes, signatureBlock, pageCount }
 */
import { A4, clip, pdfDocument, textWidth } from "../../utils/pdf.js";
import { amount } from "./sanctionMemo.js";

const W = A4.width,
  H = A4.height,
  L = 50,
  R = W - 50;
const SIZE = 9.5,
  LEADING = 13.6,
  BOTTOM = H - 80; // nothing but the footer below this (top-based)
const SIGN_BOX_W = 200,
  SIGN_BOX_H = 70,
  SIGN_BLOCK_H = 190;
const BAND = [0.93, 0.95, 0.98];

const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/* "2026-11-18" → "18 Nov 2026", as the DSA letter dates. */
export const longDay = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || "") ? `${iso.slice(8, 10)} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}` : "");
function monthsBetween(a, b) {
  if (!a || !b) return null;
  const [y1, m1, d1] = a.split("-").map(Number),
    [y2, m2, d2] = b.split("-").map(Number);
  return Math.max(1, (y2 - y1) * 12 + (m2 - m1) + (d2 >= d1 ? 0 : -1) + 1);
}

/* "AGR/LAS/1000/10000123/V1": the agreement's reference, printed on every page. */
export const agreementReference = (companyCode, srNo, version) => `AGR/LAS/${companyCode}/${unpad(srNo)}/V${Number(version) || 1}`;
export const agreementFileName = (v) => `Loan_Agreement_${v.companyCode}_${v.requestNo}_v${v.version}.pdf`;

/* The application `p` (applicationFromSap) → everything the letter prints. */
export function agreementValues(p, { template, today = "", version = 1, fees = [], customer = {} } = {}) {
  const t = template?.terms || {},
    c = template?.company || {};
  const months = monthsBetween(p.startDate, p.endDate);
  return {
    templateVersion: template?.version || "",
    title: template?.title || "Loan Against Securities Agreement",
    place: template?.place || "",
    company: { name: c.name || "", address: c.address || "" },
    version: Number(version) || 1,
    reference: agreementReference(p.companyCode, p.sapSrNo, version),
    agreementDate: longDay(today),
    companyCode: p.companyCode || "",
    requestNo: unpad(p.sapSrNo),
    borrower: {
      name: p.partnerDesc || customer.name || "",
      customerNo: unpad(p.partner),
      address: [customer.address, customer.city, customer.state, customer.postalCode].filter(Boolean).join(", "),
      gstin: customer.gstin || "",
    },
    startDate: longDay(p.startDate),
    endDate: longDay(p.endDate),
    tenureText: months ? `${months} month${months === 1 ? "" : "s"}` : "",
    collateral: (p.collateralLines || []).map((l) => ({ security: l.name || l.securityClass || "", isin: l.isin || "", quantity: l.quantity ?? null, value: l.value ?? null })),
    fees: (fees || []).map((f) => ({ name: f.description || f.flowTypeName || f.flowType || "Fee", amount: f.amount ?? null })),
    // The clauses' placeholders.
    fields: {
      currency: p.currency || "INR",
      sanction_amount: amount(p.sanction ?? p.requested),
      request_no: unpad(p.sapSrNo),
      company_code: p.companyCode || "",
      start_date: longDay(p.startDate),
      end_date: longDay(p.endDate),
      tenure_text: months ? `${months} month${months === 1 ? "" : "s"}` : "the term of the Facility",
      penal_interest: p.penalCharges === null || p.penalCharges === undefined || p.penalCharges === "" ? "the rate in the sanction" : `${p.penalCharges}%`,
      borrower_name: p.partnerDesc || customer.name || "",
      borrower_email: customer.email || "the e-mail address registered with the Lender",
      lender_name: c.name || "",
      lender_notice_email: c.noticeEmail || "",
      notice_days: t.noticeDays ?? 7,
      margin_call_days: t.marginCallDays ?? 3,
      arbitration_city: t.arbitrationCity || "",
      jurisdiction_city: t.jurisdictionCity || "",
    },
  };
}

/* A clause with its placeholders filled; an unknown one is refused. */
export function fillClause(body, fields) {
  return String(body).replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (!(key in fields) || fields[key] === undefined || fields[key] === null || fields[key] === "")
      throw new Error(`The agreement template names a field the agreement has no value for: {{${key}}}`);
    return String(fields[key]);
  });
}

/* [[text, font]] runs → lines of words, each word with its font, broken to `measure`. */
function wrapRuns(runs, measure, size = SIZE) {
  const words = runs.flatMap(([t, font]) => String(t).split(/\s+/).filter(Boolean).map((w) => [w, font]));
  const lines = [];
  let line = [],
    used = 0;
  for (const [w, font] of words) {
    const ww = textWidth(w, font, size),
      gap = line.length ? textWidth(" ", font, size) : 0;
    if (line.length && used + gap + ww > measure) {
      lines.push(line);
      line = [];
      used = 0;
    }
    line.push([w, font]);
    used += (line.length > 1 ? gap : 0) + ww;
  }
  if (line.length) lines.push(line);
  return lines;
}

/* One pass of the layout; `total` pages known on the second pass (for "Page x of y"). */
function layout(template, v, total) {
  const doc = pdfDocument();
  let page = 0,
    y = 0;
  let signatureBlock = null;
  const header = () => {
    doc.rect(0, 0, W, 34, BAND);
    doc.text(L, 22, page === 1 ? "LAS CENTRAL - LOAN AGREEMENT" : v.title.toUpperCase(), { font: "F2", size: 8.5 });
  };
  const footer = () => {
    doc.line(L, H - 62, R, H - 62);
    doc.text(L, H - 48, clip(`${v.reference}  |  ${v.title}  |  ${v.borrower.name}`, R - L - 80, "F1", 7.5), { size: 7.5 });
    doc.text(R, H - 48, `Page ${page} of ${total || "?"}`, { size: 7.5, align: "right" });
  };
  const newPage = () => {
    doc.page();
    page += 1;
    header();
    footer();
    y = 64;
  };
  const need = (h) => {
    if (y + h > BOTTOM) newPage();
  };
  const paragraph = (runs, { indent = 0, after = 7, keep = 2 } = {}) => {
    const lines = wrapRuns(runs, R - L - indent);
    need(LEADING * Math.min(keep, lines.length));
    for (const line of lines) {
      need(LEADING);
      let x = L + indent;
      for (const [w, font] of line) {
        doc.text(x, y, w, { font, size: SIZE });
        x += textWidth(`${w} `, font, SIZE);
      }
      y += LEADING;
    }
    y += after;
  };

  // The first page: title, reference line, the parties, the term.
  newPage();
  doc.text(L, y, v.title, { font: "F2", size: 18 });
  y += 15;
  doc.text(L, y, clip(`Reference ${v.reference}  |  Version ${v.templateVersion}  |  Dated ${v.agreementDate}${v.place ? ` at ${v.place}` : ""}`, R - L, "F1", 9), { size: 9 });
  y += 14;
  doc.line(L, y, R, y);
  y += 20;
  paragraph([["This agreement is made between:", "F1"]], { after: 5 });
  paragraph([[`${v.company.name},`, "F2"], [`having its registered office at ${v.company.address} (the "Lender");`, "F1"]], { indent: 14 });
  paragraph([["and", "F1"]], { after: 5 });
  const identity = [`Customer No. ${v.borrower.customerNo}`, v.borrower.gstin && `GSTIN ${v.borrower.gstin}`].filter(Boolean).join(", ");
  paragraph([[`${v.borrower.name},`, "F2"], [`${identity}${v.borrower.address ? `, of ${v.borrower.address}` : ""} (the "Borrower").`, "F1"]], { indent: 14 });
  paragraph([["Term. ", "F2"], [`${v.startDate} to ${v.endDate}${v.tenureText ? ` (${v.tenureText})` : ""}.`, "F1"]], { after: 12 });
  doc.line(L, y - 6, R, y - 6);
  y += 8;

  // The clauses.
  (template.clauses || []).forEach((c, i) => paragraph([[`${i + 1}. ${c.title}.`, "F2"], [fillClause(c.body, v.fields), "F1"]]));

  // The Borrower's signature: one column, its signing area left empty for the portal's stamp.
  need(SIGN_BLOCK_H);
  y += 6;
  doc.text(L, y, "Signed by the Borrower on the date written below.", { size: 9.5 });
  y += 26;
  doc.text(L, y, clip(`For ${v.borrower.name}`, 260, "F2", 9), { font: "F2", size: 9 });
  const boxTop = y + 10;
  signatureBlock = { page, x: L, y: Math.round((H - boxTop - SIGN_BOX_H) * 100) / 100, width: SIGN_BOX_W, height: SIGN_BOX_H };
  const base = boxTop + SIGN_BOX_H + 4;
  doc.line(L, base, L + SIGN_BOX_W, base, { rgb: [0.45, 0.45, 0.45] });
  doc.text(L, base + 12, "Signature", { size: 8 });
  doc.text(L, base + 28, clip(`Name: ${v.borrower.name}`, 300, "F1", 9), { size: 9 });
  doc.text(L, base + 42, `Customer No.: ${v.borrower.customerNo}`, { size: 9 });
  doc.text(L, base + 56, "Date:", { size: 9 });
  y = base + 72;

  // Schedule 1: the pledged securities, on a page of its own.
  newPage();
  paragraph([["Schedule 1 - Pledged securities", "F2"]], { after: 4 });
  paragraph([["The securities below are pledged in favour of the Lender as security for the Facility.", "F1"]], { after: 10 });
  const cols = [
    { t: "Security", w: 200 },
    { t: "ISIN", w: 110 },
    { t: "Quantity", w: 85, right: true },
    { t: "Value (INR)", w: R - L - 395, right: true },
  ];
  const row = (cells, bold) => {
    need(LEADING + 4);
    if (bold) doc.rect(L, y - 11, R - L, 17, BAND);
    let x = L;
    cols.forEach((c, i) => {
      const font = bold ? "F2" : "F1",
        t = clip(cells[i] ?? "", c.w - 10, font, 8.5);
      doc.text(c.right ? x + c.w - 6 : x + 6, y, t, { font, size: 8.5, align: c.right ? "right" : "left" });
      x += c.w;
    });
    y += LEADING + 1;
    doc.line(L, y - 9, R, y - 9);
  };
  row(cols.map((c) => c.t), true);
  if (!v.collateral.length) row(["No collateral lines", "", "", ""]);
  for (const c of v.collateral) row([c.security, c.isin || "-", c.quantity == null ? "-" : String(c.quantity), c.value == null ? "-" : amount(c.value)]);

  // Schedule 2: the fees and charges, on a page of its own.
  newPage();
  paragraph([["Schedule 2 - Fees and charges", "F2"]], { after: 4 });
  paragraph([["The fees and charges below are payable on the Facility, with GST as applicable.", "F1"]], { after: 10 });
  if (!v.fees.length) paragraph([["None.", "F1"]]);
  for (const f of v.fees) paragraph([[`${f.name}: `, "F2"], [`${v.fields.currency} ${f.amount == null ? "-" : amount(f.amount)}`, "F1"]], { after: 3 });

  return { doc, pages: page, signatureBlock };
}

/* The agreement's bytes and where the Borrower signs. */
export function agreementPdf(template, values) {
  if (!template?.clauses?.length) throw new Error("The agreement template has no clauses (config/sanction-agreement-template.json).");
  const first = layout(template, values, 0);
  const { doc, pages, signatureBlock } = layout(template, values, first.pages);
  return { bytes: doc.bytes(), signatureBlock, pageCount: pages };
}

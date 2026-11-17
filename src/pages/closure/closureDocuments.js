/*
 * The two documents of a loan closure (human, 2026-11-17): the Loan Closure Letter and the No Dues
 * Certificate, in the Refund Details / Drawdown Memo layout (logo, title, customer, date). The
 * wording is a formal placeholder until the business supplies its designed templates; every figure
 * and name comes from the facility and its closure, never typed here. They are FINAL from the maker's
 * Initiate (human, 2026-11-17): the maker previews them, the checker sees the same two, and the customer
 * is emailed them unchanged. So they depend on nothing that moves later: the date is the day the
 * closure was initiated (today, while the maker is still previewing), the securities are the lines the
 * closure holds, and the browser and the server (which emails and files them) build identical bytes.
 * Pure: no browser needed.
 *
 *   closureDocumentModel(p, closure, { customerName, today }) → m
 *   closureLetterPdf(m), noDuesCertificatePdf(m) → Uint8Array
 *     m: { date, customerNo, customerName, companyCode, sanctionNo, requestNo, currency,
 *          limit, startDate, endDate, securities: [{ name, isin, quantity }] }
 */
import { clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";
import { amount, dMonY, dmy } from "../../modals/details/sanctionMemo.js";

const L = 30,
  R = 565,
  VALUE = L + 170;
const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");

export const closureLetterFileName = (m) => `Loan_Closure_Letter_${m.sanctionNo || m.requestNo || "facility"}.pdf`;
export const noDuesFileName = (m) => `No_Dues_Certificate_${m.sanctionNo || m.requestNo || "facility"}.pdf`;

/* Everything a document says, from the facility and its closure. */
export function closureDocumentModel(p, closure, { customerName = "", today = "" } = {}) {
  return {
    date: closure?.initiatedOn || today,
    customerNo: unpadded(p?.partner),
    customerName: text(p?.partnerDesc) || customerName,
    companyCode: text(p?.companyCode),
    sanctionNo: unpadded(p?.sanctionNo),
    requestNo: unpadded(p?.sapSrNo),
    currency: p?.currency || "INR",
    limit: p?.sanction ?? null,
    startDate: p?.startDate || "",
    endDate: p?.endDate || "",
    // The lines the closure holds: those with a purchase deal, as Initiate writes them (loan-closure.mjs).
    securities: (p?.collateralLines || []).filter((l) => l.transaction).map((l) => ({
      name: l.name || l.securityClass || l.securityId || "",
      isin: l.isin || "",
      quantity: l.quantity ?? null,
    })),
  };
}

export const CLOSURE_LETTER_PARAGRAPHS = (m) => [
  "Dear Sir / Madam,",
  `We refer to the Loan Against Securities facility sanctioned to ${m.customerName || "you"} under Sanction No. ${m.sanctionNo || "-"}` +
    `${m.limit != null ? `, for ${m.currency} ${amount(m.limit)}` : ""}${m.startDate ? `, for the period ${dMonY(m.startDate)} to ${dMonY(m.endDate)}` : ""}.`,
  "We confirm that every amount due under the facility, comprising principal, interest, charges and all other dues, has been received in full, and that nothing remains outstanding against it.",
  `Accordingly, the facility stands closed with effect from ${dMonY(m.date)}. ` +
    "The pledge created in our favour over the securities listed below is cancelled, and they are released to you.",
  "This closure is without prejudice to any amount that may later be found to be payable by reason of a cheque or instrument that has not been realised, or an adjustment that has not been posted at the time of closure.",
  "We thank you for your association with us.",
];
export const NO_DUES_PARAGRAPHS = (m) => [
  `This is to certify that ${m.customerName || "the borrower"}${m.customerNo ? ` (Customer No. ${m.customerNo})` : ""} availed a Loan Against Securities facility from us under Sanction No. ${m.sanctionNo || "-"}.`,
  `All dues under the facility have been paid in full, and as on ${dMonY(m.date)} no amount is outstanding against the borrower under it.`,
  "The securities pledged to us against the facility have been released.",
  "This certificate is issued at the borrower's request and is subject to the realisation of any instrument not yet realised and to any amount that may arise from an adjustment not posted at the date of issue.",
];

/* The shared page: header with the logo, the title and the date; returns the cursor. */
function page(m, title, { reference = true } = {}) {
  const doc = pdfDocument();
  doc.page();
  doc.pill(L + 28, 30, 34, 9, [0.8, 0.13, 0.15]);
  doc.pill(L + 28, 41, 26, 9, [0.92, 0.66, 0.1]);
  doc.pill(L + 28, 52, 22, 9, [0.11, 0.5, 0.24]);
  doc.pill(L + 28, 63, 9, 9, [0.55, 0.55, 0.55]);
  const mid = (L + R) / 2;
  doc.text(mid, 34, "LAS Central", { font: "F2", size: 11, align: "center" });
  doc.text(mid, 52, clip(m.customerName || "", 300, "F2", 11), { font: "F2", size: 11, align: "center" });
  doc.text(mid, 70, title, { font: "F2", size: 11, align: "center" });
  const date = `Date : ${dmy(m.date)}`;
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, date, { font: "F2", size: 9 });
  doc.line(L, 87, R, 87, { rgb: [0.55, 0.55, 0.55] });
  let y = 100;
  if (reference) {
    doc.text(L + 4, y + 8, `Sanction No.: ${m.sanctionNo || "-"}`, { size: 9 });
    doc.text(R - 4, y + 8, `Company Code: ${m.companyCode || "-"}`, { size: 9, align: "right" });
    y += 24;
  }
  return { doc, y, mid };
}

function paragraphs(doc, y, list) {
  for (const para of list) {
    for (const t of wrap(para, R - L - 8, "F1", 10)) {
      doc.text(L + 4, y, t);
      y += 14;
    }
    y += 8;
  }
  return y;
}

function securitiesTable(doc, y, securities) {
  if (!securities.length) return y;
  doc.rect(L, y, R - L, 20, [0.92, 0.92, 0.92]);
  doc.text(L + 6, y + 14, "Securities Released", { font: "F2", size: 10 });
  doc.line(L, y + 20, R, y + 20, { rgb: [0.6, 0.6, 0.6] });
  y += 20;
  for (const s of securities.slice(0, 14)) {
    doc.text(L + 6, y + 16, clip(s.name, 260, "F1", 9), { size: 9 });
    doc.text(L + 300, y + 16, s.isin || "-", { size: 9 });
    doc.text(R - 6, y + 16, s.quantity == null ? "-" : `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(s.quantity)} units`, { size: 9, align: "right" });
    doc.line(L, y + 24, R, y + 24);
    y += 24;
  }
  return y;
}

export function closureLetterPdf(m) {
  const { doc, y: top } = page(m, "Loan Closure Letter");
  let y = paragraphs(doc, top + 4, CLOSURE_LETTER_PARAGRAPHS(m));
  y = securitiesTable(doc, y + 2, m.securities);
  const sign = Math.min(Math.max(y + 60, 680), doc.height - 52);
  doc.text(R - 90, sign, "Authorised Signatory", { align: "center" });
  doc.text(R - 90, sign + 15, "Loan Operations", { font: "F2", align: "center" });
  return doc.bytes();
}

export function noDuesCertificatePdf(m) {
  const { doc, y: top } = page(m, "No Dues Certificate");
  let y = paragraphs(doc, top + 4, NO_DUES_PARAGRAPHS(m));
  const row = (label, value) => {
    doc.text(L + 6, y + 18, label);
    doc.text(VALUE, y + 18, clip(value || "-", R - VALUE - 6, "F2", 10), { font: "F2" });
    doc.line(L, y + 28, R, y + 28);
    y += 28;
  };
  doc.rect(L, y, R - L, 20, [0.92, 0.92, 0.92]);
  doc.text(L + 6, y + 14, "Facility", { font: "F2", size: 10 });
  doc.line(L, y + 20, R, y + 20, { rgb: [0.6, 0.6, 0.6] });
  y += 20;
  row("Borrower", [m.customerNo, m.customerName].filter(Boolean).join(" - "));
  row("Sanction No.", m.sanctionNo);
  row("Sanctioned Limit", m.limit == null ? "" : `${m.currency} ${amount(m.limit)}`);
  row("Outstanding", `${m.currency} 0.00`);
  const sign = Math.min(Math.max(y + 70, 680), doc.height - 52);
  doc.text(R - 90, sign, "Authorised Signatory", { align: "center" });
  doc.text(R - 90, sign + 15, "Loan Operations", { font: "F2", align: "center" });
  return doc.bytes();
}

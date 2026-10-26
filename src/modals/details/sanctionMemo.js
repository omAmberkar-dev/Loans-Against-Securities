/*
 * The Sanction Memo PDF, in the layout of the business's sample Sanction_Memo_100440.pdf
 * (human, 2026-10-15): the date, logo and "Sanction Memo" header with the customer's
 * name; 1. Sanction Overview; 2. Financial Terms; 3. Recommendations; 4. Terms and
 * Conditions; the three signature blocks (Prepared, Reviewed, Approved By), left blank to
 * sign. Before the checker's approval SAP has given no Sanction No, so the maker's memo
 * says the sanction is pending approval and names the Sanction Request No. instead.
 * Pure: the tests run it without a browser.
 *
 *   sanctionMemoPdf({ date, customerNo, customerName, sanctionNo, requestNo, productCategory,
 *     productType, limit, currency, startDate, endDate, additionalRate }) → Uint8Array
 */
import { clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";

const L = 30,
  R = 565,
  VALUE = L + 170;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const iso = /^(\d{4})-(\d{2})-(\d{2})/;
/* "2026-10-15" → "15-10-2026" (the header's date), "2026-04-01" → "1-Apr-2026" (the terms). */
export const dmy = (v) => (iso.test(v || "") ? v.replace(iso, "$3-$2-$1").slice(0, 10) : "");
export const dMonY = (v) => {
  const m = iso.exec(v || "");
  return m ? `${Number(m[3])}-${MONTHS[Number(m[2]) - 1]}-${m[1]}` : "";
};
export const amount = (v) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v) || 0);

export const RECOMMENDATION =
  "The sanction request has been reviewed and the proposed facility details, including the sanctioned amount and applicable terms, are in order. " +
  "There are no pending items requiring attention at this stage. We recommend approval of the sanction so that drawdown requests can be processed against the approved facility.";
export const TERMS = [
  "1. Premature withdrawal, if permitted by the counterparty, will attract the penal rate applicable as per the standing treasury policy.",
  "2. Renewal, if any, is subject to a fresh sanction under the prevailing rate card at the time of maturity.",
  "3. Interest accrual and payment will follow the day-count convention agreed with the counterparty at the time of placement.",
  "4. This sanction is valid for placement within 15 business days of the sanction date, failing which it will require re-approval.",
];

/*
 * A LAS application (as SAP's ZFS_LAS_WEB_T001 gives it) → the memo's values. Product
 * Category is LAS's loan product; Product Type is the row's LoanType (the TRM product type,
 * e.g. LAS) with SAP's name for it; Additional Interest Rate is its penal interest.
 */
export function memoOf(p, { productName = "", productTypeName = "", today = "" } = {}) {
  return {
    date: today,
    customerNo: String(p.partner ?? "").replace(/^0+(?=\d)/, ""),
    customerName: p.partnerDesc || "",
    sanctionNo: p.sanctionNo || "",
    requestNo: p.sapSrNo || "",
    productCategory: productName,
    productType: [p.loanType, productTypeName].filter(Boolean).join(" - "),
    limit: p.sanction,
    currency: p.currency || "INR",
    startDate: p.startDate,
    endDate: p.endDate,
    additionalRate: p.penalCharges ?? "",
  };
}
/*
 * A sanction as the Sanctions tab reads it from SAP (GET /api/sanctions: SanctionNumber,
 * BusinessPartner, LimitAmount…) → the application's shape memoOf takes. Its LAS product is
 * the application's, else LAS's one product for a LoanType LAS row (sap-workspace.mjs).
 */
export const applicationOfSanction = (s, p) => ({
  partner: s.BusinessPartner,
  partnerDesc: s.BusinessPartnerDescription,
  sanctionNo: s.SanctionNumber || "",
  sapSrNo: s.SrNo,
  productId: p?.productId || (s.LoanType === "LAS" ? "LAS01" : ""),
  loanType: s.LoanType,
  sanction: s.LimitAmount,
  currency: s.Currency || s.LimitCurrency,
  startDate: s.StartDate,
  endDate: s.EndDate,
  penalCharges: s.PenalCharges,
});
/* The file's name: the Sanction No once approved, else the Sanction Request No. */
export const memoFileName = (m) => `Sanction_Memo_${m.sanctionNo || `Request_${m.requestNo || "draft"}`}.pdf`;

/* The memo's "Sanction Details": SAP's Sanction No once approved, else pending. */
export const sanctionDetails = (m) =>
  m.sanctionNo ? [m.sanctionNo, m.customerName].filter(Boolean).join(" - ") : `Pending approval${m.requestNo ? ` (Sanction Request No. ${m.requestNo})` : ""}`;

export function sanctionMemoPdf(m) {
  const doc = pdfDocument();
  doc.page();
  let y;
  const grey = [0.92, 0.92, 0.92];
  const section = (title) => {
    doc.rect(L, y, R - L, 20, grey);
    doc.text(L + 6, y + 14, title, { font: "F2", size: 10 });
    doc.line(L, y + 20, R, y + 20, { rgb: [0.6, 0.6, 0.6] });
    y += 20;
  };
  const row = (label, value) => {
    doc.text(L + 6, y + 18, label);
    doc.text(VALUE, y + 18, clip(value || "-", R - VALUE - 6, "F2", 10), { font: "F2" });
    doc.line(L, y + 28, R, y + 28);
    y += 28;
  };
  const paragraph = (s, gap = 12) => {
    for (const t of wrap(s, R - L - 8, "F1", 10)) {
      doc.text(L + 4, y, t);
      y += gap;
    }
  };

  // Header: the logo, the template's title with the customer's name, the date.
  doc.pill(L + 28, 30, 34, 9, [0.8, 0.13, 0.15]);
  doc.pill(L + 28, 41, 26, 9, [0.92, 0.66, 0.1]);
  doc.pill(L + 28, 52, 22, 9, [0.11, 0.5, 0.24]);
  doc.pill(L + 28, 63, 9, 9, [0.55, 0.55, 0.55]);
  const mid = (L + R) / 2;
  doc.text(mid, 34, "Template", { font: "F2", size: 11, align: "center" });
  doc.text(mid, 52, clip(m.customerName || "", 300, "F2", 11), { font: "F2", size: 11, align: "center" });
  doc.text(mid, 70, "Sanction Memo", { font: "F2", size: 11, align: "center" });
  const date = dmy(m.date);
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, date, { font: "F2", size: 9 });
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, "Date : ", { size: 9, align: "right" });
  doc.line(L, 87, R, 87, { rgb: [0.55, 0.55, 0.55] });
  y = 96;

  section("1. Sanction Overview");
  row("Customer Details", [m.customerNo, m.customerName].filter(Boolean).join(" - "));
  row("Sanction Details", sanctionDetails(m));
  row("Product Category", m.productCategory);
  row("Product Type", m.productType);

  section("2. Financial Terms");
  row("Sanction Limit Amount", amount(m.limit));
  row("Currency", m.currency || "INR");
  row("Sanction Start Date", dMonY(m.startDate));
  row("Sanction End Date", dMonY(m.endDate));
  row("Additional Interest Rate", m.additionalRate === null || m.additionalRate === undefined || m.additionalRate === "" ? "-" : `${m.additionalRate}%`);

  section("3. Recommendations");
  y += 22;
  paragraph(RECOMMENDATION);
  y += 10;
  section("4. Terms and Conditions");
  y += 22;
  for (const t of TERMS) paragraph(t);

  // The three signatures, left blank to sign.
  const sign = Math.max(y + 150, 700);
  [
    [L + (R - L) / 6, "Prepared By"],
    [L + (R - L) / 2, "Reviewed By"],
    [L + (5 * (R - L)) / 6, "Approved By"],
  ].forEach(([x, by]) => {
    doc.text(x, sign, "Name of Authority", { align: "center" });
    doc.text(x, sign + 15, by, { font: "F2", align: "center" });
  });
  return doc.bytes();
}

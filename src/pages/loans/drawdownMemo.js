/*
 * The Drawdown Memo PDF (human, 2026-10-15), in the Sanction Memo's layout
 * (modals/details/sanctionMemo.js, after the business's Sanction_Memo_100440.pdf): the
 * date, logo and "Drawdown Memo" header with the customer's name; 1. Drawdown Overview;
 * 2. Financial Terms; 3. Recommendations; 4. Terms and Conditions; the three signature
 * blocks (Prepared, Reviewed, Approved By), left blank to sign. Before the checker's
 * approval SAP has made no TRM deal, so the maker's memo says the drawdown is pending
 * approval and names the Drawdown Request No. instead of the Drawdown No.
 * Pure: the tests run it without a browser.
 *
 *   drawdownMemoPdf({ date, customerNo, customerName, drawdownNo, requestNo, status, sanctionNo,
 *     productType, amount, currency, startDate, endDate, interestCategory, rate, frequency,
 *     interestCalc, monthEnd }) → Uint8Array
 */
import { clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";
import { SIGN_HEIGHT, amount, dMonY, dmy, signatureBlocks, signer } from "../../modals/details/sanctionMemo.js";
import { CALC_METHODS, FREQUENCIES, INTEREST_CATEGORIES, labelOf, monthEndLabel } from "./drawdownCodes.js";

const L = 30,
  R = 565,
  VALUE = L + 170;

export const RECOMMENDATION =
  "The drawdown request has been reviewed against the approved sanction, and the drawdown amount, tenor and interest terms are in order. " +
  "There are no pending items requiring attention at this stage. We recommend approval of the drawdown so that the amount can be disbursed against the sanctioned facility.";
export const TERMS = [
  "1. This drawdown is made under the approved sanction and is subject to its limit, validity and drawing power.",
  "2. Interest will accrue from the drawdown start date at the rate, frequency and calculation method stated above.",
  "3. The drawdown is repayable by its end date; overdue amounts attract the penal rate applicable under the sanction.",
  "4. Disbursement is subject to the pledged securities maintaining the margin required under the sanction.",
];

/*
 * A drawdown as GET /api/sap/drawdowns gives it (drawdown.mjs readDrawdowns: srNo,
 * transactionNo, businessPartner, bpName, sanctionNo, productType, the terms) → the memo's
 * values. The Drawdown No is the TRM deal SAP makes on the checker's approval; the terms
 * show as their values ("Quarterly"), a code being turned into its value.
 */
export function drawdownMemoOf(d, { productTypeName = "", today = "" } = {}) {
  return {
    date: today,
    customerNo: String(d.businessPartner ?? "").replace(/^0+(?=\d)/, ""),
    customerName: d.bpName || "",
    drawdownNo: d.transactionNo || "",
    requestNo: d.srNo || "",
    status: d.status || "",
    sanctionNo: d.sanctionNo || "",
    productType: [d.productType, productTypeName].filter(Boolean).join(" - "),
    amount: d.amount,
    currency: d.currency || "INR",
    startDate: d.startDate,
    endDate: d.endDate,
    interestCategory: labelOf(INTEREST_CATEGORIES, d.interestCategory || ""),
    rate: d.rate ?? "",
    frequency: labelOf(FREQUENCIES, d.frequency || ""),
    interestCalc: labelOf(CALC_METHODS, d.interestCalc || ""),
    monthEnd: monthEndLabel(d.monthEnd || ""),
    // The maker and when it was raised; when it was approved, where known (who approved, SAP does not say).
    signOff: {
      prepared: signer(d.maker || d.createdBy, d.createdOn || d.createdAt),
      approved: signer("", d.status === "Approved" ? d.decidedOn : ""),
    },
  };
}
/*
 * A drawdown request as the workspace holds it (sap-workspace.mjs drawdownFromSap: sapSrNo,
 * terms, sapInstrument) on its application p → the API's shape drawdownMemoOf takes.
 */
export const drawdownOfRequest = (r, p) => ({
  srNo: r.sapSrNo || "",
  transactionNo: r.sapInstrument?.number || "",
  status: r.status,
  businessPartner: p?.partner || "",
  bpName: p?.partnerDesc || "",
  sanctionNo: p?.sanctionNo || "",
  productType: r.terms?.productType || "",
  amount: r.amount,
  currency: p?.currency || "INR",
  startDate: r.terms?.startDate || "",
  endDate: r.terms?.endDate || "",
  interestCategory: r.terms?.interestCategory || "",
  rate: r.terms?.rate ?? null,
  frequency: r.terms?.frequency || "",
  interestCalc: r.terms?.interestCalc || "",
  monthEnd: r.terms?.monthEnd || "",
  // For the sign-off.
  createdBy: r.createdBy || "",
  createdAt: r.createdAt || "",
  decidedOn: r.decidedOn || "",
});
/* The file's name: the Drawdown No once approved, else the Drawdown Request No. */
export const drawdownMemoFileName = (m) => `Drawdown_Memo_${m.drawdownNo || `Request_${m.requestNo || "draft"}`}.pdf`;

/* The memo's "Drawdown Details": SAP's Drawdown No once approved, else pending (or rejected). */
export const drawdownDetails = (m) =>
  m.drawdownNo
    ? [m.drawdownNo, m.customerName].filter(Boolean).join(" - ")
    : `${m.status === "Rejected" ? "Rejected" : "Pending approval"}${m.requestNo ? ` (Drawdown Request No. ${m.requestNo})` : ""}`;

/* 9.25 or SAP's "9.2500" → "9.25%"; none → "-". */
const rateText = (v) => (v === null || v === undefined || v === "" ? "-" : Number.isNaN(Number(v)) ? String(v) : `${Number(v)}%`);

export function drawdownMemoPdf(m) {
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
  doc.text(mid, 70, "Drawdown Memo", { font: "F2", size: 11, align: "center" });
  const date = dmy(m.date);
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, date, { font: "F2", size: 9 });
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, "Date : ", { size: 9, align: "right" });
  doc.line(L, 87, R, 87, { rgb: [0.55, 0.55, 0.55] });
  y = 96;

  section("1. Drawdown Overview");
  row("Customer Details", [m.customerNo, m.customerName].filter(Boolean).join(" - "));
  row("Drawdown Details", drawdownDetails(m));
  row("Sanction Details", [m.sanctionNo, m.sanctionNo && m.customerName].filter(Boolean).join(" - "));
  row("Product Type", m.productType);

  section("2. Financial Terms");
  row("Drawdown Amount", amount(m.amount));
  row("Currency", m.currency || "INR");
  row("Drawdown Start Date", dMonY(m.startDate));
  row("Drawdown End Date", dMonY(m.endDate));
  row("Interest Category", m.interestCategory);
  row("Interest Rate", rateText(m.rate));
  row("Interest Frequency", m.frequency);
  row("Interest Calculation Method", m.interestCalc);
  row("Month End", m.monthEnd);

  section("3. Recommendations");
  y += 22;
  paragraph(RECOMMENDATION);
  y += 10;
  section("4. Terms and Conditions");
  y += 22;
  for (const t of TERMS) paragraph(t);

  // The sign-off blocks, to complete by hand: on a page of their own when this one is full.
  if (y + 40 + SIGN_HEIGHT > doc.height - 30) {
    doc.page();
    y = 40;
  }
  signatureBlocks(doc, Math.min(Math.max(y + 40, 690), doc.height - 30 - SIGN_HEIGHT), m.signOff);
  return doc.bytes();
}

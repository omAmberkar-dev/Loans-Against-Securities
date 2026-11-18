/*
 * The Sanction Memo PDF, in the layout of the business's sample Sanction_Memo_100440.pdf
 * (human, 2026-10-15): the date, logo and "Sanction Memo" header with the customer's
 * name; 1. Sanction Overview; 2. Financial Terms; 3. Collateral Details (human, 2026-11-11: each
 * collateral line of the sanction, with totals); 4. Recommendations; 5. Terms and Conditions;
 * the three signature blocks (Prepared, Reviewed, Approved By), left blank to
 * sign. Before the checker's approval SAP has given no Sanction No, so the maker's memo
 * says the sanction is pending approval and names the Request Id instead.
 * Pure: the tests run it without a browser.
 *
 *   sanctionMemoPdf({ date, customerNo, customerName, sanctionNo, requestNo, productCategory,
 *     productType, limit, currency, startDate, endDate, additionalRate, collateral,
 *     collateralTotals }) → Uint8Array
 *
 * The Sanction Dossier (human, 2026-11-17: what the checker approves, kept in SAP DMS with the
 * agreement) is the same document with a title and three more sections, each optional:
 *   title "Sanction Dossier", customerDetails [[label, value]], fees [{ name, amount }],
 *   approval [[label, value]]  (dossierOf below).
 */
import { productOf } from "../../utils/productTypes.js";
import { clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";

const L = 30,
  R = 565,
  VALUE = L + 170;
const iso = /^(\d{4})-(\d{2})-(\d{2})/;
/* "2026-10-15" → "15-10-2026": the header's date and the terms' dates alike (human,
   2026-10-29: DD/MM/YYYY across the application, its memos included). */
export const dmy = (v) => (iso.test(v || "") ? v.replace(iso, "$3-$2-$1").slice(0, 10) : "");
export const dMonY = dmy;

/*
 * The memos' sign-off (human, 2026-11-17, "A. Fill-in blocks"): Prepared By, Reviewed By and
 * Approved By, each with Name, Designation, Date and Signature lines to complete by hand. What LAS
 * knows is printed on its line: the maker and the creation date under Prepared By, the approval date
 * under Approved By. SAP's technical user (FS_DEV, "SAP") is not a person, so it is never printed.
 *   signer(name, date) → { name, date }   (date "YYYY-MM-DD" or "")
 */
const technicalUser = (u) => !String(u ?? "").trim() || /^(FS_|SAP$)/i.test(String(u).trim());
export const signer = (name, date) => ({ name: technicalUser(name) ? "" : String(name).trim(), date: dmy(date || "") });
export const SIGN_HEIGHT = 112;
export function signatureBlocks(doc, top, { prepared = {}, reviewed = {}, approved = {} } = {}) {
  const w = (R - L) / 3;
  [
    ["Prepared By", prepared],
    ["Reviewed By", reviewed],
    ["Approved By", approved],
  ].forEach(([title, s], i) => {
    const x = L + i * w + 4,
      right = L + (i + 1) * w - 12,
      vx = x + 60;
    doc.text(x, top, title, { font: "F2", size: 10 });
    doc.line(x, top + 5, right, top + 5, { rgb: [0.6, 0.6, 0.6] });
    [
      ["Name", s.name],
      ["Designation", s.designation],
      ["Date", s.date],
      ["Signature", ""],
    ].forEach(([label, v], j) => {
      const at = top + 26 + j * 22;
      doc.text(x, at, `${label}:`, { size: 9 });
      if (v) doc.text(vx + 2, at - 1, clip(v, right - vx - 2, "F1", 9), { size: 9 });
      doc.line(vx, at + 3, right, at + 3);
    });
  });
}
export const amount = (v) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v) || 0);

const units = (v) => (v == null ? "-" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(Number(v) || 0));
const money = (v) => (v == null ? "-" : amount(v));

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
/* The sanction's collateral lines as SAP holds them (T003, through sap-workspace.mjs: name,
   quantity, unitValue, value, ltvPercent, maxLoanAmount) → the memo's table rows. `typeName`
   names a collateral type ("Equity"), `tickers` (Map ISIN → { symbol, exchange }) gives FSDB's
   ticker; nothing is made up for a line without one. */
export function memoCollateral(lines, { typeName = (c) => c || "", tickers = new Map() } = {}) {
  return (lines || []).map((l) => {
    const t = tickers.get(String(l.isin ?? "").trim().toUpperCase());
    return {
      type: typeName(l.productType),
      security: l.name || l.securityClass || "",
      ticker: t?.symbol ? `${t.exchange ? `${t.exchange}: ` : ""}${t.symbol}` : "",
      quantity: l.quantity ?? null,
      unitValue: l.unitValue ?? null,
      value: l.value ?? null,
      ltv: l.ltvPercent ?? null,
      maxLoan: l.maxLoanAmount ?? null,
    };
  });
}
/* The table's totals: quantity, total value and max loan, each only when every line has it. */
export function collateralTotals(rows) {
  const sum = (k, dp) =>
    rows.length && rows.every((r) => r[k] != null) ? Math.round(rows.reduce((a, r) => a + Number(r[k]), 0) * 10 ** dp) / 10 ** dp : null;
  return { quantity: sum("quantity", 3), value: sum("value", 2), maxLoan: sum("maxLoan", 2) };
}

export function memoOf(p, { productName = "", productTypeName = "", today = "", typeName, tickers } = {}) {
  const collateral = memoCollateral(p.collateralLines, { typeName, tickers });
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
    collateral,
    collateralTotals: collateralTotals(collateral),
    // The maker and when it was raised; when it was approved (who approved, SAP does not say).
    signOff: { prepared: signer(p.createdBy, p.createdAt), approved: signer("", p.approvedOn) },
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
  // Its Product Type's LAS product (src/utils/productTypes.js); a legacy LAS row is a Term Loan.
  productId: p?.productId || productOf(s).productId,
  loanType: s.LoanType,
  sanction: s.LimitAmount,
  currency: s.Currency || s.LimitCurrency,
  startDate: s.StartDate,
  endDate: s.EndDate,
  penalCharges: s.PenalCharges,
  // The application's collateral lines (SAP's T003), for the memo's Collateral Details.
  collateralLines: p?.collateralLines || [],
  // For the sign-off: the maker and the dates (sap-loan-sanction sanctionRecords).
  createdBy: s.CreatedBy || p?.createdBy || "",
  createdAt: s.CreatedOn || p?.createdAt || "",
  approvedOn: s.ApprovedOn || p?.approvedOn || "",
});
/*
 * The Sanction Dossier: the memo of application `p` as the checker approves it, with the customer
 * as SAP's business partner holds them (bp-details.mjs readCustomerDetails: name, address, e-mail,
 * GSTIN), its Fee/Charges (T005) and who approved it when. `customer` and `approval` may be {}.
 */
export function dossierOf(p, { productName = "", productTypeName = "", today = "", customer = {}, approval = {}, typeName, tickers } = {}) {
  const memo = memoOf(p, { productName, productTypeName, today, typeName, tickers });
  const address = [customer.address, customer.city, customer.state, customer.postalCode, customer.country].filter(Boolean).join(", ");
  return {
    ...memo,
    title: "Sanction Dossier",
    customerDetails: [
      ["Customer No.", memo.customerNo],
      ["Name", memo.customerName || customer.name],
      ["Customer type", p.customerType],
      ["Address", address],
      ["E-mail", customer.email],
      ["GSTIN", customer.gstin],
      ["Company code", p.companyCode],
    ].filter(([, v]) => v),
    fees: (p.fees || []).map((f) => ({ name: f.description || f.flowTypeName || f.flowType || "Fee", amount: f.amount ?? null })),
    approval: [
      ["Approved by (checker)", approval.by || ""],
      ["Approved on", dmy(approval.on || "")],
      ["Next step", "Loan agreement to the customer for signature; the facility is created once the collateral is pledged"],
    ],
    signOff: { ...memo.signOff, approved: signer(approval.by, approval.on) },
  };
}
export const dossierFileName = (p) => `Sanction_Dossier_${p.companyCode}_${String(p.sapSrNo ?? "").replace(/^0+(?=\d)/, "")}.pdf`;

/* The file's name: the Sanction No once approved, else the Request Id */
export const memoFileName = (m) => `Sanction_Memo_${m.sanctionNo || `Request_${m.requestNo || "draft"}`}.pdf`;

/* The memo's "Sanction Details": SAP's Sanction No once approved, else pending. */
export const sanctionDetails = (m) =>
  m.sanctionNo ? [m.sanctionNo, m.customerName].filter(Boolean).join(" - ") : `Pending approval${m.requestNo ? ` (Request Id ${m.requestNo})` : ""}`;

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
  // A new page when what comes next would run past the foot of this one.
  const room = (h) => {
    if (y + h > 800) {
      doc.page();
      y = 40;
    }
  };
  const paragraph = (s, gap = 12) => {
    for (const t of wrap(s, R - L - 8, "F1", 10)) {
      room(gap);
      doc.text(L + 4, y, t);
      y += gap;
    }
  };
  /* The collateral table: one row per line, then the totals. Columns fit the page's width. */
  const COLS = [
    { title: "Type", w: 52 },
    { title: "Security", w: 128 },
    { title: "Ticker", w: 70 },
    { title: "Quantity", w: 52, right: true },
    { title: "Value/unit", w: 62, right: true },
    { title: "Total value", w: 70, right: true },
    { title: "LTV %", w: 38, right: true },
    { title: "Max loan", w: 63, right: true },
  ];
  const tableRow = (cells, { bold = false, fill = null } = {}) => {
    room(18);
    if (fill) doc.rect(L, y, R - L, 18, fill);
    let x = L;
    COLS.forEach((c, i) => {
      const font = bold ? "F2" : "F1";
      const t = clip(cells[i] ?? "", c.w - 8, font, 8);
      if (c.right) doc.text(x + c.w - 4, y + 12, t, { font, size: 8, align: "right" });
      else doc.text(x + 4, y + 12, t, { font, size: 8 });
      x += c.w;
    });
    doc.line(L, y + 18, R, y + 18);
    y += 18;
  };

  // Header: the logo, the template's title with the customer's name, the date.
  doc.pill(L + 28, 30, 34, 9, [0.8, 0.13, 0.15]);
  doc.pill(L + 28, 41, 26, 9, [0.92, 0.66, 0.1]);
  doc.pill(L + 28, 52, 22, 9, [0.11, 0.5, 0.24]);
  doc.pill(L + 28, 63, 9, 9, [0.55, 0.55, 0.55]);
  const mid = (L + R) / 2;
  doc.text(mid, 34, "Template", { font: "F2", size: 11, align: "center" });
  doc.text(mid, 52, clip(m.customerName || "", 300, "F2", 11), { font: "F2", size: 11, align: "center" });
  doc.text(mid, 70, m.title || "Sanction Memo", { font: "F2", size: 11, align: "center" });
  const date = dmy(m.date);
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, date, { font: "F2", size: 9 });
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, "Date : ", { size: 9, align: "right" });
  doc.line(L, 87, R, 87, { rgb: [0.55, 0.55, 0.55] });
  y = 96;

  // Sections numbered as they come: the Dossier adds Customer Details and Fees & Charges.
  let n = 0;
  const numbered = (title) => section(`${++n}. ${title}`);
  numbered("Sanction Overview");
  row("Customer Details", [m.customerNo, m.customerName].filter(Boolean).join(" - "));
  row("Sanction Details", sanctionDetails(m));
  row("Product Category", m.productCategory);
  row("Product Type", m.productType);

  if (m.customerDetails?.length) {
    numbered("Customer Details");
    for (const [label, value] of m.customerDetails) row(label, value);
  }
  numbered("Financial Terms");
  row("Sanction Limit Amount", amount(m.limit));
  row("Currency", m.currency || "INR");
  row("Sanction Start Date", dMonY(m.startDate));
  row("Sanction End Date", dMonY(m.endDate));
  row("Additional Interest Rate", m.additionalRate === null || m.additionalRate === undefined || m.additionalRate === "" ? "-" : `${m.additionalRate}%`);

  numbered("Collateral Details");
  const lines = m.collateral || [];
  if (!lines.length) row("Collateral", "No collateral lines recorded");
  else {
    tableRow(COLS.map((c) => c.title), { bold: true, fill: [0.97, 0.97, 0.97] });
    for (const c of lines)
      tableRow([c.type, c.security, c.ticker || "-", units(c.quantity), money(c.unitValue), money(c.value), c.ltv == null ? "-" : `${c.ltv}%`, money(c.maxLoan)]);
    const t = m.collateralTotals || collateralTotals(lines);
    tableRow(["Total", `${lines.length} line${lines.length === 1 ? "" : "s"}`, "", units(t.quantity), "", money(t.value), "", money(t.maxLoan)], { bold: true, fill: [0.97, 0.97, 0.97] });
  }
  y += 8;

  if (m.fees) {
    room(60);
    numbered("Fees & Charges");
    if (!m.fees.length) row("Fees & Charges", "None");
    for (const f of m.fees) row(f.name, f.amount == null ? "-" : amount(f.amount));
  }
  if (m.approval) {
    room(60);
    numbered("Approval");
    for (const [label, value] of m.approval) row(label, value);
  }
  room(60);
  numbered("Recommendations");
  y += 22;
  paragraph(RECOMMENDATION);
  y += 10;
  room(60);
  numbered("Terms and Conditions");
  y += 22;
  for (const t of TERMS) paragraph(t);

  // The sign-off blocks, to complete by hand: on a page of their own when this one is full.
  if (y + 40 + SIGN_HEIGHT > 810) {
    doc.page();
    y = 40;
  }
  signatureBlocks(doc, Math.min(Math.max(y + 40, 690), 810 - SIGN_HEIGHT), m.signOff);
  return doc.bytes();
}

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

/*
 * The three sign-off steps, in order, with what LAS knows of each and where it stands (human, 2026-11-19: the
 * sign-off in the app's own look): "done" when LAS has a name or a date for it, else "open" (to sign by hand).
 * The PDF's blocks and the memo viewers' sign-off trail (components/SignOffTrail.jsx) both read it.
 *   signOffSteps(signOff) → [{ key, title, done, name, designation, date }]
 */
export function signOffSteps({ prepared = {}, reviewed = {}, approved = {} } = {}) {
  return [
    ["prepared", "Prepared By", prepared],
    ["reviewed", "Reviewed By", reviewed],
    ["approved", "Approved By", approved],
  ].map(([key, title, s]) => ({
    key,
    title,
    done: Boolean(s.name || s.date),
    name: s.name || "",
    designation: s.designation || "",
    date: s.date || "",
  }));
}

/* The application's palette (styles/tokens.css, light), as PDF colours. */
const PDF = {
  blue: [0.071, 0.396, 0.784], // --primary-blue #1265c8
  soft: [0.918, 0.953, 1], // --primary-soft #eaf3ff
  ink: [0.133, 0.208, 0.298], // --text-primary #22354c
  muted: [0.388, 0.463, 0.565], // --text-secondary #637690
  border: [0.902, 0.922, 0.949], // --border #e6ebf2
  rule: [0.773, 0.835, 0.898], // --border-strong #c5d5e5
  card: [0.969, 0.98, 0.992], // --surface-subtle #f7fafd
  white: [1, 1, 1],
  ok: [0.18, 0.608, 0.357], // --status-success #2e9b5b
  okSoft: [0.902, 0.957, 0.925], // --status-success-soft #e6f4ec
  idle: [0.541, 0.58, 0.651], // --status-neutral #8a94a6
  idleSoft: [0.929, 0.941, 0.957], // --status-neutral-soft #edf0f4
};

/*
 * The sign-off blocks as the application draws its cards: each step a bordered card with a pale blue head, a blue
 * rule at its left (the page heading's), the step's number in a blue dot, its status as a pill (green "Done" when
 * LAS has filled it, grey "To sign" when it waits for a hand), then Name, Designation, Date and Signature on
 * quiet lines. `top` is the title's baseline; the card runs from 14pt above it to SIGN_HEIGHT - 8 below.
 */
export function signatureBlocks(doc, top, signOff = {}) {
  const gap = 10,
    w = (R - L - 2 * gap) / 3,
    cardTop = top - 14,
    cardH = SIGN_HEIGHT + 6;
  signOffSteps(signOff).forEach((step, i) => {
    const x0 = L + i * (w + gap),
      x = x0 + 12,
      right = x0 + w - 10,
      vx = x + 58;
    // The card: a 1pt border, a white face, a pale blue head and the blue rule at its left.
    doc.rect(x0, cardTop, w, cardH, PDF.border);
    doc.rect(x0 + 0.8, cardTop + 0.8, w - 1.6, cardH - 1.6, PDF.white);
    doc.rect(x0 + 0.8, cardTop + 0.8, w - 1.6, 22, PDF.soft);
    doc.rect(x0, cardTop, 2.6, cardH, PDF.blue);
    // The step's number in a blue dot, then its title.
    doc.pill(x, top - 9, 12, 12, PDF.blue);
    doc.text(x + 6, top - 0.6, String(i + 1), { font: "F2", size: 7.5, align: "center", rgb: PDF.white });
    doc.text(x + 17, top, step.title, { font: "F2", size: 9.5, rgb: PDF.ink });
    // Its status, as a pill at the head's right.
    const label = step.done ? "Done" : "To sign",
      pw = textWidth(label, "F2", 6.8) + 12;
    doc.pill(right - pw, top - 8.5, pw, 11, step.done ? PDF.okSoft : PDF.idleSoft);
    doc.text(right - pw / 2, top - 0.6, label, { font: "F2", size: 6.8, align: "center", rgb: step.done ? PDF.ok : PDF.idle });
    [
      ["Name", step.name],
      ["Designation", step.designation],
      ["Date", step.date],
      ["Signature", ""],
    ].forEach(([name, v], j) => {
      const at = top + 26 + j * 20;
      doc.text(x, at, name, { size: 8, rgb: PDF.muted });
      if (v) doc.text(vx + 2, at - 1, clip(v, right - vx - 2, "F2", 8.5), { font: "F2", size: 8.5, rgb: PDF.ink });
      doc.line(vx, at + 3, right, at + 3, { width: j === 3 ? 0.8 : 0.5, rgb: j === 3 ? PDF.rule : PDF.border });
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
 * `documents` (human, 2026-11-19): what the customer provided at onboarding, { types, documents } as
 * GET /api/customer-documents/of-partner answers; null when SAP could not say (the Dossier says so).
 * Laid out by sanctionDossierPdf.js.
 */
export function dossierOf(p, { productName = "", productTypeName = "", today = "", customer = {}, approval = {}, documents = null, portalDocuments = [], typeName, tickers } = {}) {
  const memo = memoOf(p, { productName, productTypeName, today, typeName, tickers });
  const address = [customer.address, customer.city, customer.state, customer.postalCode, customer.country].filter(Boolean).join(", ");
  // Identity numbers (human, 2026-11-19), masked by the reader (tpi-collateral.mjs readCustomerIdentity).
  const id = customer.identity || {};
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
      ["PAN", id.pan],
      ["Aadhaar", id.aadhaar],
      ["Udyam No.", id.udyamNumber],
      ["Demat ID", id.dematId],
      ["BO ID", id.boId !== id.dematId ? id.boId : ""],
      ["DP ID", id.dpId],
      ["Depository", id.depository],
      ["Company code", p.companyCode],
    ].filter(([, v]) => v),
    fees: (p.fees || []).map((f) => ({ name: f.description || f.flowTypeName || f.flowType || "Fee", amount: f.amount ?? null })),
    approval: [
      ["Approved by (checker)", approval.by || ""],
      ["Approved on", dmy(approval.on || "")],
      ["Next step", "Loan agreement to the customer for signature; the facility is created once the collateral is pledged"],
    ],
    approvedOn: approval.on || "",
    documents: dossierDocuments(documents, portalDocuments),
    signOff: { ...memo.signOff, approved: signer(approval.by, approval.on) },
  };
}

/*
 * The customer's documents for the Dossier: every file on record (SAP DMS, linked in T017), named by
 * SAP's type (category C67), then every required type with no file, as "Not provided"; in type order.
 * null in, null out (not read).
 */
export function dossierDocuments(d, portalDocuments = []) {
  if (!d) return null;
  const types = d.types || [];
  // A portal customer's files stay on the portal (not in SAP DMS), so they are matched to SAP's types by name.
  const norm = (v) => String(v ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const fromPortal = portalDocuments.map((f) => ({
    docType: types.find((t) => norm(t.label) === norm(f.type) || norm(t.code) === norm(f.type))?.code || "",
    description: f.type,
    fileName: f.original_name || "",
    docVersion: "1",
    createdOn: f.uploaded_at || f.created_at || "",
  }));
  // Once approved, LAS has stored them in SAP too: a portal file already there (same type and name) is not listed twice.
  const inSap = (d.documents || []);
  const files = [...inSap, ...fromPortal.filter((f) => !inSap.some((s) => s.docType === f.docType && s.fileName === f.fileName))];
  const has = (code) => files.some((f) => f.docType === code);
  const rows = files.map((f) => ({
    order: f.docType || "",
    type: types.find((t) => t.code === f.docType)?.label || f.description || f.docType || "Document",
    fileName: f.fileName || "",
    version: f.docVersion || "",
    uploadedOn: f.changedOn || f.createdOn || "",
    provided: true,
  }));
  for (const t of types) if (t.required && !has(t.code)) rows.push({ order: t.code, type: t.label, required: true, provided: false });
  rows.sort((a, b) => a.order.localeCompare(b.order));
  const required = types.filter((t) => t.required);
  return { rows, fileCount: files.length, requiredCount: required.length, requiredProvided: required.filter((t) => has(t.code)).length };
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

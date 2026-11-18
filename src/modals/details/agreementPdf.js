/*
 * The loan agreement LAS offers the customer at the checker's Approve (human, 2026-11-17), laid out as
 * the DSA app's partner agreement letter (human, 2026-11-18: DSA-APP engine/agreement.py) but signed
 * by the Borrower alone: no countersignature ("we dont need the counter agreement"). The Lender's
 * sanction is its acceptance (the Execution clause).
 *
 *   header band, title, "Reference … | Version … | Dated … at …", the parties, the Term, the numbered
 *   clauses of config/sanction-agreement-template.json (bold title, then the body) on page 1; page 2 holds
 *   Schedule 1 (the pledged securities), Schedule 2 (penal interest and the interest conditions, the
 *   template's interestStructure), Schedule 3 (the fees) and the Borrower's signature block with an EMPTY
 *   signing area; and on every page "Reference | title | Borrower … Page x of y".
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
const SIZE = 8.5,
  LEADING = 11.2,
  BOTTOM = H - 80; // nothing but the footer below this (top-based)
const SIGN_BOX_W = 200,
  SIGN_BOX_H = 70,
  SIGN_BLOCK_H = 160;
const BAND = [0.93, 0.95, 0.98];
const NAVY = [0.13, 0.25, 0.45],
  TINT = [0.9, 0.93, 0.97],
  ZEBRA = [0.965, 0.975, 0.99],
  KEY = [1, 0.95, 0.8], // the highlight: the amounts that matter
  WARN = [0.85, 0.55, 0.05],
  WARN_TEXT = [0.55, 0.3, 0],
  GREY = [0.4, 0.43, 0.5];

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
  const words = runs.flatMap(([t, font, rgb]) => String(t).split(/\s+/).filter(Boolean).map((w) => [w, font, rgb]));
  const lines = [];
  let line = [],
    used = 0;
  for (const [w, font, rgb] of words) {
    const ww = textWidth(w, font, size),
      gap = line.length ? textWidth(" ", font, size) : 0;
    if (line.length && used + gap + ww > measure) {
      lines.push(line);
      line = [];
      used = 0;
    }
    line.push([w, font, rgb]);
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
  const paragraph = (runs, { indent = 0, after = 5, keep = 2 } = {}) => {
    const lines = wrapRuns(runs, R - L - indent);
    need(LEADING * Math.min(keep, lines.length));
    for (const line of lines) {
      need(LEADING);
      let x = L + indent;
      for (const [w, font, rgb] of line) {
        doc.text(x, y, w, { font, size: SIZE, rgb });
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
  y += 12;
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

  // Page 2: one page for the key figures, the securities, the penal and interest conditions, the fees and the signature.
  newPage();
  const cur = v.fields.currency;
  const sum = (list) => Math.round(list.reduce((a, n) => a + (Number(n) || 0), 0) * 100) / 100;
  const pledged = sum(v.collateral.map((c) => c.value)),
    feeTotal = sum(v.fees.map((f) => f.amount));

  // Key figures: the amounts the customer most needs to see, set apart.
  const tiles = [
    { label: "FACILITY AMOUNT", value: `${cur} ${v.fields.sanction_amount}`, w: 150 },
    { label: `VALUE OF SECURITIES PLEDGED (${v.collateral.length})`, value: `${cur} ${amount(pledged)}`, w: 160 },
    { label: "PENAL INTEREST", value: `${v.fields.penal_interest} p.a.`, w: 83, accent: true },
    { label: "TERM", value: v.tenureText || "-", w: 74 },
  ];
  const gap = (R - L - tiles.reduce((a, t) => a + t.w, 0)) / (tiles.length - 1);
  let tx = L;
  for (const t of tiles) {
    doc.rect(tx, y, t.w, 40, t.accent ? KEY : TINT);
    doc.rect(tx, y, 3, 40, t.accent ? WARN : NAVY);
    doc.text(tx + 10, y + 14, clip(t.label, t.w - 14, "F2", 6.5), { font: "F2", size: 6.5, rgb: GREY });
    doc.text(tx + 10, y + 31, clip(t.value, t.w - 14, "F2", 11.5), { font: "F2", size: 11.5, rgb: t.accent ? WARN_TEXT : NAVY });
    tx += t.w + gap;
  }
  y += 40 + 12;

  const section = (title, note) => {
    need(60);
    doc.rect(L, y - 9, 3, 13, NAVY);
    doc.text(L + 9, y + 1, title, { font: "F2", size: 10.5, rgb: NAVY });
    if (note) doc.text(R, y + 1, note, { size: 7.5, align: "right", rgb: GREY });
    y += 12;
  };
  /* A table: navy header, zebra rows, an optional highlighted total row. cols: { t, w, right, bold }. */
  const table = (cols, rows, { rowH, total } = {}) => {
    const cell = (cells, top, font, rgb) => {
      let x = L;
      cols.forEach((c, i) => {
        const f = font || (c.bold ? "F2" : "F1"),
          t = clip(cells[i] ?? "", c.w - 12, f, 8.5);
        doc.text(c.right ? x + c.w - 6 : x + 6, top + rowH / 2 + 3, t, { font: f, size: 8.5, align: c.right ? "right" : "left", rgb });
        x += c.w;
      });
    };
    need(rowH * 3);
    doc.rect(L, y, R - L, rowH + 2, NAVY);
    cell(cols.map((c) => c.t), y + 1, "F2", [1, 1, 1]);
    y += rowH + 2;
    rows.forEach((r, i) => {
      need(rowH);
      if (i % 2) doc.rect(L, y, R - L, rowH, ZEBRA);
      cell(r, y, null, null);
      doc.line(L, y + rowH, R, y + rowH, { rgb: [0.88, 0.9, 0.93], width: 0.4 });
      y += rowH;
    });
    if (total) {
      need(rowH + 4);
      doc.rect(L, y, R - L, rowH + 3, KEY);
      doc.line(L, y, R, y, { rgb: NAVY, width: 1 });
      cell(total, y + 1.5, "F2", WARN_TEXT);
      y += rowH + 3;
    }
    y += 12;
  };

  // Schedule 1: the pledged securities, with the total value highlighted.
  const n = v.collateral.length;
  section("Schedule 1 - Pledged securities", `${n} ${n === 1 ? "security" : "securities"}`);
  table(
    [
      { t: "#", w: 24 },
      { t: "Security", w: 176 },
      { t: "ISIN", w: 105 },
      { t: "Quantity", w: 80, right: true },
      { t: "Value (INR)", w: 110, right: true, bold: true },
    ],
    n
      ? v.collateral.map((c, i) => [String(i + 1), c.security, c.isin || "-", c.quantity == null ? "-" : String(c.quantity), c.value == null ? "-" : amount(c.value)])
      : [["", "No collateral lines", "", "", ""]],
    { rowH: n <= 8 ? 16 : n <= 12 ? 14 : 12.5, total: n ? ["", "Total value of securities pledged", "", "", amount(pledged)] : null },
  );

  // Schedule 2: the penal interest and the interest condition structure, from the template.
  section("Schedule 2 - Penal interest and interest conditions");
  const LABEL_W = 150;
  (template.interestStructure || []).forEach((r) => {
    const penal = r.body.includes("{{penal_interest}}");
    const [before, after = ""] = r.body.split("{{penal_interest}}");
    const runs = penal
      ? [[fillClause(before, v.fields), "F1"], [v.fields.penal_interest, "F2", WARN_TEXT], [fillClause(after, v.fields), "F1"]]
      : [[fillClause(r.body, v.fields), "F1"]];
    const lines = wrapRuns(runs, R - L - LABEL_W - 16);
    const h = Math.max(18, LEADING * lines.length + 6);
    need(h);
    doc.rect(L, y, LABEL_W, h, penal ? KEY : TINT);
    if (penal) doc.rect(L + LABEL_W, y, R - L - LABEL_W, h, KEY);
    doc.text(L + 8, y + h / 2 + 3, clip(r.label, LABEL_W - 14, "F2", SIZE), { font: "F2", size: SIZE, rgb: penal ? WARN_TEXT : NAVY });
    let ty = y + (h - LEADING * lines.length) / 2 + 8.5;
    for (const line of lines) {
      let x = L + LABEL_W + 8;
      for (const [w, font, rgb] of line) {
        doc.text(x, ty, w, { font, size: SIZE, rgb });
        x += textWidth(`${w} `, font, SIZE);
      }
      ty += LEADING;
    }
    doc.line(L, y + h, R, y + h, { rgb: [0.85, 0.88, 0.92], width: 0.5 });
    y += h;
  });
  y += 12;

  // Schedule 3: the fees and charges, with their total.
  section("Schedule 3 - Fees and charges", "GST extra, as applicable");
  if (!v.fees.length) {
    paragraph([["None.", "F1"]]);
  } else {
    table(
      [
        { t: "Fee or charge", w: 335 },
        { t: `Amount (${cur})`, w: 160, right: true, bold: true },
      ],
      v.fees.map((f) => [f.name, f.amount == null ? "-" : amount(f.amount)]),
      { rowH: 16, total: v.fees.length > 1 ? ["Total fees and charges", amount(feeTotal)] : null },
    );
  }
  y += 8;

  // The Borrower's signature: one column, its signing area left empty for the portal's stamp.
  need(SIGN_BLOCK_H);
  doc.text(L, y, "Signed by the Borrower on the date written below.", { size: 9 });
  y += 22;
  doc.text(L, y, clip(`For ${v.borrower.name}`, 260, "F2", 9), { font: "F2", size: 9 });
  const boxTop = y + 8;
  signatureBlock = { page, x: L, y: Math.round((H - boxTop - SIGN_BOX_H) * 100) / 100, width: SIGN_BOX_W, height: SIGN_BOX_H };
  const base = boxTop + SIGN_BOX_H + 4;
  doc.line(L, base, L + SIGN_BOX_W, base, { rgb: [0.45, 0.45, 0.45] });
  doc.text(L, base + 12, "Signature", { size: 8 });
  doc.text(L, base + 26, clip(`Name: ${v.borrower.name}`, 300, "F1", 9), { size: 9 });
  doc.text(L, base + 40, `Customer No.: ${v.borrower.customerNo}`, { size: 9 });
  doc.text(L, base + 54, "Date:", { size: 9 });
  y = base + 70;

  return { doc, pages: page, signatureBlock };
}

/* The agreement's bytes and where the Borrower signs. */
export function agreementPdf(template, values) {
  if (!template?.clauses?.length) throw new Error("The agreement template has no clauses (config/sanction-agreement-template.json).");
  const first = layout(template, values, 0);
  const { doc, pages, signatureBlock } = layout(template, values, first.pages);
  return { bytes: doc.bytes(), signatureBlock, pageCount: pages };
}

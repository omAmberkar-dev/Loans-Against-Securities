/*
 * The Sanction Dossier PDF (human, 2026-11-19), in the layout of the business's sample
 * sanction_dossier_sample.png: the memo's header with a status pill; a row of figures (sanction limit,
 * collateral value, LTV, additional interest, fees, request id); then cards, two to a row where the
 * sample has them: Sanction Overview | Financial Terms, Customer Details, Collateral Details, the
 * customer's documents (what the customer provided at onboarding, and any required one missing),
 * Fees & Charges | Approval, Recommendations | Terms and Conditions (no hand sign-off blocks); and on
 * every page "CONFIDENTIAL" with the Request Id and "Page x of y".
 *
 *   sanctionDossierPdf(m) → Uint8Array      m: dossierOf (sanctionMemo.js)
 *
 * Laid out twice: the first pass counts the pages, so every footer can say "of y". Pure: the server
 * (sap/sanction-agreement.mjs, kept in SAP on Approve) and the checker's screen build the same file.
 */
import { clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";
import { RECOMMENDATION, TERMS, amount, collateralTotals, dmy, sanctionDetails } from "./sanctionMemo.js";

const L = 30,
  R = 565,
  W = R - L,
  GAP = 8,
  HALF = (W - GAP) / 2,
  BOTTOM = 800;
const INK = [0.13, 0.13, 0.13],
  MUTED = [0.42, 0.42, 0.42],
  RULE = [0.86, 0.86, 0.86],
  BORDER = [0.72, 0.72, 0.72],
  BAND = [0.92, 0.92, 0.92],
  ZEBRA = [0.97, 0.97, 0.97],
  RED = [0.8, 0.13, 0.15],
  AMBER = [0.76, 0.5, 0.04],
  GREEN = [0.11, 0.5, 0.24],
  AMBER_SOFT = [1, 0.95, 0.8],
  GREEN_SOFT = [0.87, 0.95, 0.89],
  RED_SOFT = [0.99, 0.9, 0.9],
  SLATE = [0.55, 0.55, 0.55];

const units = (v) => (v == null ? "-" : new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(Number(v) || 0));
const money = (v) => (v == null ? "-" : amount(v));
const pct = (v) => (v === null || v === undefined || v === "" ? "-" : `${v}%`);
const unpad = (v) => String(v ?? "").trim().replace(/^0+(?=\d)/, "");

/* The figures across the top: [label, value, sub, colour of the top bar]. */
function tiles(m) {
  const lines = m.collateral || [];
  const t = m.collateralTotals || collateralTotals(lines);
  const ltvs = [...new Set(lines.map((l) => l.ltv).filter((v) => v != null))];
  const ltv =
    ltvs.length === 1 ? [`${ltvs[0]}%`, "on all securities"] : t.value ? [`${Math.round((t.maxLoan / t.value) * 10000) / 100}%`, "weighted"] : ["-", ""];
  const fees = m.fees || [];
  const feeTotal = fees.reduce((a, f) => a + (Number(f.amount) || 0), 0);
  return [
    ["Sanction limit", money(m.limit), m.currency || "INR", RED],
    ["Collateral value", money(t.value), `${lines.length} line${lines.length === 1 ? "" : "s"} · ${units(t.quantity)} qty`, SLATE],
    ["LTV", ltv[0], ltv[1], GREEN],
    ["Add. interest rate", pct(m.additionalRate), "p.a.", SLATE],
    ["Fees & charges", fees.length ? money(feeTotal) : "-", fees.length === 1 ? `Code ${fees[0].name}` : fees.length ? `${fees.length} fees` : "None", SLATE],
    ["Request Id", unpad(m.requestNo) || "-", m.sanctionNo ? `Sanction ${unpad(m.sanctionNo)}` : "Pending approval", AMBER],
  ];
}

/* The documents card's table rows and its summary, from dossierOf's `documents`. */
function documentRows(d) {
  if (!d) return { note: "The customer's documents could not be read from SAP.", rows: [] };
  const rows = d.rows || [];
  if (!rows.length) return { note: "No documents are on file in SAP for this customer.", rows: [] };
  const summary = d.requiredCount
    ? `${d.requiredProvided} of ${d.requiredCount} required documents provided · ${d.fileCount} file${d.fileCount === 1 ? "" : "s"} on file`
    : `${d.fileCount} file${d.fileCount === 1 ? "" : "s"} on file`;
  return { summary, complete: d.requiredProvided >= d.requiredCount, rows };
}

function render(m, total) {
  const doc = pdfDocument();
  let y = 0,
    page = 0;
  const ref = unpad(m.requestNo);

  const footer = () => {
    doc.line(L, 812, R, 812, { rgb: BORDER });
    doc.text(L, 824, "CONFIDENTIAL – For internal credit assessment only.", { size: 7, rgb: MUTED });
    doc.text(R, 824, `${ref ? `Request Id ${ref} · ` : ""}Page ${page} of ${total || "?"}`, { size: 7, align: "right", rgb: MUTED });
  };
  const newPage = () => {
    doc.page();
    page += 1;
    footer();
    y = 40;
    if (page > 1) {
      doc.text(L, y, clip(`${m.title || "Sanction Dossier"} · ${m.customerName || ""}`, W, "F2", 9), { font: "F2", size: 9, rgb: MUTED });
      y += 14;
    }
  };
  const room = (h) => {
    if (y + h > BOTTOM) newPage();
  };
  const box = (x, top, w, h, rgb = BORDER) => {
    doc.line(x, top, x + w, top, { rgb });
    doc.line(x, top + h, x + w, top + h, { rgb });
    doc.line(x, top, x, top + h, { rgb });
    doc.line(x + w, top, x + w, top + h, { rgb });
  };
  /* A pill with a word in it; `right`: its right edge at x. Returns its width. */
  const badge = (x, top, label, fg, bg, { right = false, size = 7 } = {}) => {
    const w = textWidth(label, "F2", size) + 14;
    const left = right ? x - w : x;
    doc.pill(left, top, w, size + 6, bg);
    doc.text(left + 7, top + size + 2, label, { font: "F2", size, rgb: fg });
    return w;
  };
  const card = (x, top, w, h, title) => {
    box(x, top, w, h);
    doc.rect(x, top, w, 20, BAND);
    doc.rect(x, top, 3, 20, RED);
    doc.text(x + 11, top + 14, title, { font: "F2", size: 10, rgb: INK });
  };

  /* Label / value rows; a value is a string or { text, badge: [label, fg, bg] }. */
  const ROW_PAD = 9,
    LEAD = 11;
  const valueLines = (v, width) => wrap(typeof v === "object" && v ? v.text : v || "-", width, "F2", 9);
  const kvHeight = (rows, w, labelW) => rows.reduce((a, [, v]) => a + Math.max(1, valueLines(v, w - labelW - 16).length) * LEAD + ROW_PAD, 0);
  const kv = (rows, x, top, w, labelW) => {
    let at = top;
    for (const [label, v] of rows) {
      const lines = valueLines(v, w - labelW - 16);
      doc.text(x + 8, at + 12, clip(label, labelW - 10, "F1", 9), { size: 9, rgb: INK });
      lines.forEach((t, i) => doc.text(x + labelW, at + 12 + i * LEAD, t, { font: "F2", size: 9, rgb: INK }));
      if (v && typeof v === "object" && v.badge) {
        const end = x + labelW + textWidth(lines.at(-1) || "", "F2", 9) + 6;
        badge(end, at + 4 + (lines.length - 1) * LEAD, ...v.badge);
      }
      at += Math.max(1, lines.length) * LEAD + ROW_PAD;
      doc.line(x + 8, at, x + w - 8, at, { rgb: RULE });
    }
    return at;
  };

  /* A table across a card: cols [{ title, w (share of the width), right }]; rows of cells; a cell may
     be { text, rgb } for a coloured word. `last`: a totals row, bold on grey. */
  const ROW_H = 16;
  const table = (cols, rows, x, top, w, { last = null } = {}) => {
    const inner = w - 16,
      left = x + 8;
    const widths = cols.map((c) => c.w * inner);
    const line = (cells, { bold = false, fill = null } = {}) => {
      if (fill) doc.rect(left, at, inner, ROW_H, fill);
      let cx = left;
      cols.forEach((c, i) => {
        const cell = cells[i];
        const s = cell && typeof cell === "object" ? cell.text : cell ?? "";
        const rgb = cell && typeof cell === "object" ? cell.rgb : INK;
        const font = bold || (cell && typeof cell === "object" && cell.bold) ? "F2" : "F1";
        const t = clip(s, widths[i] - 8, font, 8);
        if (c.right) doc.text(cx + widths[i] - 4, at + 11, t, { font, size: 8, align: "right", rgb });
        else doc.text(cx + 4, at + 11, t, { font, size: 8, rgb });
        cx += widths[i];
      });
      at += ROW_H;
      doc.line(left, at, left + inner, at, { rgb: RULE });
    };
    let at = top;
    line(cols.map((c) => c.title), { bold: true });
    doc.line(left, at, left + inner, at, { rgb: BORDER, width: 0.8 });
    for (const r of rows) line(r);
    if (last) line(last, { bold: true, fill: ZEBRA });
    return at;
  };
  const tableHeight = (rows, last) => (rows.length + 1 + (last ? 1 : 0)) * ROW_H;

  /* Two cards side by side, as tall as the taller. Each: { title, height, draw(x, top, w) }. */
  const pair = (a, b) => {
    const h = 20 + 6 + Math.max(a.height(HALF), b.height(HALF)) + 8;
    room(h);
    for (const [c, x] of [
      [a, L],
      [b, L + HALF + GAP],
    ]) {
      card(x, y, HALF, h, c.title);
      c.draw(x, y + 26, HALF);
    }
    y += h + GAP;
  };
  const full = (title, height, draw) => {
    const h = 20 + 6 + height + 8;
    room(h);
    card(L, y, W, h, title);
    draw(L, y + 26, W);
    y += h + GAP;
  };

  newPage();
  // Header: the logo, the template's title with the customer's name, the date and the status.
  doc.pill(L + 4, 30, 34, 9, RED);
  doc.pill(L + 4, 41, 26, 9, [0.92, 0.66, 0.1]);
  doc.pill(L + 4, 52, 22, 9, GREEN);
  doc.pill(L + 4, 63, 9, 9, SLATE);
  const mid = (L + R) / 2;
  doc.text(mid, 34, "Template", { font: "F2", size: 11, align: "center" });
  doc.text(mid, 52, clip((m.customerName || "").toUpperCase(), 300, "F2", 12), { font: "F2", size: 12, align: "center" });
  doc.text(mid, 70, m.title || "Sanction Dossier", { font: "F2", size: 11, align: "center" });
  const date = dmy(m.date);
  doc.text(R, 34, date, { font: "F2", size: 9, align: "right" });
  doc.text(R - textWidth(date, "F2", 9), 34, "Date : ", { size: 9, align: "right" });
  const approved = !!(m.sanctionNo || m.approvedOn);
  badge(R, 44, approved ? "APPROVED" : "PENDING APPROVAL", approved ? GREEN : AMBER, approved ? GREEN_SOFT : AMBER_SOFT, { right: true, size: 7.5 });
  doc.line(L, 87, R, 87, { rgb: SLATE });
  y = 96;

  // The figures.
  const T = tiles(m),
    TW = (W - 5 * 6) / 6,
    TH = 52;
  T.forEach(([label, value, sub, bar], i) => {
    const x = L + i * (TW + 6);
    box(x, y, TW, TH);
    doc.rect(x, y, TW, 3, bar);
    doc.text(x + 6, y + 15, clip(label.toUpperCase(), TW - 10, "F1", 6.5), { size: 6.5, rgb: MUTED });
    doc.text(x + 6, y + 32, clip(value, TW - 10, "F2", 11), { font: "F2", size: 11, rgb: INK });
    doc.text(x + 6, y + 45, clip(sub, TW - 10, "F1", 7), { size: 7, rgb: MUTED });
  });
  y += TH + GAP;

  let n = 0;
  const num = (t) => `${++n}. ${t}`;

  // Sanction Overview | Financial Terms
  const overview = [
    ["Customer Details", [m.customerNo, m.customerName].filter(Boolean).join(" - ")],
    ["Sanction Details", sanctionDetails(m)],
    ["Product Category", m.productCategory],
    ["Product Type", m.productType],
  ];
  const terms = [
    ["Sanction Limit Amount", amount(m.limit)],
    ["Currency", m.currency || "INR"],
    ["Sanction Start Date", dmy(m.startDate)],
    ["Sanction End Date", dmy(m.endDate)],
    ["Additional Interest Rate", pct(m.additionalRate)],
  ];
  const LW = 112;
  pair(
    { title: num("Sanction Overview"), height: (w) => kvHeight(overview, w, LW), draw: (x, top, w) => kv(overview, x, top, w, LW) },
    { title: num("Financial Terms"), height: (w) => kvHeight(terms, w, LW), draw: (x, top, w) => kv(terms, x, top, w, LW) },
  );

  // Customer Details: two columns of pairs, the address across.
  if (m.customerDetails?.length) {
    const wideKeys = new Set(["Address"]);
    const cols = m.customerDetails.filter(([k]) => !wideKeys.has(k));
    const wide = m.customerDetails.filter(([k]) => wideKeys.has(k));
    const half = Math.ceil(cols.length / 2);
    const left = cols.slice(0, half),
      right = cols.slice(half);
    const CW = W / 2,
      CL = 92;
    const height = Math.max(kvHeight(left, CW, CL), kvHeight(right, CW, CL)) + kvHeight(wide, W, CL);
    full(num("Customer Details"), height, (x, top, w) => {
      const a = kv(left, x, top, CW, CL);
      const b = kv(right, x + CW, top, CW, CL);
      kv(wide, x, Math.max(a, b), w, CL);
    });
  }

  // Collateral Details
  const lines = m.collateral || [];
  const COLL = [
    { title: "Type", w: 0.08 },
    { title: "Security", w: 0.27 },
    { title: "Ticker", w: 0.12 },
    { title: "Quantity", w: 0.09, right: true },
    { title: "Value/unit", w: 0.11, right: true },
    { title: "Total value", w: 0.13, right: true },
    { title: "LTV %", w: 0.08, right: true },
    { title: "Max loan", w: 0.12, right: true },
  ];
  const t = m.collateralTotals || collateralTotals(lines);
  const collRows = lines.map((c) => [c.type, c.security, c.ticker || "-", units(c.quantity), money(c.unitValue), money(c.value), pct(c.ltv), money(c.maxLoan)]);
  const collLast = lines.length ? ["Total", `${lines.length} line${lines.length === 1 ? "" : "s"}`, "", units(t.quantity), "", money(t.value), "", money(t.maxLoan)] : null;
  full(num("Collateral Details"), lines.length ? tableHeight(collRows, collLast) : 20, (x, top, w) => {
    if (lines.length) table(COLL, collRows, x, top, w, { last: collLast });
    else doc.text(x + 8, top + 12, "No collateral lines recorded.", { size: 9, rgb: MUTED });
  });

  // Customer Documents: what the customer provided at onboarding, and any required one missing.
  if ("documents" in m) {
    const d = documentRows(m.documents);
    const DOCS = [
      { title: "#", w: 0.05 },
      { title: "Document", w: 0.3 },
      { title: "File name", w: 0.33 },
      { title: "Version", w: 0.08 },
      { title: "Uploaded on", w: 0.12 },
      { title: "Status", w: 0.12 },
    ];
    const rows = d.rows.map((r, i) => [
      String(i + 1),
      { text: r.type, bold: true, rgb: INK },
      r.fileName || "-",
      r.version || "-",
      dmy(r.uploadedOn) || "-",
      r.provided ? { text: "Provided", rgb: GREEN, bold: true } : { text: r.required ? "Not provided" : "-", rgb: RED, bold: true },
    ]);
    const head = d.summary ? 20 : 0;
    full(num("Customer Documents"), d.rows.length ? head + tableHeight(rows) : 20, (x, top, w) => {
      if (!d.rows.length) {
        doc.text(x + 8, top + 12, d.note, { size: 9, rgb: MUTED });
        return;
      }
      doc.text(x + 8, top + 11, d.summary, { size: 8.5, rgb: INK });
      badge(x + w - 8, top + 2, d.complete ? "KYC COMPLETE" : "KYC INCOMPLETE", d.complete ? GREEN : RED, d.complete ? GREEN_SOFT : RED_SOFT, { right: true });
      table(DOCS, rows, x, top + head, w);
    });
  }

  // Fees & Charges | Approval
  const fees = m.fees || [];
  const FEES = [
    { title: "Fee code", w: 0.6 },
    { title: `Amount (${m.currency || "INR"})`, w: 0.4, right: true },
  ];
  const feeRows = fees.map((f) => [f.name, money(f.amount)]);
  const feeLast = fees.length ? ["Total", money(fees.reduce((a, f) => a + (Number(f.amount) || 0), 0))] : null;
  const approval = (m.approval || []).map(([k, v]) => (k === "Approved on" && !v ? [k, { text: "-", badge: ["AWAITED", AMBER, AMBER_SOFT] }] : [k, v]));
  const ALW = 112;
  if (m.fees || m.approval)
    pair(
      {
        title: num("Fees & Charges"),
        height: () => (fees.length ? tableHeight(feeRows, feeLast) : 20),
        draw: (x, top, w) => (fees.length ? table(FEES, feeRows, x, top, w, { last: feeLast }) : doc.text(x + 8, top + 12, "None.", { size: 9, rgb: MUTED })),
      },
      { title: num("Approval"), height: (w) => kvHeight(approval, w, ALW), draw: (x, top, w) => kv(approval, x, top, w, ALW) },
    );

  // Recommendations | Terms and Conditions
  const P = 9,
    PL = 12.5;
  const recLines = (w) => wrap(RECOMMENDATION, w - 16, "F1", P);
  const termItems = TERMS.map((s) => {
    const mm = /^(\d+\.)\s*(.*)$/.exec(s);
    return mm ? [mm[1], mm[2]] : ["•", s];
  });
  const termHeight = (w) => termItems.reduce((a, [, s]) => a + wrap(s, w - 34, "F1", P).length * PL + 3, 0);
  pair(
    {
      title: num("Recommendations"),
      height: (w) => recLines(w).length * PL + 22,
      draw: (x, top, w) => {
        const ls = recLines(w);
        ls.forEach((s, i) => doc.text(x + 8, top + 10 + i * PL, s, { size: P, rgb: INK }));
        badge(x + 8, top + 6 + ls.length * PL, "RECOMMENDED FOR APPROVAL", GREEN, GREEN_SOFT);
      },
    },
    {
      title: num("Terms and Conditions"),
      height: termHeight,
      draw: (x, top, w) => {
        let at = top + 10;
        for (const [k, s] of termItems) {
          doc.text(x + 10, at, k, { size: P, rgb: INK });
          wrap(s, w - 34, "F1", P).forEach((t, i) => doc.text(x + 24, at + i * PL, t, { size: P, rgb: INK }));
          at += wrap(s, w - 34, "F1", P).length * PL + 3;
        }
      },
    },
  );

  // No hand sign-off blocks (human, 2026-11-19): the Approval card already names the checker and date.
  return { doc, pages: page };
}

export function sanctionDossierPdf(m) {
  const { pages } = render(m, 0);
  return render(m, pages).doc.bytes();
}

/*
 * The Statement of Account PDF (human, 2026-11-19: the screen's Export gives a PDF, "similar to the
 * UI"): the statement as the screen shows it, on landscape A4 pages in the app's own PDF writer
 * (utils/pdf.js: no library, the PDF's Helvetica). The first page has the title band, the account card
 * (customer, loan account, the period as a span), the base figures; the table runs over as many pages
 * as it needs, its headings repeated, each entry with its type pill and its balance movement; the last
 * page has the notes and the three summary cards; every page the disclaimer and "Page n of N". Colours
 * are the app's tokens (tokens.css). Amounts in rupees, or in crores (`unit`); the rupee sign is not in
 * the writer's WinAnsi set, so amounts are headed "INR". Pure: no browser needed.
 *
 *   statementPdf(report, { unit: "actual" | "crores" }) → Uint8Array
 */
import { A4, clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";

const PAGE = { width: A4.height, height: A4.width };
const M = 28,
  W = PAGE.width - 2 * M,
  ROW = 16,
  THEAD = 28,
  FOOT = 42;
/* tokens.css, as 0..1 RGB. */
const C = {
  blue: [0.07, 0.396, 0.784],
  soft: [0.918, 0.953, 1],
  tint: [0.865, 0.922, 0.988],
  head: [0.929, 0.957, 0.988],
  line: [0.9, 0.92, 0.95],
  rule: [0.82, 0.85, 0.9],
  text: [0.133, 0.208, 0.298],
  mute: [0.388, 0.463, 0.565],
  green: [0.18, 0.608, 0.357],
  red: [0.84, 0.27, 0.27],
  white: [1, 1, 1],
  open: [0.965, 0.975, 0.99],
  close: [0.9, 0.968, 0.93],
  greenSoft: [0.89, 0.96, 0.92],
};
/* An entry's type pill, as the screen's. */
const KIND = {
  disbursement: { label: "Disbursement", fg: C.blue, bg: C.tint },
  interest: { label: "Interest", fg: [0.5, 0.38, 0], bg: [1, 0.95, 0.78] },
  charge: { label: "Charge", fg: [0.5, 0.38, 0], bg: [1, 0.95, 0.78] },
  principal: { label: "Due", fg: C.mute, bg: [0.93, 0.94, 0.96] },
  penal: { label: "Penal", fg: C.red, bg: [0.99, 0.9, 0.9] },
  repayment: { label: "Receipt", fg: C.green, bg: C.greenSoft },
};
const PILL_SIZE = 5.8;

const iso = /^(\d{4})-(\d{2})-(\d{2})/;
export const dmy = (v) => (iso.test(v || "") ? String(v).replace(iso, "$3-$2-$1") : "");
/* Under a year in months; from a year in years and the months over. */
export function tenureText(months) {
  if (!months) return "-";
  const unit = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const years = Math.floor(months / 12),
    rest = months % 12;
  return years ? [unit(years, "Year"), rest && unit(rest, "Month")].filter(Boolean).join(" ") : unit(rest, "Month");
}
const grouped = (v, min, max) => v.toLocaleString("en-IN", { minimumFractionDigits: min, maximumFractionDigits: max });
const amountOf = (v, unit) => (!v ? "-" : unit === "crores" ? grouped(v / 1e7, 2, 4) : grouped(v, 2, 2));
const full = (v) => grouped(Number(v) || 0, 2, 2);
const days = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000) + 1;
const initialsOf = (name) =>
  String(name || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");

const COLS = [
  { key: "date", label: "Date", text: true },
  { key: "particulars", label: "Particulars", text: true, max: 190 },
  { key: "reference", label: "Reference", text: true, max: 110 },
  { key: "due", label: "Due" },
  { key: "disbursed", group: "Principal", label: "Disbursed" },
  { key: "principalRepaid", group: "Principal", label: "Repaid" },
  { key: "principal", group: "Principal", label: "Closing" },
  { key: "interestCharged", group: "Interest", label: "Charged" },
  { key: "interestRepaid", group: "Interest", label: "Repaid" },
  { key: "penalCharged", group: "Penal Interest", label: "Charged" },
  { key: "penalRepaid", group: "Penal Interest", label: "Repaid" },
  { key: "chargesCharged", group: "Other Charges", label: "Charged" },
  { key: "chargesRepaid", group: "Other Charges", label: "Repaid" },
  { key: "total", label: "Total Outstanding" },
  { key: "movement", label: "Movement" },
];
/* The largest size from `max` down to `min` at which `s` fits `width`. */
const fit = (s, width, font, max, min) => {
  let size = max;
  while (size > min && textWidth(s, font, size) > width) size -= 0.5;
  return size;
};
const isEntry = (l) => l.kind !== "open" && l.kind !== "close";
const signed = (v, unit) => (v ? `${v > 0 ? "+" : "-"}${amountOf(Math.abs(v), unit)}` : "-");

/* The table's lines as strings, per column: the opening balance, every entry, the closing balance. */
function lines(r, unit) {
  const numeric = COLS.filter((c) => !c.text);
  const entries = r.rows.map((x) => ({
    kind: x.kind,
    move: x.movement,
    cells: {
      date: dmy(x.date),
      particulars: x.particulars + (x.approximate ? " ~" : ""),
      reference: x.reference || "",
      ...Object.fromEntries(numeric.map((c) => [c.key, amountOf(x[c.key], unit)])),
      principal: amountOf(x.balance.principal, unit),
      total: amountOf(x.balance.total, unit),
      movement: signed(x.movement, unit),
    },
  }));
  const dash = Object.fromEntries(numeric.map((c) => [c.key, "-"]));
  return [
    { kind: "open", cells: { ...dash, date: dmy(r.period.from), particulars: "Opening balance", reference: "", principal: amountOf(r.opening.principal, unit), total: amountOf(r.opening.total, unit) } },
    ...entries,
    {
      kind: "close",
      move: r.totals.movement,
      cells: {
        ...Object.fromEntries(numeric.map((c) => [c.key, amountOf(r.totals[c.key], unit)])),
        date: dmy(r.period.to),
        particulars: "Closing balance",
        reference: "",
        principal: amountOf(r.closing.principal, unit),
        total: amountOf(r.closing.total, unit),
        movement: signed(r.totals.movement, unit),
      },
    },
  ];
}

/* Column widths for the largest type size at which the table fits the page width; the rest of the
   width, if any, goes to Particulars and Reference. */
function layout(table) {
  const PAD = 7;
  const pills = Math.max(...table.filter(isEntry).map((l) => textWidth(KIND[l.kind].label, "F2", PILL_SIZE) + 8), 0);
  for (let size = 7.5; size >= 4.5; size -= 0.5) {
    const widths = COLS.map((c) => {
      const need = Math.max(
        textWidth(c.label, "F2", size),
        ...table.map((l) => textWidth(l.cells[c.key], isEntry(l) ? "F1" : "F2", size) + (c.key === "particulars" && isEntry(l) ? pills + 4 : 0)),
      );
      return Math.min(c.max ?? Infinity, need) + PAD;
    });
    const total = widths.reduce((a, b) => a + b, 0);
    if (total <= W || size === 4.5) {
      const spare = Math.max(0, W - total);
      widths[1] += spare * 0.6;
      widths[2] += spare * 0.4;
      // At the smallest size a still-too-wide table is scaled, its text clipped.
      const scale = total > W ? W / total : 1;
      return { size, widths: widths.map((w) => w * scale) };
    }
  }
}

export function statementPdf(r, { unit = "actual" } = {}) {
  const doc = pdfDocument({ width: PAGE.width, height: PAGE.height });
  const table = lines(r, unit);
  const { size, widths } = layout(table);
  const xs = widths.reduce((acc, w, i) => [...acc, acc[i] + w], [M]);
  const acct = r.account;
  const right = PAGE.width - M;
  const bottom = PAGE.height - FOOT;
  const BAND = { top: 22, h: 34 },
    CARD = { top: 64, h: 58 },
    KPI = { top: 130, h: 54 },
    TABLE_FIRST = 214,
    TABLE_NEXT = 58;
  const SUMMARY = 24 + 5 * ROW + 12;
  const notes = [r.notes.penal && `Penal interest: ${r.notes.penal}`, r.notes.approximate, r.notes.history].filter(Boolean).flatMap((n) => wrap(n, W, "F1", 7));

  const T = (x, top, s, o = {}) => doc.text(x, top, s, { rgb: C.text, ...o });
  const label = (x, top, s, o = {}) => T(x, top, s, { size: 7.5, rgb: C.mute, ...o });

  // Which rows go on which page, and whether the summaries need a page of their own.
  const capacity = (top) => Math.max(1, Math.floor((bottom - top - THEAD) / ROW));
  const pages = [];
  const rest = [...table];
  while (rest.length) pages.push(rest.splice(0, capacity(pages.length ? TABLE_NEXT : TABLE_FIRST)));
  const lastTop = pages.length > 1 ? TABLE_NEXT : TABLE_FIRST;
  const endOfRows = lastTop + THEAD + pages.at(-1).length * ROW;
  const need = (notes.length ? notes.length * 9 + 8 : 0) + SUMMARY;
  if (endOfRows + 14 + need > bottom) pages.push([]);
  const count = pages.length;

  /* ── Page furniture ── */
  const band = (first) => {
    const h = first ? BAND.h : 28,
      top = first ? BAND.top : 18;
    doc.roundRect(M, top, W, h, 6, { fill: C.soft, stroke: C.line });
    doc.roundRect(M, top, 3, h, 1.5, { fill: C.blue });
    const s = first ? 24 : 20;
    doc.roundRect(M + 12, top + (h - s) / 2, s, s, 5, { fill: C.blue });
    // a page with two lines of text, in white
    const px = M + 12 + s * 0.29,
      py = top + (h - s) / 2 + s * 0.2;
    doc.roundRect(px, py, s * 0.42, s * 0.6, 1.5, { stroke: C.white, lw: 1 });
    doc.line(px + s * 0.09, py + s * 0.22, px + s * 0.33, py + s * 0.22, { rgb: C.white, width: 0.9 });
    doc.line(px + s * 0.09, py + s * 0.37, px + s * 0.33, py + s * 0.37, { rgb: C.white, width: 0.9 });
    T(M + 12 + s + 10, top + (first ? 15 : 13), "Statement of Account", { font: "F2", size: first ? 13 : 11 });
    label(M + 12 + s + 10, top + (first ? 27 : 23), `Facility ${acct.sanctionNo}`, { size: 8 });
    if (first) T(right - 12, top + 20, "LAS Central", { font: "F2", size: 9, align: "right", rgb: C.mute });
    else T(right - 12, top + 17, `${clip(acct.customerName || "", 260, "F2", 8.5)}  |  ${dmy(r.period.from)} to ${dmy(r.period.to)}`, { font: "F2", size: 8.5, align: "right" });
  };

  const accountCard = () => {
    doc.roundRect(M, CARD.top, W, CARD.h, 7, { fill: C.white, stroke: C.line });
    const w1 = W * 0.36,
      w2 = W * 0.25;
    const mid = CARD.top + CARD.h / 2;
    doc.line(M + w1, CARD.top + 10, M + w1, CARD.top + CARD.h - 10, { rgb: C.line });
    doc.line(M + w1 + w2, CARD.top + 10, M + w1 + w2, CARD.top + CARD.h - 10, { rgb: C.line });
    // who: an avatar of initials, the name, the customer number
    doc.circle(M + 38, mid, 19, { fill: C.soft });
    doc.circle(M + 38, mid, 16, { fill: C.tint, stroke: [0.62, 0.78, 0.96], lw: 0.6 });
    T(M + 38, mid + 4, initialsOf(acct.customerName), { font: "F2", size: 11, align: "center", rgb: C.blue });
    label(M + 66, CARD.top + 19, "Customer");
    T(M + 66, CARD.top + 34, clip(acct.customerName || "-", w1 - 80, "F2", 12), { font: "F2", size: 12 });
    if (acct.customerNo) label(M + 66, CARD.top + 47, `Customer No. ${acct.customerNo}`);
    // which account: the number as a pill
    const x2 = M + w1 + 22;
    label(x2, CARD.top + 19, "Loan Account No.");
    const chip = textWidth(acct.sanctionNo, "F2", 11) + 22;
    doc.roundRect(x2, CARD.top + 24, chip, 17, 8.5, { fill: C.soft, stroke: [0.62, 0.78, 0.96] });
    T(x2 + chip / 2, CARD.top + 36, acct.sanctionNo, { font: "F2", size: 11, align: "center", rgb: C.blue });
    label(x2, CARD.top + 52, `${acct.drawdowns} ${acct.drawdowns === 1 ? "drawdown" : "drawdowns"} | ${acct.currency || "INR"}`);
    // which period: the first day, how long, the last day
    const x3 = M + w1 + w2 + 22,
      w3 = W - w1 - w2 - 44;
    label(x3, CARD.top + 19, "Statement Period");
    const a = dmy(r.period.from),
      b = dmy(r.period.to),
      dw = textWidth(a, "F2", 12);
    doc.circle(x3 + 3, CARD.top + 33, 3.2, { fill: C.blue });
    T(x3 + 11, CARD.top + 38, a, { font: "F2", size: 12 });
    doc.circle(x3 + w3 - dw - 8, CARD.top + 33, 3.2, { fill: C.green });
    T(x3 + w3, CARD.top + 38, b, { font: "F2", size: 12, align: "right" });
    const lx1 = x3 + 11 + dw + 8,
      lx2 = x3 + w3 - dw - 18;
    doc.line(lx1, CARD.top + 33, lx2, CARD.top + 33, { rgb: [0.62, 0.78, 0.96], width: 1, dash: [2.5, 2.5] });
    const dn = `${days(r.period.from, r.period.to).toLocaleString("en-IN")} days`,
      pw = textWidth(dn, "F2", 7) + 14;
    doc.roundRect((lx1 + lx2) / 2 - pw / 2, CARD.top + 27, pw, 12, 6, { fill: C.white, stroke: C.line });
    T((lx1 + lx2) / 2, CARD.top + 35.5, dn, { font: "F2", size: 7, align: "center", rgb: C.mute });
  };

  /* A small drawn icon, centred at (cx, cy), in the badge's blue. */
  const icon = (kind, cx, cy) => {
    const s = { stroke: C.blue, lw: 1 },
      ln = (x1, y1, x2, y2) => doc.line(cx + x1, cy + y1, cx + x2, cy + y2, { rgb: C.blue, width: 1 });
    if (kind === "coins") {
      doc.circle(cx - 1.5, cy + 1.5, 4.8, s);
      doc.circle(cx + 1.5, cy - 1.5, 4.8, { ...s, fill: C.tint });
    } else if (kind === "calendar") {
      doc.roundRect(cx - 6, cy - 5.5, 12, 11, 2, s);
      ln(-6, -2, 6, -2);
      ln(-3, -7, -3, -4);
      ln(3, -7, 3, -4);
      ln(-3, 2, 3, 2);
    } else if (kind === "percent") {
      T(cx, cy + 4, "%", { font: "F2", size: 12, align: "center", rgb: C.blue });
    } else if (kind === "clock") {
      doc.circle(cx, cy, 6.2, s);
      ln(0, 0, 0, -3.6);
      ln(0, 0, 2.8, 1);
    } else {
      // repeat: two opposed arrows
      ln(-5.5, -2.8, 5.5, -2.8);
      ln(5.5, -2.8, 3, -5);
      ln(5.5, -2.8, 3, -0.6);
      ln(5.5, 2.8, -5.5, 2.8);
      ln(-5.5, 2.8, -3, 0.6);
      ln(-5.5, 2.8, -3, 5);
    }
  };
  const kpis = () => {
    doc.roundRect(M, KPI.top, W, KPI.h, 7, { fill: C.white, stroke: C.line });
    const items = [
      ["coins", "Sanctioned Amount", `INR ${full(acct.sanctioned)}`, ""],
      ["calendar", "Disbursed Amount", `INR ${full(acct.disbursed)}`, `${acct.drawdowns} ${acct.drawdowns === 1 ? "drawdown" : "drawdowns"}`],
      ["percent", "Interest Rate (p.a.)", acct.rate === null || acct.rate === undefined ? "-" : `${acct.rate.toFixed(2)}%`, acct.rateType ? `(${acct.rateType}${acct.rateMixed ? ", weighted average" : ""})` : ""],
      ["clock", "Tenure", tenureText(acct.tenureMonths), acct.endDate ? `Ends ${dmy(acct.endDate)}` : ""],
      ["repeat", "Repayment Frequency", acct.repaymentFrequency || "-", ""],
    ];
    const w = W / items.length;
    items.forEach(([ic, lab, value, note], i) => {
      const x = M + i * w;
      if (i) doc.line(x, KPI.top + 8, x, KPI.top + KPI.h - 8, { rgb: C.line });
      doc.circle(x + 26, KPI.top + KPI.h / 2, 14, { fill: C.soft });
      icon(ic, x + 26, KPI.top + KPI.h / 2);
      label(x + 48, KPI.top + 17, lab, { size: 8 });
      T(x + 48, KPI.top + 33, value, { font: "F2", size: fit(value, w - 56, "F2", 12, 7.5) });
      if (note) label(x + 48, KPI.top + 45, clip(note, w - 56, "F1", 7.5));
    });
  };

  const sectionTitle = (top) => {
    doc.roundRect(M, top - 10, 9, 11, 1.5, { stroke: C.blue, lw: 1 });
    doc.line(M + 2.2, top - 6.5, M + 6.8, top - 6.5, { rgb: C.blue, width: 0.8 });
    doc.line(M + 2.2, top - 3.5, M + 6.8, top - 3.5, { rgb: C.blue, width: 0.8 });
    T(M + 15, top, `Transaction Summary (INR${unit === "crores" ? " crores" : ""})`, { font: "F2", size: 11 });
  };

  /* ── The table ── */
  const tableHead = (top) => {
    doc.roundRect(M, top, W, THEAD, 5, { fill: C.head });
    for (const c of COLS) {
      if (c.group) continue;
      const i = COLS.indexOf(c),
        x0 = xs[i],
        x1 = xs[i + 1],
        rt = !c.text;
      const lab = wrap(c.label, x1 - x0 - 6, "F2", size);
      lab.slice(0, 2).forEach((t, k) => T(rt ? x1 - 3 : x0 + 3, top + (lab.length > 1 ? 11 + k * 9 : 17), t, { font: "F2", size, ...(rt && { align: "right" }) }));
    }
    for (const g of [...new Set(COLS.map((c) => c.group).filter(Boolean))]) {
      const idx = COLS.map((c, i) => (c.group === g ? i : -1)).filter((i) => i >= 0);
      const x0 = xs[idx[0]],
        x1 = xs[idx.at(-1) + 1];
      T((x0 + x1) / 2, top + 10, g, { font: "F2", size, align: "center" });
      doc.line(x0 + 3, top + 14, x1 - 3, top + 14, { rgb: C.rule });
      idx.forEach((i) => T(xs[i + 1] - 3, top + 23.5, COLS[i].label, { font: "F2", size, align: "right", rgb: C.mute }));
    }
  };
  const rowAt = (top, l) => {
    if (l.kind === "close") doc.rect(M, top, W, ROW, C.close);
    else if (l.kind === "open") doc.rect(M, top, W, ROW, C.open);
    const font = isEntry(l) ? "F1" : "F2";
    COLS.forEach((c, i) => {
      const w = xs[i + 1] - xs[i] - 5;
      if (c.key === "particulars" && isEntry(l)) {
        const k = KIND[l.kind],
          pw = textWidth(k.label, "F2", PILL_SIZE) + 8;
        doc.roundRect(xs[i] + 3, top + (ROW - 9.5) / 2, pw, 9.5, 4.75, { fill: k.bg });
        doc.text(xs[i] + 3 + pw / 2, top + ROW / 2 + 2.1, k.label, { font: "F2", size: PILL_SIZE, align: "center", rgb: k.fg });
        T(xs[i] + 3 + pw + 4, top + ROW - 5, clip(l.cells.particulars, w - pw - 4, font, size), { font, size });
        return;
      }
      const text = clip(l.cells[c.key], w, font, size);
      // The movement is coloured: owed more (red), owed less (green).
      const rgb = c.key === "movement" && l.move ? (l.move > 0 ? C.red : C.green) : c.key === "reference" ? C.mute : C.text;
      T(c.text ? xs[i] + 3 : xs[i + 1] - 3, top + ROW - 5, text, { font: c.key === "total" ? "F2" : font, size, rgb, ...(!c.text && { align: "right" }) });
    });
    doc.line(M, top + ROW, M + W, top + ROW, { rgb: C.line, width: 0.4 });
  };

  /* ── Summaries ── */
  const summaries = (top) => {
    const gap = 12,
      w = (W - 2 * gap) / 3;
    const frame = (i, title, ic) => {
      const x = M + i * (w + gap);
      doc.roundRect(x, top, w, SUMMARY, 7, { fill: C.white, stroke: C.line });
      doc.circle(x + 18, top + 16, 8, { fill: C.soft });
      icon(ic, x + 18, top + 16);
      T(x + 32, top + 20, title, { font: "F2", size: 10 });
      return x;
    };
    const card = (i, title, ic, rows, tone) => {
      const x = frame(i, title, ic);
      rows.forEach(([lab, value], k) => {
        const y = top + 34 + k * ROW;
        const total = k === rows.length - 1;
        if (total) doc.roundRect(x + 8, y - 3, w - 16, ROW, 4, { fill: tone });
        T(x + 14, y + 8, clip(lab, w * 0.55, total ? "F2" : "F1", 8), { size: 8, ...(total && { font: "F2" }) });
        T(x + w - 14, y + 8, value, { size: 8, align: "right", ...(total && { font: "F2" }) });
        if (!total && k < rows.length - 2) doc.line(x + 12, y + ROW - 2, x + w - 12, y + ROW - 2, { rgb: C.line, width: 0.4 });
      });
    };
    const o = r.summary.outstanding,
      c = r.summary.recovered,
      inr = (v) => `INR ${full(v)}`;
    card(0, "Outstanding Summary", "clock", [["Closing Principal", inr(o.principal)], ["Normal Interest Outstanding", inr(o.interest)], ["Penal Interest Outstanding", inr(o.penal)], ["Other Charges Outstanding", inr(o.charges)], ["Total Outstanding", inr(o.total)]], C.tint);
    card(1, "Repayment Summary", "repeat", [["Principal Repaid Till Date", inr(c.principal)], ["Interest Recovered Till Date", inr(c.interest)], ["Penal Interest Recovered", inr(c.penal)], ["Other Charges Recovered", inr(c.charges)], ["Total Recovered", inr(c.total)]], C.greenSoft);
    const x = frame(2, "Key UTR / Invoice References", "coins");
    const refs = r.references.slice(0, 4);
    doc.roundRect(x + 8, top + 31, w - 16, 14, 3, { fill: C.head });
    T(x + 14, top + 41, "Type", { font: "F2", size: 7.5, rgb: C.mute });
    T(x + w * 0.4, top + 41, "Reference No.", { font: "F2", size: 7.5, rgb: C.mute });
    if (!refs.length) label(x + 14, top + 60, "No references in this period.", { size: 8 });
    refs.forEach((q, k) => {
      const y = top + 48 + k * 14;
      T(x + 14, y + 8, q.type, { size: 8 });
      T(x + w * 0.4, y + 8, clip(q.reference, w * 0.6 - 18, "F1", 8), { size: 8 });
      doc.line(x + 12, y + 12, x + w - 12, y + 12, { rgb: C.line, width: 0.4 });
    });
  };

  const footer = (n) => {
    doc.line(M, PAGE.height - 34, right, PAGE.height - 34, { rgb: C.line });
    doc.circle(M + 6, PAGE.height - 22, 5.5, { fill: C.mute });
    doc.text(M + 6, PAGE.height - 20, "i", { font: "F2", size: 7, align: "center", rgb: C.white });
    const note = wrap("This statement is for information purposes only. Amounts are in Indian Rupees (INR)" + (unit === "crores" ? ", shown in crores" : "") + " and are rounded to two decimal places. In case of any discrepancy, please contact your Relationship Manager.", W - 110, "F1", 6.5);
    note.slice(0, 2).forEach((t, k) => label(M + 18, PAGE.height - 21 + k * 8, t, { size: 6.5 }));
    label(right, PAGE.height - 21, `Page ${n} of ${count}`, { size: 7, align: "right" });
  };

  pages.forEach((chunk, p) => {
    doc.page();
    band(p === 0);
    if (p === 0) {
      accountCard();
      kpis();
    }
    let y = p === 0 ? TABLE_FIRST : TABLE_NEXT;
    if (chunk.length) {
      if (p === 0) sectionTitle(y - 8);
      tableHead(y);
      y += THEAD;
      chunk.forEach((l) => {
        rowAt(y, l);
        y += ROW;
      });
      // The table's frame, over its rows.
      doc.roundRect(M, (p === 0 ? TABLE_FIRST : TABLE_NEXT), W, y - (p === 0 ? TABLE_FIRST : TABLE_NEXT), 5, { stroke: C.line });
    }
    if (p === count - 1) {
      y += 14;
      notes.forEach((t) => {
        label(M, y, t, { size: 7 });
        y += 9;
      });
      summaries(y + (notes.length ? 2 : 0));
    }
    footer(p + 1);
  });
  return doc.bytes();
}

export const statementFileName = (r) => `Statement_of_Account_${r.account.sanctionNo}_${r.period.from}_to_${r.period.to}.pdf`;

/*
 * One-page customer notice PDF (2026-11-23), in the Refund Details / Closure Letter layout (the logo, the title with the customer's name
 * and the date, numbered sections of label / value rows, an optional table, a note, one signature). It is the document that goes with a
 * Notification Center notice that has no memo of its own: pledge confirmation, refund request and refund payment advice, prepayment advice,
 * loan closure initiated, collateral release advice, loan payment advice. Pure: no browser needed (utils/pdf.js).
 *
 *   noticePdf({ title, customerName, date, sections: [{ heading, rows: [[label, value]] }],
 *               table?: { heading, columns: [{ label, align? }], rows: [[...]] }, note?, signatory? }) → Uint8Array
 */
import { clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";
import { dmy } from "../../modals/details/sanctionMemo.js";

const L = 30,
  R = 565,
  VALUE = L + 170;
// The most table rows one page holds under the sections; the rest are counted, never dropped silently.
const MAX_TABLE_ROWS = 14;

export const noticeFileName = (prefix, ref) => `${prefix}_${String(ref || "notice").replace(/[^\w.-]+/g, "_")}.pdf`;

export function noticePdf({ title, customerName = "", date = "", sections = [], table, note = "", signatory = "Loan Operations" }) {
  const doc = pdfDocument();
  doc.page();
  let y;
  const section = (heading) => {
    doc.rect(L, y, R - L, 20, [0.92, 0.92, 0.92]);
    doc.text(L + 6, y + 14, heading, { font: "F2", size: 10 });
    doc.line(L, y + 20, R, y + 20, { rgb: [0.6, 0.6, 0.6] });
    y += 20;
  };
  const row = (label, value) => {
    doc.text(L + 6, y + 18, label);
    doc.text(VALUE, y + 18, clip(String(value ?? "") || "-", R - VALUE - 6, "F2", 10), { font: "F2" });
    doc.line(L, y + 28, R, y + 28);
    y += 28;
  };

  // Header: the logo, the title with the customer's name, the date.
  doc.pill(L + 28, 30, 34, 9, [0.8, 0.13, 0.15]);
  doc.pill(L + 28, 41, 26, 9, [0.92, 0.66, 0.1]);
  doc.pill(L + 28, 52, 22, 9, [0.11, 0.5, 0.24]);
  doc.pill(L + 28, 63, 9, 9, [0.55, 0.55, 0.55]);
  const mid = (L + R) / 2;
  doc.text(mid, 34, "LAS Central", { font: "F2", size: 11, align: "center" });
  doc.text(mid, 52, clip(customerName, 300, "F2", 11), { font: "F2", size: 11, align: "center" });
  doc.text(mid, 70, clip(title, 330, "F2", 11), { font: "F2", size: 11, align: "center" });
  const shown = dmy(date);
  doc.text(R - 6 - textWidth(shown, "F2", 9), 34, shown, { font: "F2", size: 9 });
  doc.text(R - 6 - textWidth(shown, "F2", 9), 34, "Date : ", { size: 9, align: "right" });
  doc.line(L, 87, R, 87, { rgb: [0.55, 0.55, 0.55] });
  y = 96;

  sections.forEach((s, i) => {
    section(`${i + 1}. ${s.heading}`);
    for (const [label, value] of s.rows) row(label, value);
  });

  if (table?.rows?.length) {
    section(`${sections.length + 1}. ${table.heading}`);
    const cols = table.columns;
    const width = (R - L - 12) / cols.length;
    const line = (cells, font = "F1") => {
      cells.forEach((v, i) => {
        const right = cols[i].align === "right";
        const x = L + 6 + width * i + (right ? width - 6 : 0);
        doc.text(x, y + 16, clip(String(v ?? "-"), width - 10, font, 9), { font, size: 9, ...(right && { align: "right" }) });
      });
      doc.line(L, y + 24, R, y + 24);
      y += 24;
    };
    line(cols.map((c) => c.label), "F2");
    for (const r of table.rows.slice(0, MAX_TABLE_ROWS)) line(r);
    if (table.rows.length > MAX_TABLE_ROWS) line([`and ${table.rows.length - MAX_TABLE_ROWS} more`, ...cols.slice(1).map(() => "")]);
  }

  if (note) {
    y += 22;
    for (const t of wrap(note, R - L - 8, "F1", 10)) {
      doc.text(L + 4, y, t);
      y += 12;
    }
  }
  const sign = Math.min(Math.max(y + 60, 680), doc.height - 52);
  doc.text(R - 90, sign, "Authorised Signatory", { align: "center" });
  doc.text(R - 90, sign + 15, signatory, { font: "F2", align: "center" });
  return doc.bytes();
}

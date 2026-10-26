/*
 * The invoice PDF, in the layout of the business's sample "Invoice_FY_2026-_10000003.pdf"
 * (SAP Adobe form ZFS_LMSDEMO_FORM5, human 2026-10-15), its measures taken off the sample:
 * a US Letter page; the date top left over the logo, "Template", the customer's name and
 * "Invoice Report" centred, a rule; 1. Customer Overview in two columns; 2. Details of
 * Current Dues, the table with its total and the net amount in words; 3. General
 * Instructions for Payments. Drawn with LAS's PDF writer (utils/pdf.js). Pure, so the tests
 * run it without a browser.
 *
 *   invoicePdf({ date, invoiceNo, currency, customer: { partner, name, address, city,
 *     state, postalCode, gstin }, lines: [{ sanctionNo, disbursementNo, paymentHead,
 *     dueDate, amount, rate }] }) → Uint8Array
 *
 * The invoice number is SAP's; when it has none yet, the PDF says so instead of one.
 */
import { LETTER, clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/* "2026-10-15" → "15-Oct-2026" (the header) or "15-10-2026" (the table). */
export const longDate = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || "") ? `${iso.slice(8, 10)}-${MONTHS[Number(iso.slice(5, 7)) - 1]}-${iso.slice(0, 4)}` : "");
const shortDate = (iso) => (/^\d{4}-\d{2}-\d{2}/.test(iso || "") ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : "");
export const amount = (v) => new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(v) || 0);

/* Rupees in words, Indian grouping (crore, lakh, thousand), as the sample: "Eighteen
   Thousand Six Hundred Eighty Four Rupees Ninety Three Paise". */
const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
const below100 = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? " " + ONES[n % 10] : ""}`);
const below1000 = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : "", below100(n % 100)].filter(Boolean).join(" ");
function words(n) {
  if (n === 0) return "Zero";
  const parts = [];
  const crore = Math.floor(n / 1e7);
  if (crore) parts.push(`${words(crore)} Crore`);
  n %= 1e7;
  for (const [size, name] of [
    [1e5, "Lakh"],
    [1e3, "Thousand"],
  ]) {
    const k = Math.floor(n / size);
    if (k) parts.push(`${below100(k)} ${name}`);
    n %= size;
  }
  if (n) parts.push(below1000(n));
  return parts.join(" ");
}
export function amountInWords(value) {
  const paise = Math.round(Math.abs(Number(value) || 0) * 100);
  const rupees = Math.floor(paise / 100),
    p = paise % 100;
  return `${words(rupees)} Rupees${p ? ` ${below100(p)} Paise` : ""}`;
}

export const INSTRUCTIONS = [
  "1. Please verify the transactions, outstanding balance, interest and other amounts reflected in this statement and notify us promptly of any discrepancy.",
  "2. All payments should be made through the designated payment channels communicated by the Company.",
  "3. Interest and other applicable charges are subject to the terms and conditions of the respective loan agreement and may be adjusted based on the actual payment/due date.",
];

/* The sample's colours: the section bars, the rules under them and the header, the lines between rows. */
const BAR = [0.945, 0.945, 0.945],
  DARK = [0.502, 0.502, 0.502],
  LIGHT = [0.753, 0.753, 0.753];
/* The dues table's cells as the sample's: [label, left, width, how a value sits]. Labels are centred. */
const COLS = [
  ["Sr No.", 42.95, 34.52, "center"],
  ["Sanction No.", 76.97, 66.49, "center"],
  ["Disb. No", 142.96, 57.16, "center"],
  ["Payment Head", 199.61, 125.15, "center"],
  ["Due Date", 324.26, 82.79, "center"],
  ["Net Invoice Amount", 406.55, 101.15, "right"],
  ["Int. Rate %", 507.2, 61.16, "center"],
];
const TABLE_R = 568.36;
/* A value's x in its cell: centred, or 3 points in from the right (the amounts). */
const cellX = ([, x, w, align]) => (align === "right" ? x + w - 3.09 : x + w / 2);

export function invoicePdf(inv) {
  const doc = pdfDocument(LETTER);
  const BOTTOM = doc.height - 36;
  let y;
  const rule = (top, x1, x2, rgb = LIGHT) => doc.line(x1, top, x2, top, { width: 0.5, rgb });
  // A section's grey bar and the rule under it; y ends at its bottom edge.
  const section = (title, { h = 27, x = 46.04, base = 15.62 } = {}) => {
    doc.rect(43.2, y, 523.8, h, BAR);
    doc.text(x, y + base, title, { font: "F2", size: 10 });
    rule(y + h, 42.95, 567.25, DARK);
    y += h;
  };
  const room = (h) => {
    if (y + h > BOTTOM) {
      doc.page();
      y = 36;
    }
  };

  doc.page();
  // Header: the date, the logo (the sample's image, drawn: four bars, each darker at its
  // left end), the template's title with the customer's name, "Invoice Report", a rule.
  doc.text(47.84, 29.33, "Date :", { size: 9 });
  doc.text(76.8, 29.33, longDate(inv.date), { font: "F2", size: 9 });
  for (const [top, w, light, dark] of [
    [39.7, 31.4, [0.78, 0.13, 0.16], [0.58, 0.11, 0.11]],
    [49.1, 22.7, [0.94, 0.71, 0.09], [0.81, 0.61, 0.17]],
    [58.5, 16.2, [0.09, 0.53, 0.25], [0.07, 0.35, 0.18]],
    [68.2, 10.3, [0.51, 0.51, 0.53], [0.51, 0.51, 0.53]],
  ]) {
    doc.pill(46.8, top, w, 8.2, light);
    doc.pill(46.8, top, 10.3, 8.2, dark);
  }
  doc.text(301.5, 36.43, "Template", { font: "F2", size: 11, align: "center" });
  doc.text(301.5, 54.43, clip(inv.customer?.name || "", 300, "F2", 11), { font: "F2", size: 11, align: "center" });
  doc.text(306, 73.2, "Invoice Report", { font: "F2", size: 12, align: "center" });
  rule(91.44, 45, 567, DARK);
  y = 99;

  // 1. Customer Overview: label and value, two to a row on the first two rows.
  const c = inv.customer || {};
  const total = (inv.lines || []).reduce((a, l) => a + (Number(l.amount) || 0), 0);
  const place = [c.city, [c.state, c.postalCode].filter(Boolean).join(" - ")].filter(Boolean).join(", ");
  section("1. Customer Overview");
  for (const [a, b] of [
    [
      ["Customer No.", c.partner],
      ["Invoice Amount", amount(total)],
    ],
    [
      ["GST Number", c.gstin],
      ["Invoice No.", inv.invoiceNo || "Not issued by SAP yet"],
    ],
    [["Address", c.address], null],
    [["City / State / Postal Code", place], null],
  ]) {
    doc.text(47.83, y + 16.1, a[0]);
    doc.text(b ? 165.8 : 165.15, y + 16.1, clip(a[1] || "-", b ? 136 : 398, "F2", 10), { font: "F2" });
    if (b) {
      doc.text(308.83, y + 16.1, b[0]);
      doc.text(396.8, y + 16.1, clip(b[1] || "-", 168, "F2", 10), { font: "F2" });
    }
    rule(y + 27, 44.75, 569.05);
    y += 27;
  }

  // 2. Details of Current Dues: the labels, one row per due, the total, the amount in words.
  y += 9;
  section("2. Details of Current Dues", { h: 28.35, x: 44.62, base: 16.81 });
  const head = () => {
    for (const col of COLS) doc.text(col[1] + col[2] / 2, y + 14.93, col[0], { font: "F2", align: "center" });
    y += 24.68;
    rule(y, 42.95, TABLE_R);
  };
  head();
  (inv.lines || []).forEach((l, i) => {
    if (y + 26.5 > BOTTOM) {
      doc.page();
      y = 36;
      rule(y, 42.95, TABLE_R);
      head();
    }
    const cells = [String(i + 1), l.sanctionNo, l.disbursementNo, l.paymentHead, shortDate(l.dueDate), amount(l.amount), l.rate === null || l.rate === undefined || l.rate === "" ? "" : String(l.rate)];
    COLS.forEach((col, k) => {
      // A head too long for its cell is set smaller, then cut, as the form fits its fields.
      const fit = col[2] - 6,
        size = textWidth(cells[k] || "", "F1", 10) > fit ? 8 : 10;
      doc.text(cellX(col), y + 15.84, clip(cells[k] || "", fit, "F1", size), { size, align: col[3] });
    });
    y += 26.5;
    rule(y, 42.95, TABLE_R);
  });
  // The amount in words: after the label and a space, in the sample's 441-point field.
  const label = "Net Amount Due:";
  const due = wrap(`${inv.currency || "INR"} - ${amountInWords(total)}`, 438, "F2", 10);
  room(28.35 + 27 + 12 * (due.length - 1));
  doc.text(cellX(COLS[4]), y + 16.76, "Total  =", { font: "F2", align: "center" });
  doc.text(cellX(COLS[5]), y + 16.76, amount(total), { align: "right" });
  y += 28.35;
  rule(y, 42.95, TABLE_R);
  doc.text(46.04, y + 16.11, label);
  due.forEach((t, k) => doc.text(125.52, y + 16.11 + k * 12, t, { font: "F2" }));
  y += 27 + 12 * (due.length - 1);
  rule(y, 42.95, 567.25);

  // 3. General Instructions for Payments, the lines broken where the sample breaks them.
  const lines = INSTRUCTIONS.flatMap((p) => wrap(p, 520, "F1", 10));
  y += 5.2;
  room(27 + 14.15 + lines.length * 11.38);
  section("3. General Instructions for Payments");
  y += 14.15;
  for (const t of lines) {
    doc.text(44.62, y, t);
    y += 11.38;
  }
  return doc.bytes();
}

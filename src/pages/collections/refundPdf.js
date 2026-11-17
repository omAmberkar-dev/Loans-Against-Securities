/*
 * The Refund Details PDF (human, 2026-11-17: "the money is being refunded to user the content of
 * mail you can figure out with a refund details pdf"), in the Drawdown Memo's layout
 * (pages/loans/drawdownMemo.js): the logo, "Refund Details" with the customer's name and the date;
 * 1. Customer and Facility; 2. Receipt; 3. Refund; a note on how it is paid. Attached to the
 * refund e-mail (server/integrations/approval-mail.mjs mailRefund). Pure: no browser needed.
 *
 *   refundPdf({ date, customerNo, customerName, companyCode, sanctionNo, disbursementNo, receiptNo,
 *     receiptDate, utrNo, receiptAmount, keptForDues, refundAmount, balanceAfter, currency, refundedBy })
 *     → Uint8Array
 */
import { clip, pdfDocument, textWidth, wrap } from "../../utils/pdf.js";
import { amount, dMonY, dmy } from "../../modals/details/sanctionMemo.js";

const L = 30,
  R = 565,
  VALUE = L + 170;

export const refundFileName = (m) =>
  (m.receipts || []).length > 1 ? `Refund_Details_${m.customerNo || "customer"}_${m.date || ""}.pdf` : `Refund_Details_Receipt_${m.receiptNo || m.receipts?.[0]?.receiptNo || "draft"}.pdf`;

export const REFUND_NOTE =
  "The refund amount is the excess of the receipts above over the dues payable on the facility on the refund date. " +
  "It will be credited to the bank account registered with us for the customer. Please allow up to three working days for the credit to reflect.";

export function refundPdf(m) {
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
  const money = (v) => (v === null || v === undefined || v === "" ? "-" : `${m.currency || "INR"} ${amount(v)}`);

  // Header: the logo, the title with the customer's name, the date.
  doc.pill(L + 28, 30, 34, 9, [0.8, 0.13, 0.15]);
  doc.pill(L + 28, 41, 26, 9, [0.92, 0.66, 0.1]);
  doc.pill(L + 28, 52, 22, 9, [0.11, 0.5, 0.24]);
  doc.pill(L + 28, 63, 9, 9, [0.55, 0.55, 0.55]);
  const mid = (L + R) / 2;
  doc.text(mid, 34, "LAS Central", { font: "F2", size: 11, align: "center" });
  doc.text(mid, 52, clip(m.customerName || "", 300, "F2", 11), { font: "F2", size: 11, align: "center" });
  doc.text(mid, 70, "Refund Details", { font: "F2", size: 11, align: "center" });
  const date = dmy(m.date);
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, date, { font: "F2", size: 9 });
  doc.text(R - 6 - textWidth(date, "F2", 9), 34, "Date : ", { size: 9, align: "right" });
  doc.line(L, 87, R, 87, { rgb: [0.55, 0.55, 0.55] });
  y = 96;

  section("1. Customer");
  row("Customer", [m.customerNo, m.customerName].filter(Boolean).join(" - "));
  row("Company Code", m.companyCode);
  row("Sanction No.", [...new Set((m.receipts?.length ? m.receipts : [m]).map((x) => x.sanctionNo).filter(Boolean))].join(", "));

  // 2. Every receipt refunded (human, 2026-11-17: a customer's receipts refunded together), one row each.
  const receipts = m.receipts?.length ? m.receipts : [m];
  section("2. Receipts Refunded");
  const COLS = [
    ["Receipt No.", L + 6, "left"],
    ["Receipt Date", L + 86, "left"],
    ["UTR No.", L + 166, "left"],
    ["Receipt Amount", L + 360, "right"],
    ["Kept for Dues", L + 445, "right"],
    ["Refund Amount", R - 6, "right"],
  ];
  const line = (cells, font = "F1") => {
    cells.forEach((v, i) => {
      const [, x, align] = COLS[i];
      const w = i === 2 ? 110 : 76;
      doc.text(x, y + 16, clip(String(v ?? "-"), w, font, 9), { font, size: 9, ...(align === "right" && { align: "right" }) });
    });
    doc.line(L, y + 24, R, y + 24);
    y += 24;
  };
  line(COLS.map(([h]) => h), "F2");
  for (const x of receipts) line([x.receiptNo, dMonY(x.receiptDate), x.utrNo || "-", amount(x.receiptAmount), amount(x.keptForDues), amount(x.refundAmount)]);
  line(["Total", "", "", "", "", amount(m.refundAmount)], "F2");

  section("3. Refund");
  row("Refund Date", dMonY(m.date));
  row("Total Refund Amount", money(m.refundAmount));
  row("Receipts", String(receipts.length));
  row("Refund Mode", "Credit to the customer's registered bank account");

  y += 22;
  for (const t of wrap(REFUND_NOTE, R - L - 8, "F1", 10)) {
    doc.text(L + 4, y, t);
    y += 12;
  }

  // One signature: the refund is the operations team's.
  const sign = Math.min(Math.max(y + 120, 680), doc.height - 52);
  doc.text(R - 90, sign, "Authorised Signatory", { align: "center" });
  doc.text(R - 90, sign + 15, "Credit Operations", { font: "F2", align: "center" });
  return doc.bytes();
}

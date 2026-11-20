/*
 * One-off: re-send a refund's portal push as the portal asks (2026-11-20): type "refund", the refund record and the
 * Refund Details PDF, under the SAME source_key as the first push, so the portal fills in what it lacks and
 * keeps everything else.
 *
 *   node scripts/resend-refund-push.mjs RF-E1A28233            dry run: prints the payload (no PDF bytes), sends nothing
 *   node scripts/resend-refund-push.mjs RF-E1A28233 --send     sends it
 *
 * The refund is read from data/refund-requests.json (the checker's approval record); the PDF is rebuilt from it
 * with the same builder as the e-mail (src/pages/collections/refundPdf.js).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refundPdf } from "../src/pages/collections/refundPdf.js";
import { notifyPortal } from "../server/integrations/portal-sync.mjs";
import { portalSourceKey } from "../server/integrations/approval-mail.mjs";
import { portalIdOf } from "../server/integrations/portal-events.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const ref = process.argv[2];
const send = process.argv.includes("--send");
if (!ref || !/^RF-[0-9A-F]{8}$/.test(ref)) throw new Error("Give the refund's RF- reference, e.g. RF-E1A28233.");

const store = JSON.parse(readFileSync(path.join(root, "data", "refund-requests.json"), "utf8"));
const r = store.requests.find((x) => x.id === ref);
if (!r) throw new Error(`${ref} is not in data/refund-requests.json.`);
if (r.status !== "Approved") throw new Error(`${ref} is ${r.status}, not Approved: only an approved refund is pushed.`);

// The rows as the approval built them (receipt-refund.controller.mjs): amounts in rupees.
const rows = r.lines.map((l) => {
  const rc = l.receipt;
  const refunded = Number(l.amount) || 0;
  return {
    receiptNo: rc.srNo,
    receiptDate: rc.date,
    utrNo: rc.utrNo,
    sanctionNo: rc.sanctionNo,
    disbursementNo: rc.disbursementNo,
    receiptAmount: (rc.amount || 0) / 100,
    keptForDues: (rc.dues || 0) / 100,
    refundAmount: refunded,
    balanceAfter: Math.max(0, ((rc.remaining || 0) - Math.round(refunded * 100)) / 100),
  };
});
// The refund's date: the day the checker approved it, in India (the date the first push's key was made from).
const date = new Date(r.approvedAt).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const customerNo = r.customer;
const total = Math.round(rows.reduce((t, x) => t + x.refundAmount * 100, 0)) / 100;
const refund = {
  date,
  customerNo,
  customerName: r.customerName,
  companyCode: r.companyCode,
  receipts: rows,
  refundAmount: total,
  currency: "INR",
  refundedBy: r.approvedBy,
  ...(rows.length === 1 && rows[0]),
};

// The same key as the first push: refundNotice's key, from the company code, the receipt numbers and the date.
const nos = rows.map((x) => x.receiptNo).filter(Boolean);
const sourceKey = portalSourceKey(`refund:${String(r.companyCode).trim()}-${nos.join("-")}:${date}`);

const portalId = await portalIdOf(customerNo);
if (!portalId) throw new Error(`Customer ${customerNo} is not a portal customer: nothing to push.`);

const pdf = Buffer.from(refundPdf(refund));
if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("The rebuilt Refund Details is not a PDF.");
const sanctionNos = [...new Set(rows.map((x) => x.sanctionNo).filter(Boolean))];
const drawdownNos = [...new Set(rows.map((x) => x.disbursementNo).filter(Boolean))];
const body = {
  type: "refund",
  portal_id: portalId,
  source_key: sourceKey,
  application_ref: r.id,
  // The portal requires a subject: the same one the refund e-mail carried (approval-mail.mjs mailRefund).
  subject: `Refund from ${rows.length > 1 ? `${rows.length} receipts` : `receipt ${nos.join(", ")}`} – Refund Details attached`,
  refund: {
    ref: r.id,
    amount: total,
    currency: "INR",
    date,
    approved_at: r.approvedAt,
    sanction_nos: sanctionNos,
    drawdown_nos: drawdownNos,
    receipts: rows.map((x) => ({
      receipt_no: x.receiptNo,
      receipt_date: x.receiptDate,
      utr_no: x.utrNo,
      sanction_no: x.sanctionNo,
      disbursement_no: x.disbursementNo,
      receipt_amount: x.receiptAmount,
      kept_for_dues: x.keptForDues,
      refund_amount: x.refundAmount,
      balance_after: x.balanceAfter,
    })),
  },
  attachments: [{ file_name: `Refund_Details_Receipt_${rows[0].receiptNo}.pdf`, content_type: "application/pdf", content_base64: pdf.toString("base64") }],
};

const shown = { ...body, attachments: body.attachments.map((a) => ({ ...a, content_base64: `<${a.content_base64.length} chars base64, ${pdf.length} bytes>` })) };
console.log(JSON.stringify(shown, null, 2));
if (!send) {
  console.log("\nDry run: nothing sent. Run again with --send to push it.");
} else {
  const answer = await notifyPortal(body);
  console.log("\nPortal answer:", JSON.stringify(answer));
}

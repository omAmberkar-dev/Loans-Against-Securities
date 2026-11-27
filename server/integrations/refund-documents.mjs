/*
 * An approved refund as the customer's portal shows it (2026-11-20: as the sanction and drawdown memos are):
 *
 *   refunds      the customer's approved refunds, for the journey's list (customer-journey.mjs)
 *   document     the Refund Details PDF, by the refund's RF- reference, opened by the portal's document route
 *                (GET /api/customer-portal/documents/refund/<RF->)
 *
 * The PDF is rebuilt from the refund request the checker approved (data/refund-requests.json), with the same
 * builder as the e-mail (src/pages/collections/refundPdf.js), so it shows what the customer was sent.
 */
import { refundFileName, refundPdf } from "../../src/pages/collections/refundPdf.js";
import { loadRequests } from "../controllers/refund-requests.controller.mjs";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");

// The approval's date, in India: the date the refund was made, as its e-mail and portal record give it.
const dateOf = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/* The refund's model (as the approval builds it): amounts in rupees, one receipt's fields at the top when it is one. */
export function refundModelOf(r) {
  const rows = (r.lines || []).map((l) => {
    const rc = l.receipt || {};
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
  const total = Math.round(rows.reduce((t, x) => t + x.refundAmount * 100, 0)) / 100;
  return {
    date: dateOf(r.approvedAt),
    customerNo: unpadded(r.customer),
    customerName: r.customerName || "",
    companyCode: r.companyCode,
    receipts: rows,
    refundAmount: total,
    currency: "INR",
    refundedBy: r.approvedBy || "",
    ...(rows.length === 1 && rows[0]),
  };
}

const approvedFor = async (partner) => {
  const want = unpadded(partner);
  return (await loadRequests()).requests.filter((r) => r.status === "Approved" && unpadded(r.customer) === want);
};

/* The customer's approved refunds, newest first, for the journey's list. */
export async function refundsOf(partner) {
  return (await approvedFor(partner))
    .map((r) => {
      const m = refundModelOf(r);
      return {
        id: r.id,
        refundNo: r.id,
        amount: m.refundAmount,
        currency: m.currency,
        date: m.date,
        approvedAt: r.approvedAt || "",
        receiptNos: m.receipts.map((x) => x.receiptNo).filter(Boolean),
        sanctionNos: [...new Set(m.receipts.map((x) => x.sanctionNo).filter(Boolean))],
        hasDocument: true,
      };
    })
    .sort((a, b) => b.approvedAt.localeCompare(a.approvedAt));
}

/* The Refund Details PDF of one of the customer's approved refunds, or null. */
export async function refundDocumentOf(partner, id) {
  const r = (await approvedFor(partner)).find((x) => x.id === text(id));
  if (!r) return null;
  const model = refundModelOf(r);
  return { fileName: refundFileName(model), bytes: refundPdf(model) };
}

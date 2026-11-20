/*
 * POST /api/sap/receipt-refund { companyCode, receiptId, amount, asOf } — the checker's approval of a
 * refund request (human, 2026-11-17, refund-requests.controller.mjs): the receipt's excess refunded in SAP (integrations/sap/receipt-refund.mjs), then
 * the customer e-mailed with the Refund Details PDF (approval-mail.mjs mailRefund). A SAP route, run by
 * the frontend (routes/sap-routes.mjs). An e-mail that fails never undoes the refund: the answer says so.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { customerMail, mailRefund, refundNotice } from "../integrations/approval-mail.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { refundReceipts } from "../integrations/sap/receipt-refund.mjs";
import { DomainError, localStamp, permissions } from "../services/index.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";

/*
 * Body: { companyCode, asOf, lines: [{ receiptId, amount }], skip: [receiptId], customer, customerName }
 * (the older { receiptId, amount } is one line). Each receipt refunded in SAP; the customer e-mailed once,
 * when every line is refunded, with the Refund Details of all of them. A line SAP refuses stops the rest:
 * the answer says which were refunded (`done`), so approving again refunds only the others.
 */
export async function postReceiptRefund({ req, res, user }) {
  // The checker's approval of a maker's refund request (refund-requests.controller.mjs claims it first).
  if (!permissions.refundApprove.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}, and only a checker approves a refund.`, 403);
  const b = await readJsonBody(req);
  const companyCode = String(b?.companyCode ?? "").trim();
  const lines = Array.isArray(b?.lines) ? b.lines : [{ receiptId: b?.receiptId, amount: b?.amount }];
  const skip = Array.isArray(b?.skip) ? b.skip.map(String) : [];
  if (!companyCode || !lines.length || lines.some((l) => !String(l?.receiptId ?? "").trim())) throw new DomainError("Name the company code and the receipts to refund.");
  const s = await loadWorkspace();
  const { results, failed } = await refundReceipts(
    s,
    {
      companyCode,
      asOf: String(b?.asOf ?? ""),
      lines: lines.map((l) => ({ receiptId: String(l.receiptId).trim(), amount: l.amount })),
      skip,
      // The FI document's reference ends with the refund request's last 2 characters (one per request).
      tag: String(b?.requestId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(-2) || "01",
      postingDate: localStamp().date,
    },
    {
      allocation: sapService("lasAllocation"),
      master: sapService("trmMaster"),
      request: sapService("lasPrepay"),
      receipt: sapService("lasReceipt"),
      // The refund's FI document (SA, customer debit, GL 100100 credit), human 2026-11-17.
      accounting: sapService("fiAccDoc"),
    },
  );
  const done = [...skip, ...results.map((x) => x.receipt.id)];
  if (failed) {
    const kept = results.length ? ` Receipt ${results.map((x) => x.receipt.srNo).join(", ")} ${results.length === 1 ? "was" : "were"} refunded in SAP; approving again refunds only the rest.` : "";
    return sendJson(res, 200, { ok: false, done, error: `${failed.error}${kept}`, message: `${failed.error}${kept}` });
  }
  // The receipts as the request saved them, for those an earlier try refunded (no longer in the book).
  const saved = new Map((Array.isArray(b?.receipts) ? b.receipts : []).map((x) => [String(x.receiptId), x]));
  // One document for the whole request (receipt-refund.mjs), so it is listed once.
  const documents = [...new Set(results.filter((x) => x.document).map((x) => `${x.document.number}/${x.document.fiscalYear}`))];
  const rows = lines.map((l) => {
    const now = results.find((x) => x.receipt.id === String(l.receiptId).trim());
    const r = now?.receipt || saved.get(String(l.receiptId))?.receipt || {};
    const refunded = now ? now.refunded : Number(l.amount) || 0;
    return {
      documentNo: now?.document ? `${now.document.number}/${now.document.fiscalYear}` : "",
      receiptNo: r.srNo,
      receiptDate: r.date,
      utrNo: r.utrNo,
      sanctionNo: r.sanctionNo,
      disbursementNo: r.disbursementNo,
      receiptAmount: (r.amount || 0) / 100,
      keptForDues: (r.dues || 0) / 100,
      refundAmount: refunded,
      balanceAfter: Math.max(0, ((r.remaining || 0) - Math.round(refunded * 100)) / 100),
    };
  });
  const total = Math.round(rows.reduce((t, x) => t + x.refundAmount * 100, 0)) / 100;
  const first = results[0]?.receipt || {};
  const refund = {
    date: localStamp().date,
    // The approved refund request this is (the portal's Refund screen and its notice are keyed by it), and when it was approved.
    requestId: String(b?.requestId ?? "").trim(),
    approvedAt: new Date().toISOString(),
    customerNo: String(b?.customer || first.customer || ""),
    customerName: String(b?.customerName || first.customerName || ""),
    companyCode,
    receipts: rows,
    refundAmount: total,
    currency: "INR",
    refundedBy: user.username,
    // The one-receipt fields, as before, for a refund of one receipt.
    ...(rows.length === 1 && { ...rows[0] }),
  };
  // A portal customer finds the email and its Refund Details in the portal's Notification Center too.
  const email = await customerMail(() => mailRefund({ refund }, { bp: sapService("bp") }), undefined, refundNotice(refund, user.username, String(b?.requestId ?? "").trim()));
  const note = !email.sent
    ? `The customer was not emailed: ${email.error}`
    : `The customer was emailed the Refund Details at ${email.toFromSap ? email.to : `${email.to} (SAP has no email for this customer)`}.`;
  const which = rows.length === 1 ? `receipt ${rows[0].receiptNo}` : `${rows.length} receipts`;
  return sendJson(res, 200, {
    ok: true,
    done,
    refunded: total,
    email,
    documents,
    message: `Refund of ${total.toFixed(2)} recorded on ${which} in SAP${documents.length ? ` (FI document ${documents.join(", ")})` : ""}. ${note}`,
  });
}

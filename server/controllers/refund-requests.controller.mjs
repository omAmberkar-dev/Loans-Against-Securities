/*
 * Refund requests (human, 2026-11-17: "yes we want like that only and when the checker approves then
 * only the mail is triggered to customer"): a maker asks for a receipt's excess to be refunded; a
 * checker, never the same user, approves or rejects it. Only the approval refunds in SAP and mails the
 * customer (the frontend's SAP route POST /api/sap/receipt-refund, receipt-refund.controller.mjs).
 *
 * SAP has no table for a request awaiting approval, so the requests are kept here, beside the
 * monitoring stores: data/refund-requests.json (REFUND_REQUEST_STORE names another), same safe write.
 * Their long-term home is SAP (a refund request table, or a status on T007).
 *
 *   GET  /api/refund-requests?companyCode=      the company code's requests, newest first
 *   POST /api/refund-requests                   maker: { companyCode, receiptId, amount, asOf, receipt }
 *                                               → Pending; one pending request per receipt
 *   (a portal customer's request starts as Requested; the maker forwards it to Pending or declines it:
 *    POST /api/portal/refund-action, integrations/portal-refunds.mjs)
 *   POST /api/refund-requests/claim  { id }      checker: Pending → Approving (four eyes: not its maker, nor whoever forwarded it), before SAP
 *   POST /api/refund-requests/finish { id, ok, result | error }
 *                                               checker: Approving → Approved (SAP and mail done),
 *                                               or back to Pending with the error
 *   POST /api/refund-requests/reject { id, remarks }  checker: Pending → Rejected (remarks ≥ 10)
 *
 * A request left Approving (the tab closed mid-approval) can be claimed again after CLAIM_MS; the
 * SAP side refuses a second refund of the same balance on its own (the balance check).
 */
import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { rootDir, sapPortalPath } from "../config.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { readRequestsFromSap, saveRequestsToSap } from "../integrations/sap/refund-requests.mjs";
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { writeStore } from "../workspace/collateral-monitoring-store.mjs";
import { refundPaidNotice, refundRequestedNotice } from "../integrations/event-notices.mjs";
import { tellCustomer } from "../integrations/portal-tell.mjs";

/* "Requested" and "Declined" are a portal customer's own request (integrations/portal-refunds.mjs): Requested waits for a
   maker, who forwards it (Pending: the checker's, from there as any request) or declines it (Declined, a reason). */
export const REFUND_STATUS = { requested: "Requested", pending: "Pending", approving: "Approving", approved: "Approved", rejected: "Rejected", declined: "Declined" };
const CLAIM_MS = 10 * 60 * 1000;
const storeFile = () => process.env.REFUND_REQUEST_STORE || path.join(rootDir, "data", "refund-requests.json");
const text = (v) => String(v ?? "").trim();

export function readRequests(file = storeFile()) {
  if (!existsSync(file)) return { requests: [] };
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return { ...data, requests: Array.isArray(data.requests) ? data.requests : [] };
  } catch (e) {
    throw new DomainError(`The refund request store ${file} could not be read (${e.message}). It was left as it is.`, 500);
  }
}
const save = (data) => writeStore(data, storeFile());
export const saveRequests = save;
/* What the handlers use: with PORTAL_PATH_SAP=on the requests are T054/T055/T056 in SAP (sap/refund-requests.mjs), else the file above. */
export const loadRequests = async () => (sapPortalPath() ? readRequestsFromSap(sapService("lasReq")) : readRequests());
export const storeRequests = async (data) => (sapPortalPath() ? saveRequestsToSap(sapService("lasReq"), data) : save(data));
const allowed = (key, user, words) => {
  if (!permissions[key].includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}: ${words}`, 403);
};
const find = (data, id) => {
  const r = data.requests.find((x) => x.id === text(id));
  if (!r) throw new DomainError("That refund request no longer exists.", 404);
  return r;
};
const stamp = () => new Date().toISOString();
/* A request's receipts: its lines, or (saved before lines existed) its one receipt. */
export const linesOf = (r) => (Array.isArray(r.lines) ? r.lines : [{ receiptId: r.receiptId, amount: r.amount, receipt: r.receipt || {} }]);

export async function getRefundRequests({ res, url, user }) {
  allowed("refundView", user, "you cannot see refund requests.");
  const cc = text(url.searchParams.get("companyCode"));
  const { requests } = await loadRequests();
  return sendJson(res, 200, { requests: requests.filter((r) => !cc || r.companyCode === cc) });
}

/* A receipt as the request keeps it (the screen's row, amounts in paise). */
const receiptOf = (x) => ({
  srNo: text(x.srNo),
  date: text(x.date),
  customer: text(x.customer),
  customerName: text(x.customerName),
  sanctionNo: text(x.sanctionNo),
  disbursementNo: text(x.disbursementNo),
  utrNo: text(x.utrNo),
  amount: Number(x.amount) || 0,
  dues: Number(x.dues) || 0,
  remaining: Number(x.remaining) || 0,
});

/* POST /api/refund-requests { companyCode, asOf, lines: [{ receiptId, amount, receipt }] } (human,
   2026-11-17: "for the same customer show all the reciepts together ... so that he can even refund all
   together"): one request for one customer, its receipts as lines. The older single-receipt body
   ({ receiptId, amount, receipt }) is one line. */
export async function postRefundRequest({ req, res, user }) {
  allowed("receiptRefund", user, "only a maker asks for a refund.");
  const b = await readJsonBody(req);
  const companyCode = text(b?.companyCode);
  if (!companyCode) throw new DomainError("Name the company code.");
  const given = Array.isArray(b?.lines) ? b.lines : [{ receiptId: b?.receiptId, amount: b?.amount, receipt: b?.receipt }];
  const lines = given.map((l) => ({
    receiptId: text(l?.receiptId),
    amount: Math.round(Number(l?.amount) * 100) / 100,
    receipt: receiptOf(l?.receipt && typeof l.receipt === "object" ? l.receipt : {}),
  }));
  if (!lines.length) throw new DomainError("Choose at least one receipt to refund.");
  for (const l of lines) {
    if (!l.receiptId) throw new DomainError("A receipt to refund has no id.");
    if (!(l.amount > 0)) throw new DomainError(`Enter the refund amount of receipt ${l.receipt.srNo || l.receiptId}, more than 0.`);
    if (l.amount > l.receipt.remaining / 100 + 0.001)
      throw new DomainError(`The refund of receipt ${l.receipt.srNo || l.receiptId} cannot be more than its excess, ${(l.receipt.remaining / 100).toFixed(2)}.`, 409);
  }
  if (new Set(lines.map((l) => l.receiptId)).size !== lines.length) throw new DomainError("A receipt is named twice.");
  const customers = new Set(lines.map((l) => l.receipt.customer));
  if (customers.size > 1) throw new DomainError("One refund is for one customer: choose receipts of the same customer.");
  const data = await loadRequests();
  const open = new Set(
    data.requests
      .filter((r) => r.companyCode === companyCode && [REFUND_STATUS.requested, REFUND_STATUS.pending, REFUND_STATUS.approving].includes(r.status))
      .flatMap((r) => linesOf(r).map((l) => l.receiptId)),
  );
  const taken = lines.filter((l) => open.has(l.receiptId));
  if (taken.length) throw new DomainError(`Receipt ${taken.map((l) => l.receipt.srNo || l.receiptId).join(", ")} already has a refund request in progress.`, 409);
  const first = lines[0].receipt;
  const amount = Math.round(lines.reduce((t, l) => t + l.amount * 100, 0)) / 100;
  const r = {
    id: `RF-${randomUUID().slice(0, 8).toUpperCase()}`,
    companyCode,
    asOf: text(b?.asOf),
    customer: first.customer,
    customerName: first.customerName,
    amount,
    lines,
    status: REFUND_STATUS.pending,
    requestedBy: user.username,
    requestedAt: stamp(),
    history: [{ at: stamp(), by: user.username, action: "Requested" }],
  };
  data.requests.unshift(r);
  await storeRequests(data);
  // The customer's Notification Center is told the refund was initiated, with its Refund Request PDF (event-notices.mjs).
  void tellCustomer(r.customer, refundRequestedNotice(r, user.username));
  const which = lines.length === 1 ? `receipt ${first.srNo || lines[0].receiptId}` : `${lines.length} receipts`;
  return sendJson(res, 200, { ok: true, request: r, message: `Refund of ${amount.toFixed(2)} from ${which} sent to the checker.` });
}

export async function postRefundClaim({ req, res, user }) {
  allowed("refundApprove", user, "only a checker approves a refund.");
  const b = await readJsonBody(req);
  const data = await loadRequests();
  const r = find(data, b?.id);
  if (r.requestedBy === user.username || r.forwardedBy === user.username) throw new DomainError("Maker and checker must be different users: you asked for or forwarded this refund.", 403);
  const stale = r.status === REFUND_STATUS.approving && Date.now() - Date.parse(r.claimedAt || 0) > CLAIM_MS;
  if (r.status !== REFUND_STATUS.pending && !stale) throw new DomainError(`Refund request ${r.id} is ${r.status}, not awaiting approval.`, 409);
  r.status = REFUND_STATUS.approving;
  r.claimedBy = user.username;
  r.claimedAt = stamp();
  await storeRequests(data);
  return sendJson(res, 200, { ok: true, request: r });
}

export async function postRefundFinish({ req, res, user }) {
  allowed("refundApprove", user, "only a checker approves a refund.");
  const b = await readJsonBody(req);
  const data = await loadRequests();
  const r = find(data, b?.id);
  if (r.status !== REFUND_STATUS.approving || r.claimedBy !== user.username) throw new DomainError(`Refund request ${r.id} is not being approved by you.`, 409);
  // The receipts SAP has refunded so far (a retry after a failure part-way refunds only the rest).
  const done = new Set([...(r.doneReceipts || []), ...(Array.isArray(b?.done) ? b.done.map(text) : [])]);
  if (done.size) r.doneReceipts = [...done];
  if (b?.ok) {
    r.status = REFUND_STATUS.approved;
    r.approvedBy = user.username;
    r.approvedAt = stamp();
    r.result = {
      refunded: b.result?.refunded ?? r.amount,
      message: text(b.result?.message),
      emailed: !!b.result?.email?.sent,
      emailTo: text(b.result?.email?.to),
      // SAP's FI documents of the refund, "number/fiscal year" (shown, with a link, on Refunded).
      documents: (Array.isArray(b.result?.documents) ? b.result.documents : []).map(text).filter(Boolean),
    };
    r.history.push({ at: r.approvedAt, by: user.username, action: "Approved", note: r.result.message });
  } else {
    r.status = REFUND_STATUS.pending;
    r.lastError = text(b?.error);
    r.history.push({ at: stamp(), by: user.username, action: "Approval failed", note: r.lastError });
  }
  delete r.claimedBy;
  delete r.claimedAt;
  await storeRequests(data);
  // The refund went through in SAP: the customer's Notification Center is told it was paid, with its Refund Payment Advice.
  if (b?.ok) void tellCustomer(r.customer, refundPaidNotice(r, user.username));
  return sendJson(res, 200, { ok: true, request: r });
}

export async function postRefundReject({ req, res, user }) {
  allowed("refundApprove", user, "only a checker rejects a refund.");
  const b = await readJsonBody(req);
  const remarks = text(b?.remarks);
  if (remarks.length < 10) throw new DomainError("Give the reason for rejecting, at least 10 characters.");
  const data = await loadRequests();
  const r = find(data, b?.id);
  if (r.requestedBy === user.username || r.forwardedBy === user.username) throw new DomainError("Maker and checker must be different users: you asked for or forwarded this refund.", 403);
  if (r.status !== REFUND_STATUS.pending) throw new DomainError(`Refund request ${r.id} is ${r.status}, not awaiting approval.`, 409);
  // Part of it already refunded in SAP (an approval that stopped part-way): it is approved again, not rejected.
  if ((r.doneReceipts || []).length) throw new DomainError("Part of this refund is already recorded in SAP: approve it again to finish it; it cannot be rejected now.", 409);
  r.status = REFUND_STATUS.rejected;
  r.rejectedBy = user.username;
  r.rejectedAt = stamp();
  r.remarks = remarks;
  r.history.push({ at: r.rejectedAt, by: user.username, action: "Rejected", note: remarks });
  await storeRequests(data);
  return sendJson(res, 200, { ok: true, request: r });
}

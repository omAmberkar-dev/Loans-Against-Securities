/*
 * A portal customer's refund requests (2026-11-20): the customer asks, in the Customer Onboarding portal, for the
 * excess of their receipts to be refunded; the request lands in LAS as status "Requested" (a maker's task), and
 * the maker forwards it to the existing checker approval (-> Pending, then claim / finish / reject as ever, the
 * approval's refundNotice already pushing the refund to the portal) or declines it (-> Declined, with a reason).
 * The requests live in the same store as the maker's own (controllers/refund-requests.controller.mjs).
 *
 *   portalRefundOptions(portalId)        the customer's receipts with an excess (rupees), `open` when in flight
 *   listPortalRefunds(portalId)          their requests, newest first, as the portal shows them
 *   createPortalRefund(body)             a new request, status Requested, source customer
 *   makerPortalRefundAction(user, b)     { id, action: forward | decline, remark }
 *
 * The excess is never taken from the portal: it is worked out here with the Refund page's own computation
 * (sap/prepayment.mjs receiptsOf, through readPrepaymentBook) as of today in India, in paise, then shown in rupees.
 * Refusals the customer may read are `customerSafe` (as portal-drawdowns.mjs).
 */
import { randomUUID } from "node:crypto";
import { DomainError, permissions } from "../services/index.mjs";
import { REFUND_STATUS, linesOf, loadRequests, storeRequests } from "../controllers/refund-requests.controller.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { portalSourceKey } from "./approval-mail.mjs";
import { refundForwardedNotice, refundRequestedNotice } from "./event-notices.mjs";
import { announce } from "./portal-events.mjs";
import { tellCustomer } from "./portal-tell.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { portalIdOf } from "./portal-drawdowns.mjs";
import { sapService } from "./sap/customer.mjs";
import { readPrepaymentBook, todayIndia } from "./sap/prepayment.mjs";
import { closeCustomerRound, logPushback, PUSHBACK_TYPES, withdrawOpenRound } from "./sap/pushback-log.mjs";

export { portalIdOf };

/* What the routes read: replaced by the tests (a seeded workspace, a known partner, a fixed book). */
export const deps = {
  loadWorkspace: () => loadWorkspace(),
  findPartner: (portalId) => findSapCustomerForApplication(portalId),
  readBook: (s, companyCode) =>
    readPrepaymentBook(s, { companyCode, asOf: todayIndia(), includeFuture: true }, { allocation: sapService("lasAllocation"), master: sapService("trmMaster"), request: sapService("lasPrepay") }),
  announce: (partner, notices) => announce(partner, notices),
};

export const MAX_LINES = 50;
export const MAX_NOTE = 500;
/* In flight: a receipt with such a request takes no other. */
// A request returned to the customer still holds its receipts: they come back to it when the customer resubmits.
export const OPEN_STATUSES = [REFUND_STATUS.requested, REFUND_STATUS.pending, REFUND_STATUS.approving, REFUND_STATUS.returned];

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const refuse = (message, status = 400) => Object.assign(new DomainError(message, status), { customerSafe: true });
const rupees = (paise) => Math.round(Number(paise) || 0) / 100;
const round2 = (n) => Math.round(Number(n) * 100) / 100;
const NOT_YOURS = "One of the receipts is not available for a refund: it is not one of yours, or has nothing left to refund.";

async function customerOf(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) throw refuse("Your customer account is not set up for loans yet. Please try again once your onboarding is approved.", 422);
  return partner;
}

/* The customer's receipts with an excess, by the Refund page's computation (receiptsOf rows, paise), oldest first, and the date. */
async function excessReceipts(partner) {
  const s = await deps.loadWorkspace();
  const mine = unpadded(partner);
  const codes = [...new Set((s.receipts || []).filter((r) => unpadded(r.customerCode) === mine).map((r) => text(r.companyCode)).filter(Boolean))].sort();
  const receipts = [];
  const seen = new Map(); // receipt id -> the book's row, whatever its excess
  let asOf = todayIndia();
  for (const code of codes) {
    const book = await deps.readBook(s, code);
    asOf = book.asOf || asOf;
    for (const r of book.receipts || []) {
      if (unpadded(r.customer) !== mine) continue;
      seen.set(r.id, r);
      if (r.remaining > 0) receipts.push({ ...r, companyCode: r.companyCode || code });
    }
  }
  receipts.sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.srNo).localeCompare(String(b.srNo)));
  return { receipts, asOf, notAvailable: notAvailableOf(s, mine, seen) };
}

export const NOT_AVAILABLE_MAX = 10;

/* Why one of the customer's receipts is not offered for a refund, in words the customer may read (null: it is offered).
   `r` is the workspace receipt, `row` the Refund page's row for it (undefined when SAP holds nothing on it). */
export function whyNotRefundable(r, row) {
  if (r.status === "Pending") return "Waiting for this receipt to be approved by the bank.";
  if (r.status === "Rejected" || r.status === "Reversed") return `This receipt was ${r.status.toLowerCase()}, so nothing can be refunded from it.`;
  if (r.status === "Allocated") return "The whole receipt has already been used against your dues, so nothing is left to refund.";
  if (!row) return "Nothing is left on this receipt to refund.";
  if (!(row.remaining > 0)) return row.dues > 0 ? "Your dues payable take the whole of this receipt, so there is no excess to refund." : "Nothing is left on this receipt to refund.";
  return null;
}

/* The customer's newest receipts that cannot be refunded, each with its reason (the portal lists them under the receipts). */
function notAvailableOf(s, mine, seen) {
  const out = [];
  for (const r of s.receipts || []) {
    if (unpadded(r.customerCode) !== mine) continue;
    const reason = whyNotRefundable(r, seen.get(r.id));
    if (reason) out.push({ receiptId: r.id, srNo: r.srNo, date: r.date, amount: round2(r.amount), reason });
    if (out.length >= NOT_AVAILABLE_MAX) break;
  }
  return out;
}

const mineOf = (r, partner) => unpadded(r.customer || linesOf(r)[0]?.receipt?.customer) === unpadded(partner);

/* GET options: { receipts: [{ receiptId, srNo, date, utrNo, sanctionNo, disbursementNo, amount, dues, excess, currency, open }], asOf } */
export async function portalRefundOptions(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) return { receipts: [], asOf: todayIndia(), notAvailable: [] };
  const { receipts, asOf, notAvailable } = await excessReceipts(partner);
  const open = new Set((await loadRequests()).requests.filter((r) => OPEN_STATUSES.includes(r.status)).flatMap((r) => linesOf(r).map((l) => l.receiptId)));
  return {
    receipts: receipts.map((r) => ({
      receiptId: r.id,
      srNo: r.srNo,
      date: r.date,
      utrNo: r.utrNo,
      sanctionNo: r.sanctionNo,
      disbursementNo: r.disbursementNo,
      amount: rupees(r.amount),
      dues: rupees(r.dues),
      excess: rupees(r.remaining),
      currency: "INR",
      open: open.has(r.id),
    })),
    asOf,
    notAvailable,
  };
}

/* What the customer is told of a step: never the LAS user, never an internal error. */
const CUSTOMER_ACTION = { Forwarded: "Sent for approval", "Returned to customer": "Returned to you for correction", "Resubmitted by customer": "Resubmitted" };
const historyOf = (r) => (r.history || []).filter((h) => h.action !== "Approval failed").map((h) => ({ at: h.at, action: CUSTOMER_ACTION[h.action] || h.action }));

/* A request as the portal shows it. */
export function requestOf(r) {
  return {
    id: r.id,
    status: r.status,
    source: r.source || "maker",
    amount: round2(r.amount),
    currency: "INR",
    requestedAt: r.requestedAt,
    lines: linesOf(r).map((l) => ({ receiptId: l.receiptId, srNo: l.receipt?.srNo || "", amount: round2(l.amount) })),
    remark: [REFUND_STATUS.rejected, REFUND_STATUS.declined, REFUND_STATUS.returned].includes(r.status) ? text(r.remarks) : "",
    history: historyOf(r),
  };
}

/* GET list: the customer's requests, newest first. */
export async function listPortalRefunds(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) return [];
  return (await loadRequests())
    .requests.filter((r) => mineOf(r, partner))
    .sort((a, b) => text(b.requestedAt).localeCompare(text(a.requestedAt)))
    .map(requestOf);
}

/* The body's lines, checked for shape (400) and rounded to 2 decimals. */
function linesOfBody(body) {
  const given = body?.lines;
  if (!Array.isArray(given) || !given.length) throw refuse("Choose at least one receipt to refund.");
  if (given.length > MAX_LINES) throw refuse(`A refund request can hold at most ${MAX_LINES} receipts.`);
  const lines = given.map((l) => {
    const receiptId = text(l?.receiptId);
    const raw = l?.amount;
    const amount = typeof raw === "number" || (typeof raw === "string" && raw.trim() !== "") ? round2(Number(raw)) : NaN;
    if (!receiptId) throw refuse("A receipt to refund has no id.");
    if (!Number.isFinite(amount) || !(amount > 0)) throw refuse("Enter the refund amount of each receipt, more than 0.");
    return { receiptId, amount };
  });
  if (new Set(lines.map((l) => l.receiptId)).size !== lines.length) throw refuse("A receipt is named twice.");
  return lines;
}

/* The receipt as the request keeps it (paise), as refund-requests.controller.mjs receiptOf. */
const keptReceipt = (r, partner) => ({
  srNo: text(r.srNo),
  date: text(r.date),
  customer: unpadded(r.customer) || unpadded(partner),
  customerName: text(r.customerName),
  sanctionNo: text(r.sanctionNo),
  disbursementNo: text(r.disbursementNo),
  utrNo: text(r.utrNo),
  amount: Number(r.amount) || 0,
  dues: Number(r.dues) || 0,
  remaining: Number(r.remaining) || 0,
});

/* POST: one request, one customer, status Requested. */
export async function createPortalRefund(body) {
  const portalId = portalIdOf(body?.portalId);
  const lines = linesOfBody(body);
  const note = text(body?.note).slice(0, MAX_NOTE);
  const partner = await customerOf(portalId);
  const { receipts, asOf } = await excessReceipts(partner);
  const byId = new Map(receipts.map((r) => [r.id, r]));
  if (lines.some((l) => !byId.has(l.receiptId))) throw refuse(NOT_YOURS, 409);
  for (const l of lines) {
    const r = byId.get(l.receiptId);
    if (l.amount > r.remaining / 100 + 0.001) throw refuse(`The refund of receipt ${r.srNo} cannot be more than its excess, ${(r.remaining / 100).toFixed(2)}.`, 409);
  }
  const codes = new Set(lines.map((l) => byId.get(l.receiptId).companyCode));
  if (codes.size > 1) throw refuse("Choose receipts of one loan account in a single request: send one request for each.", 409);
  const data = await loadRequests();
  const open = new Set(data.requests.filter((r) => OPEN_STATUSES.includes(r.status)).flatMap((r) => linesOf(r).map((l) => l.receiptId)));
  const taken = lines.filter((l) => open.has(l.receiptId));
  if (taken.length) throw refuse(`Receipt ${taken.map((l) => byId.get(l.receiptId).srNo).join(", ")} already has a refund request in progress.`, 409);
  const first = byId.get(lines[0].receiptId);
  const now = new Date().toISOString();
  const amount = Math.round(lines.reduce((t, l) => t + l.amount * 100, 0)) / 100;
  const r = {
    id: `RF-${randomUUID().slice(0, 8).toUpperCase()}`,
    companyCode: [...codes][0],
    asOf,
    customer: unpadded(first.customer),
    customerName: first.customerName || "",
    amount,
    lines: lines.map((l) => ({ receiptId: l.receiptId, amount: l.amount, receipt: keptReceipt(byId.get(l.receiptId), partner) })),
    status: REFUND_STATUS.requested,
    source: "customer",
    portalId,
    note,
    requestedBy: "customer portal",
    requestedAt: now,
    history: [{ at: now, by: "customer portal", role: "customer", action: "Requested by customer", ...(note && { note }) }],
  };
  data.requests.unshift(r);
  await storeRequests(data);
  console.log(`PORTAL_REFUND_REQUESTED ${r.id} portal=${portalId} lines=${lines.length}`);
  // The customer's own request is acknowledged in their Notification Center, with its Refund Request PDF (event-notices.mjs).
  void tellCustomer(r.customer, refundRequestedNotice(r, "customer portal"));
  return requestOf(r);
}

/* PUT: the customer's correction of a request the maker returned to them: its lines (the same checks as a new request; its
   own receipts are not counted as taken) and note. It goes back to the maker (Requested); the maker's round in SAP closes. */
export async function resubmitPortalRefund(id, body) {
  const portalId = portalIdOf(body?.portalId);
  const data = await loadRequests();
  const r = data.requests.find((x) => x.id === text(id));
  if (!r || text(r.portalId) !== portalId) throw refuse("This refund request cannot be changed.", 409);
  if (r.status !== REFUND_STATUS.returned) throw refuse("This refund request is not returned to you for correction.", 409);
  const lines = linesOfBody(body);
  const note = text(body?.note).slice(0, MAX_NOTE);
  const partner = await customerOf(portalId);
  const { receipts, asOf } = await excessReceipts(partner);
  const byId = new Map(receipts.map((x) => [x.id, x]));
  if (lines.some((l) => !byId.has(l.receiptId))) throw refuse(NOT_YOURS, 409);
  for (const l of lines) {
    const x = byId.get(l.receiptId);
    if (l.amount > x.remaining / 100 + 0.001) throw refuse(`The refund of receipt ${x.srNo} cannot be more than its excess, ${(x.remaining / 100).toFixed(2)}.`, 409);
  }
  const codes = new Set(lines.map((l) => byId.get(l.receiptId).companyCode));
  if (codes.size > 1) throw refuse("Choose receipts of one loan account in a single request: send one request for each.", 409);
  const open = new Set(data.requests.filter((x) => x.id !== r.id && OPEN_STATUSES.includes(x.status)).flatMap((x) => linesOf(x).map((l) => l.receiptId)));
  const taken = lines.filter((l) => open.has(l.receiptId));
  if (taken.length) throw refuse(`Receipt ${taken.map((l) => byId.get(l.receiptId).srNo).join(", ")} already has a refund request in progress.`, 409);
  const now = new Date().toISOString();
  Object.assign(r, {
    companyCode: [...codes][0],
    asOf,
    amount: Math.round(lines.reduce((t, l) => t + l.amount * 100, 0)) / 100,
    lines: lines.map((l) => ({ receiptId: l.receiptId, amount: l.amount, receipt: keptReceipt(byId.get(l.receiptId), partner) })),
    status: REFUND_STATUS.requested,
    ...(note && { note }),
  });
  r.history.push({ at: now, by: "customer portal", role: "customer", action: "Resubmitted by customer", ...(note && { note }) });
  await storeRequests(data);
  await closeCustomerRound(PUSHBACK_TYPES.refund, r.id).catch((e) => console.error(`PUSHBACK_CLOSE_FAILED REFUND_REQ ${r.id}: ${e.message}`));
  console.log(`PORTAL_REFUND_RESUBMITTED ${r.id} portal=${portalId} lines=${lines.length}`);
  return requestOf(r);
}

/* The decline told to the portal as a plain notice (it also lists the status by polling). Never throws. */
async function announceDecline(r, by) {
  try {
    const nos = linesOf(r).map((l) => l.receipt?.srNo).filter(Boolean).join(", ");
    const reason = text(r.remarks);
    const what = `Your refund request ${r.id}${nos ? ` for receipt ${nos}` : ""} was not accepted.`;
    return await deps.announce(r.customer, [
      {
        type: "email",
        source_key: portalSourceKey(`refund-declined:${r.companyCode}-${r.id}`),
        subject: `Refund request ${r.id} was not accepted`,
        summary: `${what}${reason ? ` Reason: ${reason}` : ""}`,
        body: [what, ...(reason ? ["", `Reason: ${reason}`] : [])].join("\n"),
        application_ref: r.id,
        sent_by: by,
      },
    ]);
  } catch (e) {
    console.error(`PORTAL_REFUND_DECLINE_NOT_ANNOUNCED ${r.id}: ${e.message}`);
    return { error: e.message };
  }
}

/* The maker's action on a request still with them: forward (Requested -> Pending, the checker's), return (pushback to the
   customer with a remark, logged in SAP's return tables as REFUND_REQ) or decline (final, remark required). */
export async function makerPortalRefundAction(user, b) {
  if (!permissions.receiptRefund.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}: only a maker forwards, returns or declines a customer's refund request.`, 403);
  const action = text(b?.action);
  if (!["forward", "return", "decline"].includes(action)) throw new DomainError("Choose forward, return or decline.");
  const remark = text(b?.remark);
  if (action === "decline" && !remark) throw new DomainError("Enter the reason for declining: the customer is told it.");
  if (action === "return" && !remark) throw new DomainError("Enter the remark for the customer: a request is returned only with a remark.");
  const data = await loadRequests();
  const r = data.requests.find((x) => x.id === text(b?.id));
  if (!r) throw new DomainError("That refund request no longer exists.", 404);
  if (r.status !== REFUND_STATUS.requested) throw new DomainError(`Refund request ${r.id} is ${r.status}, not waiting for the maker. Refresh the list.`, 409);
  const at = new Date().toISOString();
  if (action === "return") {
    await logPushback(PUSHBACK_TYPES.refund, r.id, { from: "MAKER", to: "CUSTOMER", by: user.username, remark });
    r.status = REFUND_STATUS.returned;
    r.remarks = remark;
    r.history.push({ at, by: user.username, action: "Returned to customer", note: remark });
    try {
      await storeRequests(data);
    } catch (e) {
      await withdrawOpenRound(PUSHBACK_TYPES.refund, r.id);
      throw e;
    }
    return { request: r, message: `Refund request ${r.id} returned to the customer for correction; the customer sees your remark.` };
  }
  if (action === "forward") {
    r.status = REFUND_STATUS.pending;
    r.forwardedBy = user.username;
    r.forwardedAt = at;
    r.history.push({ at, by: user.username, action: "Forwarded", ...(remark && { note: remark }) });
    await storeRequests(data);
    // Fire and forget: the customer is told it is with the checker; a failed push never changes the forward.
    void tellCustomer(r.customer, refundForwardedNotice(r, user.username));
    return { request: r, message: `Refund request ${r.id} sent to the checker.` };
  }
  r.status = REFUND_STATUS.declined;
  r.declinedBy = user.username;
  r.declinedAt = at;
  r.remarks = remark;
  r.history.push({ at, by: user.username, action: "Declined", note: remark });
  await storeRequests(data);
  const portal = await announceDecline(r, user.username);
  return { request: r, portal, message: `Refund request ${r.id} declined; the customer sees the reason.` };
}

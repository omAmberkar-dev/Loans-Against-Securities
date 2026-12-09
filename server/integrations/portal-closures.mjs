/*
 * A portal customer's Loan Closure requests (2026-11-23): the customer asks, in the Customer Self Service Portal, for a loan
 * facility of theirs to be closed; the request lands with the LAS maker, who runs LAS's OWN Loan Closure from it (the Initiate
 * button of the Loan Closure page: closureInitiate, docs/LOAN-CLOSURE.md) or declines it with a reason. There is no second
 * closure process: everything after the maker's Initiate (the checker's Approve / Reject / Pushback, the TPI unpledge, the sale,
 * the Closure Letter and No Dues Certificate, the CIBIL mark) is the existing flow on SAP's closure row.
 *
 *   closureOptions(portalId)          the customer's active facilities, each with whether it can be closed now and, if not, why
 *   listPortalClosures(portalId)      their requests, newest first, with the status read from SAP's closure row
 *   createPortalClosure(body)         a new request (status "Pending with Maker"), after LAS's own checks
 *   makerPortalClosures(user)         the maker's / checker's view of every request, with the loan details
 *   makerPortalClosureAction(user, b) { id, action: decline, remark }; the Initiate is the closureInitiate command, which links
 *                                     the request to the closure it makes (workspace/portal-closure-store.mjs)
 *
 * What the customer's status says (statusOf):
 *   Pending with Maker     no closure yet, or the checker pushed it back to the maker
 *   Pending with Checker   the maker initiated it (SAP closure Pending Approval)
 *   Approved               the checker approved it (In Progress while the steps run, then Completed)
 *   Rejected               the maker declined the request, or the checker rejected the closure; the reason is told
 *
 * The facility's own rules are LAS's (services/closure.mjs checkInitiate / checkClear on SAP's dues now): it must be Active,
 * with no closure under way, no dues, no principal owed, nothing ahead and no excess. They run when the customer asks, again at
 * the maker's Initiate and again at the checker's Approve, so a customer can only ever start what LAS would let a maker start.
 * A customer is scoped by their SAP business partner (the PORTAL-<id> LAS keeps), never by anything they send.
 * Refusals the customer may read are `customerSafe` (as portal-drawdowns.mjs); anything SAP did is a plain 503.
 */
import { randomUUID } from "node:crypto";
import { CLOSURE_STATUS, closureOf, isOpenClosure } from "../../src/utils/closure.js";
import { DomainError, permissions } from "../services/index.mjs";
import { checkClear } from "../services/closure.mjs";
import { closureOfRequest } from "../services/portal-closure-ref.mjs";
import { CLOSURE_REQUEST_STATUS, loadClosureRequests, storeClosureRequests, waitingRequestOf } from "../workspace/portal-closure-store.mjs";
import { loadWorkspace } from "../workspace/sap-workspace.mjs";
import { announce, closureNotice } from "./portal-events.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { portalIdOf } from "./portal-drawdowns.mjs";
import { readFacilityCheck } from "./sap/loan-closure.mjs";
import { sapService } from "./sap/customer.mjs";
import { closeCustomerRound, logPushback, PUSHBACK_TYPES, withdrawOpenRound } from "./sap/pushback-log.mjs";

export { portalIdOf };

/* What the routes read: replaced by the tests (a seeded workspace, a known partner, a fixed dues check). */
export const deps = {
  loadWorkspace: () => loadWorkspace(),
  findPartner: (portalId) => findSapCustomerForApplication(portalId),
  // The facility's dues check as SAP says now, or null when SAP cannot be read (never a guess).
  readCheck: async (s, p) => {
    try {
      return await readFacilityCheck(s, p, { allocation: sapService("lasAllocation"), master: sapService("trmMaster") });
    } catch (e) {
      console.error(`PORTAL_CLOSURE_CHECK_FAILED ${p?.id}: ${e.message}`);
      return null;
    }
  },
  announce: (partner, notices) => announce(partner, notices),
};

/* The LAS closure remark's own limit (ZinitRemarks, 200): the customer's note is what the maker's Initiate carries as its remark. */
export const MAX_NOTE = 200;
export const CUSTOMER_STATUS = { maker: "Pending with Maker", checker: "Pending with Checker", approved: "Approved", rejected: "Rejected", returned: "Returned for Correction" };

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const paise = (v) => Math.round(Number(v || 0) * 100);
const refuse = (message, status = 400) => Object.assign(new DomainError(message, status), { customerSafe: true });
const NOT_AVAILABLE = "This loan is not available for closure.";
const sanctionIdOf = (p) => text(p.id).replace("/", "-");
const sanctioned = (p) => Number(p.sanction ?? p.requested) || 0;

async function customerOf(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) throw refuse("Your customer account is not set up for loans yet. Please try again once your onboarding is approved.", 422);
  return partner;
}

/* The customer's own facilities: the applications of their SAP business partner that hold a Sanction No. */
const ownFacilities = (s, partner) => (s.proposals || []).filter((p) => unpadded(p.partner) === unpadded(partner) && p.sanctionNo);

/* Why the customer cannot ask now, in their words, or "" when LAS's own test passes (checkClear on SAP's dues: the same four rules as the
   maker's Initiate). No check at all is never read as clear. */
export function blockerOf(check) {
  if (!check) return "We could not check this loan's balance right now. Please try again in a little while.";
  try {
    checkClear(check, "blocked");
    return "";
  } catch {
    // The same order checkClear tests them in, so the words say what LAS refused.
    if (paise(check.dues) > 0) return "Dues are still payable on this loan. Please clear them before asking for it to be closed.";
    if (paise(check.principal) > 0) return "Principal is still outstanding on this loan. It can be closed once it is fully repaid.";
    if (check.futureFlows) return "This loan still has repayments ahead. It can be closed once it is repaid in full.";
    return "You hold an excess balance on this loan. Please request a refund of it first.";
  }
}

/*
 * The customer's status of a request and what to tell them of it. `closure` is SAP's row it points at (or undefined). A request that
 * points at a closure SAP cannot show now (its service not answering) reads as with the checker, where it last was.
 */
export function statusOf(r, closure) {
  if (r.status === CLOSURE_REQUEST_STATUS.declined)
    return { status: CUSTOMER_STATUS.rejected, stage: "Not Accepted", remark: text(r.remarks) };
  if (r.status === CLOSURE_REQUEST_STATUS.returned)
    return { status: CUSTOMER_STATUS.returned, stage: "Returned to You for Correction", remark: text(r.remarks) };
  if (!closure) return { status: CUSTOMER_STATUS.maker, stage: "With Your Relationship Manager", remark: "" };
  switch (closure?.status) {
    case CLOSURE_STATUS.returned:
      return { status: CUSTOMER_STATUS.maker, stage: "With Your Relationship Manager", remark: "" };
    case CLOSURE_STATUS.rejected:
      return { status: CUSTOMER_STATUS.rejected, stage: "Not Approved", remark: text(closure.remarks) };
    case CLOSURE_STATUS.running:
      return { status: CUSTOMER_STATUS.approved, stage: "Closure In Progress", remark: "" };
    case CLOSURE_STATUS.completed:
      return { status: CUSTOMER_STATUS.approved, stage: "Loan Closed", remark: "" };
    default:
      return { status: CUSTOMER_STATUS.checker, stage: "With the Approver", remark: "" };
  }
}

/* What the customer is told of a step: never the LAS user, never an internal error. */
const CUSTOMER_ACTION = {
  "Requested by customer": "Request submitted",
  "Closure initiated": "Sent for approval",
  Declined: "Not accepted",
  "Returned to customer": "Returned to you for correction",
  "Resubmitted by customer": "Resubmitted",
};
function historyOf(r, closure) {
  const rows = (r.history || []).map((h) => ({ at: h.at, action: CUSTOMER_ACTION[h.action] || h.action }));
  if (closure?.approvedOn) rows.push({ at: closure.approvedOn, action: "Approved" });
  if (closure?.status === CLOSURE_STATUS.rejected && closure.approvedOn) rows.push({ at: closure.approvedOn, action: "Not approved" });
  if (closure?.status === CLOSURE_STATUS.completed && closure.steps?.documents?.at) rows.push({ at: closure.steps.documents.at, action: "Loan closed" });
  return rows.filter((h) => h.at).sort((a, b) => text(a.at).localeCompare(text(b.at)));
}

/* A request as the portal shows it. `ref` is the id the notification and the portal link carry. */
export function requestOf(r, s) {
  const p = (s.proposals || []).find((x) => x.id === r.proposalId);
  const closure = closureOfRequest(r, s.closures);
  const { status, stage, remark } = statusOf(r, closure);
  return {
    id: r.id,
    status,
    stage,
    source: "customer",
    facilityId: p ? sanctionIdOf(p) : text(r.proposalId).replace("/", "-"),
    sanctionNo: unpadded(r.sanctionNo || p?.sanctionNo),
    amount: p ? sanctioned(p) : null,
    currency: p?.currency || "INR",
    requestedAt: r.requestedAt,
    note: text(r.note),
    remark,
    closedOn: status === CUSTOMER_STATUS.approved && closure?.status === CLOSURE_STATUS.completed ? text(closure.steps?.documents?.at || closure.approvedOn) : "",
    approvedOn: status === CUSTOMER_STATUS.approved ? text(closure?.approvedOn) : "",
    history: historyOf(r, closure),
  };
}

/* A closure the maker started on a customer's facility without a request from them: told to the customer only once approved (a closure
   still with the maker or the checker is LAS's working, and a rejected one is not something they asked for). */
function lasOwnedRequest(c, p) {
  const done = c.status === CLOSURE_STATUS.completed;
  return {
    id: `CLS-${c.companyCode}-${c.closureNo}`,
    status: CUSTOMER_STATUS.approved,
    stage: done ? "Loan Closed" : "Closure In Progress",
    source: "las",
    facilityId: sanctionIdOf(p),
    sanctionNo: unpadded(p.sanctionNo),
    amount: sanctioned(p),
    currency: p.currency || "INR",
    requestedAt: c.initiatedOn,
    note: "",
    remark: "",
    closedOn: done ? text(c.steps?.documents?.at || c.approvedOn) : "",
    approvedOn: text(c.approvedOn),
    history: [c.approvedOn && { at: c.approvedOn, action: "Approved" }, done && c.steps?.documents?.at && { at: c.steps.documents.at, action: "Loan closed" }].filter(Boolean),
  };
}

/* GET options: { facilities: [{ facilityId, sanctionNo, companyCode, amount, currency, startDate, endDate, eligible, reason, openRequestId }] } */
export async function closureOptions(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) return { facilities: [] };
  const s = await deps.loadWorkspace();
  const { requests } = await loadClosureRequests();
  const active = ownFacilities(s, partner).filter((p) => p.stage === 80);
  const facilities = await Promise.all(
    active.map(async (p) => {
      const open = openRequestOf(requests, s, p);
      // No SAP read for a facility that already has a request in flight: nothing can be raised on it.
      const reason = open ? "A closure request for this loan is already in progress." : blockerOf(await deps.readCheck(s, p));
      return {
        facilityId: sanctionIdOf(p),
        sanctionNo: unpadded(p.sanctionNo),
        companyCode: text(p.companyCode),
        amount: sanctioned(p),
        currency: p.currency || "INR",
        startDate: text(p.startDate),
        endDate: text(p.endDate),
        eligible: !open && !reason,
        reason,
        openRequestId: open?.id || "",
      };
    }),
  );
  return { facilities: facilities.sort((a, b) => a.sanctionNo.localeCompare(b.sanctionNo, undefined, { numeric: true })) };
}

/* The facility's request still in flight: waiting for the maker, or pointing at a closure that is not over. */
function openRequestOf(requests, s, p) {
  const waiting = waitingRequestOf(requests, p.id, s.closures);
  if (waiting) return waiting;
  return requests.find((r) => r.proposalId === p.id && isOpenClosure(closureOfRequest(r, s.closures)));
}

/* GET list: the customer's requests, newest first. */
export async function listPortalClosures(portalId) {
  const partner = await deps.findPartner(portalId);
  if (!partner) return [];
  const s = await deps.loadWorkspace();
  const { requests } = await loadClosureRequests();
  const mine = ownFacilities(s, partner);
  const ids = new Set(mine.map((p) => p.id));
  const rows = requests.filter((r) => ids.has(r.proposalId)).map((r) => requestOf(r, s));
  // The maker's own closures of this customer's facilities, once approved.
  const linked = new Set(requests.map((r) => closureOfRequest(r, s.closures)?.id).filter(Boolean));
  for (const c of s.closures || []) {
    const p = mine.find((x) => x.id === c.proposalId);
    if (p && !linked.has(c.id) && [CLOSURE_STATUS.running, CLOSURE_STATUS.completed].includes(c.status)) rows.push(lasOwnedRequest(c, p));
  }
  return rows.sort((a, b) => text(b.requestedAt).localeCompare(text(a.requestedAt)));
}

/* The note, as plain one-line text within the LAS remark's limit. */
const noteOf = (v) => text(v).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "").replace(/\s+/g, " ").slice(0, MAX_NOTE);

/* PUT: the customer's resubmission of a request the maker returned to them, with their note on what they corrected. It goes
   back to the maker (Requested), and the maker's pushback round in SAP closes (03). */
export async function resubmitPortalClosure(id, body) {
  const portalId = portalIdOf(body?.portalId);
  if (body?.note != null && typeof body.note !== "string") throw refuse("The note must be text.");
  const note = noteOf(body?.note);
  const data = await loadClosureRequests();
  const r = data.requests.find((x) => x.id === text(id));
  if (!r || text(r.portalId) !== portalId) throw refuse("This closure request cannot be changed.", 409);
  if (r.status !== CLOSURE_REQUEST_STATUS.returned) throw refuse("This closure request is not returned to you for correction.", 409);
  const at = new Date().toISOString();
  r.status = CLOSURE_REQUEST_STATUS.requested;
  if (note) r.note = note;
  r.history.push({ at, by: `portal:${portalId}`, action: "Resubmitted by customer", note });
  await storeClosureRequests(data);
  await closeCustomerRound(PUSHBACK_TYPES.closure, r.id).catch((e) => console.error(`PUSHBACK_CLOSE_FAILED CLOSURE_REQ ${r.id}: ${e.message}`));
  return requestOf(r, await deps.loadWorkspace());
}

/* POST: one request for one of the customer's own active facilities. */
export async function createPortalClosure(body) {
  const portalId = portalIdOf(body?.portalId);
  const facilityId = text(body?.facilityId);
  if (!/^[\w-]{1,40}$/.test(facilityId)) throw refuse("Choose the loan you want to close.");
  if (body?.note != null && typeof body.note !== "string") throw refuse("The note must be text.");
  const note = noteOf(body?.note);
  const partner = await customerOf(portalId);
  const s = await deps.loadWorkspace();
  // Only the customer's own facilities are looked in: another customer's id answers exactly as one that does not exist.
  const p = ownFacilities(s, partner).find((x) => sanctionIdOf(x) === facilityId);
  if (!p) throw refuse(NOT_AVAILABLE, 409);
  if (p.stage !== 80) throw refuse("Only an active loan can be closed.", 409);
  const data = await loadClosureRequests();
  if (openRequestOf(data.requests, s, p) || isOpenClosure(closureOf(p, s.closures))) throw refuse("A closure request for this loan is already in progress.", 409);
  const check = await deps.readCheck(s, p);
  const blocker = blockerOf(check);
  if (blocker) throw refuse(blocker, check ? 409 : 503);
  // The store is read again after SAP answered: a second request that got in meanwhile is refused, not doubled.
  const fresh = await loadClosureRequests();
  if (openRequestOf(fresh.requests, s, p)) throw refuse("A closure request for this loan is already in progress.", 409);
  const now = new Date().toISOString();
  const r = {
    id: `CR-${randomUUID().slice(0, 8).toUpperCase()}`,
    proposalId: p.id,
    companyCode: text(p.companyCode),
    sanctionNo: unpadded(p.sanctionNo),
    partner: unpadded(partner),
    portalId,
    note,
    status: CLOSURE_REQUEST_STATUS.requested,
    requestedAt: now,
    history: [{ at: now, by: "customer portal", role: "customer", action: "Requested by customer", ...(note && { note }) }],
  };
  fresh.requests.unshift(r);
  await storeClosureRequests(fresh);
  console.log(`PORTAL_CLOSURE_REQUESTED ${r.id} portal=${portalId} sanction=${r.sanctionNo}`);
  return requestOf(r, s);
}

/* The maker's / checker's list: every request with the loan's details, and for one still with the maker whether LAS's own test would let
   the Initiate through now (`blocker`, in the maker's words, empty when it would). */
export async function makerPortalClosures(user) {
  if (!permissions.refundView.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}: you cannot see customer closure requests.`, 403);
  const s = await deps.loadWorkspace();
  const { requests } = await loadClosureRequests();
  const rows = await Promise.all(
    requests.map(async (r) => {
      const p = (s.proposals || []).find((x) => x.id === r.proposalId);
      const closure = closureOfRequest(r, s.closures);
      const { status, stage, remark } = statusOf(r, closure);
      const waiting = r.status === CLOSURE_REQUEST_STATUS.requested && !closure;
      const blocker = waiting && p ? blockerForMaker(p, s, await deps.readCheck(s, p)) : "";
      return {
        id: r.id,
        status,
        stage,
        proposalId: r.proposalId,
        companyCode: r.companyCode,
        sanctionNo: unpadded(r.sanctionNo),
        customer: unpadded(p?.partner || r.partner),
        customerName: text(p?.partnerDesc),
        amount: p ? sanctioned(p) : null,
        currency: p?.currency || "INR",
        startDate: text(p?.startDate),
        endDate: text(p?.endDate),
        stageNo: p?.stage ?? null,
        note: text(r.note),
        remark,
        requestedAt: r.requestedAt,
        closureId: closure?.id || "",
        closureNo: text(closure?.closureNo),
        waiting,
        blocker,
        history: (r.history || []).map((h) => ({ at: h.at, by: h.by, action: h.action, ...(h.note && { note: h.note }) })),
      };
    }),
  );
  return rows.sort((a, b) => text(b.requestedAt).localeCompare(text(a.requestedAt)));
}

/* What would stop the maker's Initiate now, in LAS's own words (empty when nothing would). */
function blockerForMaker(p, s, check) {
  if (p.stage !== 80) return "Only an active facility can be closed.";
  if (isOpenClosure(closureOf(p, s.closures))) return "The facility already has a closure under way.";
  if (!check) return "The facility's dues could not be checked from SAP just now.";
  try {
    checkClear(check, "Closure cannot be started");
    return "";
  } catch (e) {
    return e.message;
  }
}

/* The decline told to the portal as a notice (it also lists the status by polling). Never throws. */
async function announceDecline(r, partner, by) {
  try {
    return await deps.announce(partner, [closureNotice("declined", { sanctionNo: r.sanctionNo, companyCode: r.companyCode, ref: r.id, reason: text(r.remarks) }, by)]);
  } catch (e) {
    console.error(`PORTAL_CLOSURE_DECLINE_NOT_ANNOUNCED ${r.id}: ${e.message}`);
    return { error: e.message };
  }
}

/* The maker's action on a request still with them: decline (final, a reason the customer sees) or return (pushback to the
   customer with a remark, logged in SAP's return tables as CLOSURE_REQ; the customer resubmits it). The Initiate is the Loan
   Closure page's own. */
export async function makerPortalClosureAction(user, b) {
  if (!permissions.closureInitiate.includes(user?.role)) throw new DomainError(`You are signed in as ${user?.role}: only a maker declines or returns a customer's closure request.`, 403);
  const action = text(b?.action);
  if (!["decline", "return"].includes(action)) throw new DomainError("A customer's closure request is started with Initiate Closure, returned to the customer, or declined: choose return or decline.");
  const remark = text(b?.remark);
  if (!remark) throw new DomainError(action === "return" ? "Enter the remark for the customer: a request is returned only with a remark." : "Enter the reason for declining: the customer is told it.");
  const data = await loadClosureRequests();
  const r = data.requests.find((x) => x.id === text(b?.id));
  if (!r) throw new DomainError("That closure request no longer exists.", 404);
  if (r.status !== CLOSURE_REQUEST_STATUS.requested || closureOfRequest(r, (await deps.loadWorkspace()).closures)) throw new DomainError(`Closure request ${r.id} is no longer with the maker. Refresh the list.`, 409);
  const at = new Date().toISOString();
  if (action === "return") {
    // Logged first; taken back if the request's own status is not saved.
    await logPushback(PUSHBACK_TYPES.closure, r.id, { from: "MAKER", to: "CUSTOMER", by: user.username, remark });
    r.status = CLOSURE_REQUEST_STATUS.returned;
    r.remarks = remark.slice(0, 500);
    r.history.push({ at, by: user.username, action: "Returned to customer", note: r.remarks });
    try {
      await storeClosureRequests(data);
    } catch (e) {
      await withdrawOpenRound(PUSHBACK_TYPES.closure, r.id);
      throw e;
    }
    return { request: r, message: `Closure request ${r.id} returned to the customer for correction; the customer sees your remark.` };
  }
  r.status = CLOSURE_REQUEST_STATUS.declined;
  r.declinedBy = user.username;
  r.declinedAt = at;
  r.remarks = remark.slice(0, 500);
  r.history.push({ at, by: user.username, action: "Declined", note: r.remarks });
  await storeClosureRequests(data);
  const portal = await announceDecline(r, r.partner, user.username);
  return { request: r, portal, message: `Closure request ${r.id} declined; the customer sees the reason.` };
}

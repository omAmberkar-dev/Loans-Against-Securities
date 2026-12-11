/*
 * A portal customer's request to update their Demat or Bank details (2026-11-21): the customer is missing the Demat details (needed before a
 * sanction) or the Bank details (needed before a drawdown). The portal writes the request straight to SAP (ZFS_SD_LASONB, LasChangeRequest,
 * kind DEMAT / BANK), and LAS's maker and checker decide it here, in SAP's change-request tables (sap/details-requests.mjs): there is no file
 * store (data/customer-details-requests.json is gone; AGENTS.md), no portal-facing HTTP route, and nothing is held in LAS.
 *
 *   listDetailsRequests(user, status)     the maker's and the checker's list, newest first
 *   detailsRequestAction(user, b)         { id, action: forward | approve | decline | send_back, remark }
 *
 * Maker-checker order: the maker forwards a Requested update to the checker, declines it with a reason, or returns it to the customer (send_back);
 * the checker approves a Forwarded one, the only step that writes the customer's record (the existing completeDetails: only the fields it holds
 * empty, under the checker's own session), declines it with a reason, or sends it back to the maker. The maker who forwarded it cannot approve or
 * send it back. A reason is the customer-visible customer_reason of T044; the checker's note to the maker is a return round (T024, entity type
 * CHANGE_REQ). The values include bank account numbers: they are never logged.
 */
import { DomainError, can, roleLabel } from "../services/index.mjs";
import { READINESS } from "../services/customer-readiness-rules.mjs";
import { completeDetails } from "./customer-readiness.mjs";
import { assertNoOverlap, overlapMap } from "./sap/change-request-overlap.mjs";
import { sapService } from "./sap/customer.mjs";
import { decideDetailsRequest, readDetailsRequest, readDetailsRequests, readSendBackRemarks, SAP_STATUS } from "./sap/details-requests.mjs";
import { createReturn, openRound, resubmitReturn, withdrawReturn } from "./sap/returns.mjs";
import { readAll } from "./sap/security-class.mjs";

export const STATUS = { requested: "Requested", forwarded: "Forwarded", returned: "Returned", applied: "Applied", declined: "Declined" };
export const KINDS = Object.keys(READINESS);

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");

/* What the routes read and do: replaced by the tests (a fake SAP, a fake T009). */
export const deps = {
  service: () => sapService("lasOnb"),
  completeDetails: (partner, kind, values, by) => completeDetails(partner, kind, values, by),
  // The customer's name by business partner, from T009 (the change request has none).
  names: async () => {
    const rows = await readAll(sapService("lasWeb"), "LasWebTP", "$select=BusinessPartner,ClientName", "customer names");
    return Object.fromEntries(rows.map((r) => [unpadded(r.BusinessPartner), text(r.ClientName)]));
  },
  now: () => new Date().toISOString(),
  // The SAP readers the module calls, replaced by the tests ({ readAll, request }); empty: the real ones.
  sap: {},
  // The checker's note to the maker is a return round of the generic return set (T024, entity type CHANGE_REQ, returned to MAKER).
  returns: {
    remarks: () => readSendBackRemarks(sapService("lasReturn")),
    open: (id) => openRound(sapService("lasReturn"), "CHANGE_REQ", id),
    create: (input) => createReturn(sapService("lasReturn"), input),
    resubmit: (id, round) => resubmitReturn(sapService("lasReturn"), "CHANGE_REQ", id, round),
    withdraw: (id, round) => withdrawReturn(sapService("lasReturn"), "CHANGE_REQ", id, round),
  },
};

/* A request as the maker's screen reads it (values included: the checker applies them). */
export const makerRequestOf = (r) => ({
  id: r.id,
  portalId: r.portalId,
  partner: r.partner,
  customerName: text(r.customerName),
  kind: r.kind,
  values: r.values || {},
  status: r.status,
  requestedAt: r.requestedAt,
  remark: text(r.remark),
  makerRemark: text(r.makerRemark),
  history: r.history || [],
});

const canView = (user) => can(user, "portalMakerAct") || can(user, "portalCheckerAct");

/* GET (session): status Requested | Forwarded | Returned | Applied | Declined | all (default all), newest first. */
export async function listDetailsRequests(user, status = "all") {
  if (!canView(user)) throw new DomainError(`You are signed in as ${roleLabel(user)}: you cannot see customers' details updates.`, 403);
  const want = text(status) || "all";
  if (want !== "all" && !Object.values(STATUS).includes(want)) throw new DomainError("status: Requested, Forwarded, Returned, Applied, Declined or all.");
  // The notes waiting for a maker are context for the list: a failure reading them does not hide the requests.
  const sendBacks = await deps.returns.remarks().catch(() => ({}));
  const requests = await readDetailsRequests(deps.service(), { names: await deps.names(), sendBacks }, deps.sap);
  // An open request sharing a detail with another open one of the customer is flagged on both rows (the maker rejects one first). Best effort too.
  const twins = await overlapMap(deps.service(), deps.sap).catch(() => ({}));
  return requests
    .filter((r) => want === "all" || r.status === want)
    .map((r) => ({ ...makerRequestOf(r), ...(twins[r.id] ? { duplicateOf: twins[r.id].map(({ id, kind, label }) => ({ id, kind, label })) } : {}) }));
}

const sameUser = (a, b) => !!a && text(a).toLowerCase() === text(b).toLowerCase();

export async function detailsRequestAction(user, b) {
  const action = text(b?.action);
  if (!["forward", "approve", "decline", "send_back"].includes(action)) throw new DomainError("Choose forward, approve, decline or send back.");
  const isMaker = can(user, "customerCreate");
  const isChecker = can(user, "portalCheckerAct");
  const remark = text(b?.remark);
  const id = text(b?.id);
  const service = deps.service();
  const decide = (rid, spec) => decideDetailsRequest(service, rid, spec, deps.sap);
  const at = deps.now();
  const snapshot = async (extra = {}) => {
    const r = await readDetailsRequest(service, id, extra, deps.sap);
    if (!r) throw new DomainError("That details update request no longer exists.", 404);
    return r;
  };
  const notWaiting = (r, want) => new DomainError(`Details update ${r.id} is ${r.status}, not ${want.toLowerCase()}. Refresh the list.`, 409);
  // The customer's name is only for the answer: a failure reading it does not undo or hide what was just done.
  const done = async () =>
    makerRequestOf(await snapshot({ names: await deps.names().catch(() => ({})), sendBacks: await deps.returns.remarks().catch(() => ({})) }));
  // An internal round (the checker's note to the maker) still open on this request: { round_no, ... }, or null.
  const internalRound = async () => {
    const open = await deps.returns.open(id);
    return open && String(open.status) === "05" ? open : null;
  };
  // The request left the maker's queue for good (declined, or returned to the customer): the open internal round is withdrawn. Best effort, never
  // undoing what was just decided; a failure is logged (no values) and the round can be withdrawn later.
  const closeInternalRound = async () => {
    try {
      const open = await internalRound();
      if (open) await deps.returns.withdraw(id, open.round_no);
    } catch (e) {
      console.error(`PORTAL_DETAILS_ROUND_NOT_CLOSED ${id}: ${e.message}`);
    }
  };
  const makerFields = { maker_user: user?.username, maker_at: at };
  const checkerFields = { checker_user: user?.username, checker_at: at };

  if (action === "forward") {
    if (!isMaker) throw new DomainError(`You are signed in as ${roleLabel(user)}: only a maker forwards a customer's details update to the checker.`, 403);
    const r = await snapshot();
    if (r.status !== STATUS.requested) throw notWaiting(r, STATUS.requested);
    // Never two open requests for one detail of a customer (change-request-overlap.mjs).
    await assertNoOverlap(service, id, deps.sap);
    // Forwarding answers the checker's note: its open round is closed (resubmitted) first, so the next send back is a new round.
    const waiting = await internalRound();
    if (waiting) await deps.returns.resubmit(id, waiting.round_no);
    await decide(id, { from: SAP_STATUS.requested, to: SAP_STATUS.forwarded, fields: makerFields });
    return done();
  }

  if (action === "decline") {
    if (!isMaker && !isChecker) throw new DomainError(`You are signed in as ${roleLabel(user)}: you cannot decline a customer's details update.`, 403);
    if (!remark) throw new DomainError("Enter the reason for declining: the customer is told it.");
    const r = await snapshot();
    if (r.status === STATUS.requested && !isMaker) throw new DomainError("Only the maker declines a request not yet forwarded to the checker.", 403);
    if (r.status === STATUS.forwarded && !isChecker) throw new DomainError("Only the checker declines a request the maker has forwarded.", 403);
    if (![STATUS.requested, STATUS.forwarded].includes(r.status)) throw notWaiting(r, STATUS.forwarded);
    const from = r.status === STATUS.requested ? SAP_STATUS.requested : SAP_STATUS.forwarded;
    await decide(id, { from, to: SAP_STATUS.rejected, fields: { customer_reason: remark, ...(from === SAP_STATUS.requested ? makerFields : checkerFields) } });
    await closeInternalRound();
    return done();
  }

  if (action === "send_back") {
    if (!remark) throw new DomainError("Enter the reason for sending it back: the reader is told it.");
    const r = await snapshot();
    // The checker sends a forwarded request back to the maker (it waits as Requested again); the maker sends a request
    // back to the customer (Returned: the customer sees the reason and may send the details again).
    if (r.status === STATUS.forwarded) {
      if (!isChecker) throw new DomainError("Only the checker sends a forwarded request back to the maker.", 403);
      if (sameUser(r.forwardedBy, user.username)) throw new DomainError("Maker and checker must be different users: you forwarded this update.", 403);
      // The note is a return round to the MAKER in the generic return set (T024, CHANGE_REQ), never customer_reason (the customer reads that). SAP allows
      // one open round per record, so a round already open (an earlier send back whose move failed) is reused.
      if (!(await internalRound())) {
        await deps.returns.create({ entityType: "CHANGE_REQ", entityKey: id, fromRole: "CHECKER", toRole: "MAKER", byUser: user.username, overallRemark: remark });
      }
      await decide(id, { from: SAP_STATUS.forwarded, to: SAP_STATUS.requested, fields: { maker_user: "", maker_at: null } });
      return done();
    }
    if (r.status === STATUS.requested) {
      if (!isMaker) throw new DomainError("Only the maker sends a request back to the customer.", 403);
      await decide(id, { from: SAP_STATUS.requested, to: SAP_STATUS.returned, fields: { customer_reason: remark, ...makerFields } });
      await closeInternalRound();
      return done();
    }
    throw notWaiting(r, STATUS.requested);
  }

  // approve: the checker's, on a forwarded request, by someone other than the maker who forwarded it.
  if (!isChecker) throw new DomainError(`You are signed in as ${roleLabel(user)}: only a checker approves a customer's details update.`, 403);
  const r = await snapshot();
  if (r.status !== STATUS.forwarded) throw notWaiting(r, STATUS.forwarded);
  if (sameUser(r.forwardedBy, user.username)) throw new DomainError("Maker and checker must be different users: you forwarded this update.", 403);
  await assertNoOverlap(service, id, deps.sap);
  // The customer's record first, under the checker's own session: a failure leaves the request Forwarded (the error is the caller's).
  // Approving again after a failure of the step below is safe: completeDetails fills only the fields the record still holds empty.
  await deps.completeDetails(r.partner, r.kind, r.values, user.username);
  try {
    await decide(id, {
      from: SAP_STATUS.forwarded,
      to: SAP_STATUS.applied,
      fields: { ...checkerFields, applied_at: at },
      expect: (head) => {
        if (sameUser(head.maker_user, user.username)) throw new DomainError("Maker and checker must be different users: you forwarded this update.", 403);
      },
    });
  } catch (e) {
    throw new DomainError(`The customer's record was updated, but SAP did not mark details update ${id} Applied: ${e.message} Approve it again (nothing is written twice).`, e.status || 502);
  }
  return done();
}

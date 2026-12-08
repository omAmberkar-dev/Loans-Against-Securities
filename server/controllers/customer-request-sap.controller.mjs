/*
 * Request customer account with SAP as the store (CUSTOMER_STORE=sap): what the three entry points
 * do instead of touching LAS's own database: the state the screens load, the maker's Send request,
 * and the checker's commands. Nothing here writes to, or reads from, the workspace.
 */
import { appUrlFor } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { createCustomerForRequest, sapService } from "../integrations/sap/customer.mjs";
import {
  CAPABILITIES,
  UNSUPPORTED,
  createRequest,
  decideRequest,
  filterFor,
  getRequest,
  listRequests,
  markApproved,
  markPortalApproved,
  PORTAL_APPROVED,
  rowToRequest,
  setStatus,
} from "../integrations/sap/customer-requests.mjs";
import { notifyRequestApproved, notifyRequestRejected } from "../integrations/notifications.mjs";
import { forwardToChecker, pushbackHistory, returnToCustomer, returnToMaker } from "../integrations/sap/onboarding-pushback.mjs";
import { CORRECTION_AREAS, MIN_REASON_LENGTH, joinPhone } from "../services/vendor-request-rules.mjs";
import { LAS_STATUS } from "../../src/utils/lasStatus.js";
import { DomainError, permissions } from "../services/index.mjs";

const store = () => sapService("lasWeb");
/* The most rows a screen loads at once; SAP's own count says when there are more. */
const PAGE = 500;

/* An audit line, in the server log: the audit trail lives in the workspace database, which this store does not use. */
const auditLog = (user, action, id, detail = "") =>
  console.log(`CUSTOMER_REQUEST_AUDIT ${action} request=${id} by=${user.username}${detail ? " " + detail : ""}`);

/**
 * { customerRequests, customerStore } for GET /api/state. A SAP failure is not hidden and does not
 * take the screens down: the list is empty and the store carries the reason, so the queue can show it
 * with a Retry. Nothing is substituted for the rows SAP did not give.
 */
export async function sapState() {
  try {
    const { rows, count } = await listRequests(store(), { top: PAGE });
    return {
      customerRequests: rows.map(rowToRequest),
      customerStore: { ...CAPABILITIES, count, truncated: count > rows.length },
    };
  } catch (e) {
    return { customerRequests: [], customerStore: { ...CAPABILITIES, error: e.message } };
  }
}

/** The maker's Send request: the row is created in SAP; the request is real only once SAP says it is. */
export async function createInSap(values, user) {
  const request = await createRequest(store(), values, user.username);
  auditLog(user, "Submitted", request.id);
  return request;
}

/*
 * The maker's save of a request already in SAP, on the SAME row (never a new one):
 *
 *   Reversed (returned for correction, no SAP customer; human, 2026-10-19): Edit & Reapply. Only its
 *     maker may reapply; the row gets the corrected values, Status 01 again and the remark cleared.
 *   Pending (waiting for the checker; 2026-11-17, as a sanction's Edit before approval,
 *     commands/applications.mjs proposalEdit): Edit. Any maker may correct it (customerRequestEdit);
 *     it stays Status 01 and in the checker's queue. The checker then cannot be the one who edited it
 *     (`changedBy`, checked at approve / reject / return).
 *
 * An approved, rejected or reversed-after-approval request is never edited. A changed email or phone
 * number is verified first (`verifyNewEmail`, `verifyNewPhone`), before SAP is written. SAP's ETag,
 * read here, makes a save that races the checker's decision fail instead of overwriting it.
 * Returns { request, edited } (edited: the Pending case).
 */
export async function saveRequestInSap(id, values, user, verifyNewEmail = async () => {}, verifyNewPhone = async () => {}) {
  const row = await getRequest(store(), id);
  if (!row) throw new DomainError("Record not found.", 404);
  const request = rowToRequest(row);
  const edited = request.status === "Pending" && !request.sapCustomer;
  if (edited) {
    if (!permissions.customerRequestEdit.includes(user.role)) throw new DomainError("Only a maker can edit a customer request.", 403);
  } else {
    if (String(user.username).toLowerCase() !== String(request.createdBy).toLowerCase())
      throw new DomainError("Only the maker who sent this request can correct and resubmit it.");
    if (request.status !== "Reversed" || request.sapCustomer)
      throw new DomainError("Only a request waiting for the checker, or a reversed request awaiting maker correction, can be edited.");
  }
  const pan = String(values.pan || "").trim().toUpperCase();
  const { rows } = await listRequests(store(), { where: filterFor({ pan }), top: 2 });
  const other = rows.find((r) => r.RequestID !== id);
  if (other) throw new DomainError(`A customer request for this PAN already exists in SAP (${other.RequestID}).`);
  if (String(values.vendorEmail || "").trim().toLowerCase() !== String(request.email || "").trim().toLowerCase()) await verifyNewEmail();
  if (joinPhone(values.vendorPhoneCode, String(values.vendorPhone ?? "").replace(/\s/g, "")) !== String(request.phone || "").trim()) await verifyNewPhone();
  const saved = await decideRequest(store(), id, { etag: request.etag, code: LAS_STATUS.pending, remark: "", by: user.username, values });
  auditLog(user, edited ? "Edited" : "Resubmitted", id);
  return { request: saved, edited };
}

/* The Reversed case only, under its old name (Edit & Reapply). */
export async function resubmitInSap(id, values, user, verifyNewEmail, verifyNewPhone) {
  const { request } = await saveRequestInSap(id, values, user, verifyNewEmail, verifyNewPhone);
  return request;
}

/* The maker who last edited a pending request may not decide it too (four eyes, as with its creator). */
const editedBy = (request, user) =>
  request.status === "Pending" && request.changedBy && String(user.username).toLowerCase() === request.changedBy;
const EDITOR_DECIDES = "You edited this request, so another checker must decide it (maker and checker must be different users).";

/*
 * The checker's approval: SAP creates the customer business partner first, then the number is written
 * onto the request's row, which is what makes it Approved. The customer and the maker are emailed only
 * after both. Authorisation and the request's state are checked before anything is written to SAP.
 */
/* The request a checker acts on, read from SAP, after the role and maker / checker checks. */
async function forChecker(user, action, id) {
  if (!permissions[action].includes(user.role)) throw new DomainError("Your role cannot perform this action.");
  const row = await getRequest(store(), id);
  if (!row) throw new DomainError("Record not found.", 404);
  const request = rowToRequest(row);
  if (user.username === request.createdBy) throw new DomainError("Maker and checker must be different users.");
  if (editedBy(request, user)) throw new DomainError(EDITOR_DECIDES);
  return request;
}

/*
 * A self-service request's customer portal shows "under review" until its PortalStatus is 02, so after
 * LAS approves it in SAP the status moves on. Only then is the customer emailed, so a failure here is
 * retried by approving again: an Approved self-service row whose portal status is not 02 gets just this
 * step (its partner is already on the row, so none is created again).
 */
// A row the portal tracks: sent through Customer Central (SELF_SERVICE), or any row that carries a PortalStatus (a migrated customer
// with a portal login: its portal shows "under review" until the status is 02). Only those get the portal step at approval.
const portalTracked = (request) => request.selfService || request.portalStatus !== "";

async function approve({ req, res, user, id }) {
  const request = await forChecker(user, "customerRequestApprove", id);
  const portalRetry = request.status === "Approved" && portalTracked(request) && request.portalStatus !== PORTAL_APPROVED;
  if (request.status !== "Pending" && !portalRetry) throw new DomainError("Only a pending request can be approved.");
  // A customer's own request is approved only once its maker has forwarded it (PortalStatus 05).
  if (request.stage && request.stage !== "checker") throw new DomainError("The maker has not sent this request to the checker yet.", 409);
  let created = null;
  let approved = request;
  if (request.status === "Pending") {
    created = await createCustomerForRequest(request);
    approved = await markApproved(store(), id, {
      etag: request.etag,
      businessPartner: created.sapCustomer,
      approvedBy: user.username,
    });
  }
  if (portalTracked(approved)) {
    try {
      await markPortalApproved(store(), id, { etag: approved.etag, portalStatus: approved.portalStatus });
    } catch (e) {
      throw new DomainError(
        `Approved in SAP as customer ${approved.sapCustomer}, but the customer portal still shows the request as under review: ${e.message} Approve again to retry; the customer is emailed only once the portal is updated.`,
        e.status || 502,
      );
    }
  }
  auditLog(user, "Approved", id, `SAP customer ${approved.sapCustomer}${created?.adopted ? " (existing partner adopted)" : ""}`);
  const failures = await notifyRequestApproved({
    request: approved,
    approvedBy: user.username,
    reviewUrl: `${appUrlFor(req)}/#customers`,
  });
  return sendJson(res, 200, {
    ok: true,
    id,
    sapCustomer: approved.sapCustomer,
    message: `Successfully created — Customer Id ${approved.sapCustomer}`,
    // The customer exists in SAP either way; a failed email is said beside it, in red.
    ...(failures.length && { warning: `Customer ${approved.sapCustomer} is created, but an email notification failed: ${failures.join(" ")}` }),
  });
}

/*
 * The checker's Reject (final, Status 03) or Return for correction (Status 04, back to the maker),
 * with the remark in SAP's `remark` (human, 2026-10-19). Checked before anything is written: the
 * checker's role, not the maker, a pending request, a remark of at least MIN_REASON_LENGTH. A
 * rejection emails the customer its reason; a return emails nobody (the maker sees it in the queue).
 */
async function decide({ res, user, action, payload }) {
  const reject = action === "customerRequestReject";
  if (!permissions[action].includes(user.role)) throw new DomainError("Your role cannot perform this action.");
  const row = await getRequest(store(), payload?.id);
  if (!row) throw new DomainError("Record not found.", 404);
  const request = rowToRequest(row);
  if (user.username === request.createdBy) throw new DomainError("Maker and checker must be different users.");
  if (editedBy(request, user)) throw new DomainError(EDITOR_DECIDES);
  if (request.status !== "Pending") throw new DomainError(reject ? "Only a pending request can be rejected." : "Only a pending request can be returned for correction.");
  const text = String((reject ? payload.reason : payload.remarks) ?? "").trim();
  if (text.length < MIN_REASON_LENGTH)
    throw new DomainError(reject ? `Enter a rejection reason of at least ${MIN_REASON_LENGTH} characters.` : `Enter correction remarks of at least ${MIN_REASON_LENGTH} characters.`);
  // The areas to correct (the form's parts) travel in the remark: SAP keeps no list of them.
  const areas = reject ? [] : [...new Set((Array.isArray(payload.items) ? payload.items : []).filter((x) => CORRECTION_AREAS.includes(x)))];
  const remark = areas.length ? `${text} (Areas: ${areas.join(", ")})` : text;
  const decided = await decideRequest(store(), request.id, { etag: request.etag, code: reject ? LAS_STATUS.rejected : LAS_STATUS.reversed, remark, by: user.username });
  auditLog(user, reject ? "Rejected" : "Returned", request.id, remark);
  if (!reject)
    return sendJson(res, 200, { ok: true, id: request.id, message: `Request ${request.id} returned to ${request.createdBy} for correction. SAP keeps it as returned (Status 04) with your remarks.` });
  let failure = "";
  try {
    await notifyRequestRejected({ request: decided, reason: text, rejectedBy: user.username });
  } catch (e) {
    failure = e.message;
    console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${request.id}: ${e.message}`);
  }
  return sendJson(res, 200, {
    ok: true,
    id: request.id,
    message: `Request ${request.id} rejected. SAP keeps it as rejected (Status 03) with your reason. ${failure ? `The customer was not emailed: ${failure}` : "The customer has been emailed the reason."}`,
  });
}

/*
 * The checker's rejection: final, status 03 on the row. The table has no column for the reason, so
 * it goes to the customer by email and to the server log only; a failed email does not undo it.
 */
async function reject({ res, user, id, reason }) {
  const request = await forChecker(user, "customerRequestReject", id);
  if (request.status !== "Pending") throw new DomainError("Only a pending request can be rejected.");
  const why = String(reason ?? "").trim();
  if (why.length < MIN_REASON_LENGTH) throw new DomainError(`Enter a rejection reason of at least ${MIN_REASON_LENGTH} characters.`);
  await setStatus(store(), id, { etag: request.etag, status: "Rejected", changedBy: user.username });
  auditLog(user, "Rejected", id, `reason=${JSON.stringify(why)}`);
  let failure = "";
  try {
    await notifyRequestRejected({ request, reason: why, rejectedBy: user.username });
  } catch (e) {
    failure = e.message;
    console.error(`CUSTOMER_REQUEST_EMAIL_FAILED request=${id}: ${e.message}`);
  }
  return sendJson(res, 200, {
    ok: true,
    id,
    message: `Customer request rejected${failure ? `, but the email to the customer failed: ${failure}` : ". The customer has been emailed the reason."}`,
  });
}

/*
 * The checker's reversal of an approved request: status 04 on the row. The business partner SAP
 * created stays in SAP (LAS does not delete or block it) and stays on the row.
 */
async function reverse({ res, user, id, reason }) {
  const request = await forChecker(user, "customerRequestReverse", id);
  if (request.status !== "Approved") throw new DomainError("Only an approved request can be reversed.");
  const why = String(reason ?? "").trim();
  if (why.length < MIN_REASON_LENGTH) throw new DomainError(`Enter a reason for the reversal of at least ${MIN_REASON_LENGTH} characters.`);
  await setStatus(store(), id, { etag: request.etag, status: "Reversed", changedBy: user.username });
  auditLog(user, "Reversed", id, `SAP customer ${request.sapCustomer} reason=${JSON.stringify(why)}`);
  return sendJson(res, 200, {
    ok: true,
    id,
    message: `Customer request reversed.${request.sapCustomer ? ` SAP customer ${request.sapCustomer} is not changed in SAP.` : ""}`,
  });
}

/*
 * Pushback on a request the customer sent through Customer Central (onboarding-pushback.mjs, Stage 1: the whole
 * application, one step back, a remark always, every pushback a round in SAP's return tables).
 *   customerRequestForward           maker:   to the checker (PortalStatus 05)
 *   customerRequestReturnToCustomer  maker:   to the customer for correction (a CUSTOMER round; PortalStatus 04)
 *   customerRequestReturn            checker: to the maker, when the request is portal-tracked (a MAKER round; 01)
 *   customerRequestHistory           anyone:  the request's pushbacks, oldest first
 */
async function portalPushback({ res, user, action, payload }) {
  const id = String(payload?.id ?? "").trim();
  if (!id) throw new DomainError("Which request?", 400);
  if (action === "customerRequestHistory") return sendJson(res, 200, { ok: true, id, history: await pushbackHistory(id) });
  if (!permissions[action].includes(user.role)) throw new DomainError("Your role cannot perform this action.", 403);
  if (action === "customerRequestForward") {
    await forwardToChecker(id, { by: user.username });
    auditLog(user, "Forwarded", id);
    return sendJson(res, 200, { ok: true, id, message: `Request ${id} sent to the checker.` });
  }
  const remark = String(payload.remarks ?? payload.remark ?? "").trim();
  if (action === "customerRequestReturnToCustomer") {
    const r = await returnToCustomer(id, { by: user.username, remark, min: MIN_REASON_LENGTH });
    auditLog(user, "PushbackToCustomer", id, `round=${r.roundNo} remark=${JSON.stringify(remark)}`);
    return sendJson(res, 200, { ok: true, id, round: r.roundNo, message: `Request ${id} returned to the customer for correction (pushback ${r.roundNo}).` });
  }
  const r = await returnToMaker(id, { by: user.username, remark, min: MIN_REASON_LENGTH });
  auditLog(user, "PushbackToMaker", id, `round=${r.roundNo} remark=${JSON.stringify(remark)}`);
  return sendJson(res, 200, { ok: true, id, round: r.roundNo, message: `Request ${id} returned to the maker (pushback ${r.roundNo}).` });
}

/** POST /api/command for the customerRequest* actions. */
export async function sapCustomerRequestCommand({ req, res, user, body }) {
  const a = body.action;
  if (["customerRequestForward", "customerRequestReturnToCustomer", "customerRequestHistory"].includes(a)) return portalPushback({ res, user, action: a, payload: body.payload || {} });
  if (a === "customerRequestReturn") {
    const row = await getRequest(store(), body.payload?.id);
    if (row && rowToRequest(row).stage === "checker") {
      if (user.username === String(row.CreatedBy ?? "").toLowerCase()) throw new DomainError("Maker and checker must be different users.");
      return portalPushback({ res, user, action: a, payload: body.payload || {} });
    }
  }
  if (body.action === "customerRequestApprove") return approve({ req, res, user, id: body.payload?.id });
  if (body.action === "customerRequestReject" || body.action === "customerRequestReturn") return decide({ res, user, action: body.action, payload: body.payload || {} });
  // A resubmission goes through the Send request endpoint; any other action is unknown here.
  throw new DomainError(UNSUPPORTED, 501);
}

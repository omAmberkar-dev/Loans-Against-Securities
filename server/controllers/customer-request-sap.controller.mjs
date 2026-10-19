/*
 * Request customer account with SAP as the store (CUSTOMER_STORE=sap): what the three entry points
 * do instead of touching LAS's own database: the state the screens load, the maker's Send request,
 * and the checker's commands. Nothing here writes to, or reads from, the workspace.
 */
import { sendJson } from "../http/response.mjs";
import { createCustomerForRequest, sapService } from "../integrations/sap/customer.mjs";
import {
  CAPABILITIES,
  UNSUPPORTED,
  createRequest,
  getRequest,
  listRequests,
  markApproved,
  rowToRequest,
  setStatus,
} from "../integrations/sap/customer-requests.mjs";
import { notifyRequestApproved, notifyRequestRejected } from "../integrations/notifications.mjs";
import { DomainError, permissions } from "../services/index.mjs";
import { MIN_REASON_LENGTH } from "../services/vendor-request-rules.mjs";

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
  return request;
}

async function approve({ req, res, user, id }) {
  const request = await forChecker(user, "customerRequestApprove", id);
  if (request.status !== "Pending") throw new DomainError("Only a pending request can be approved.");
  const created = await createCustomerForRequest(request);
  const approved = await markApproved(store(), id, {
    etag: request.etag,
    businessPartner: created.sapCustomer,
    approvedBy: user.username,
  });
  auditLog(user, "Approved", id, `SAP customer ${approved.sapCustomer}${created.adopted ? " (existing partner adopted)" : ""}`);
  const failures = await notifyRequestApproved({
    request: approved,
    approvedBy: user.username,
    reviewUrl: `http://${req.headers.host}/#customers`,
  });
  return sendJson(res, 200, {
    ok: true,
    id,
    sapCustomer: approved.sapCustomer,
    message: `Customer request approved. SAP customer ${approved.sapCustomer}${
      failures.length ? `, but an email notification failed: ${failures.join(" ")}` : ". The customer and the maker have been emailed."
    }`,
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
    await notifyRequestRejected({ request, reason: why });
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

/** POST /api/command for the customerRequest* actions. */
export async function sapCustomerRequestCommand({ req, res, user, body }) {
  const { id, reason } = body.payload || {};
  if (body.action === "customerRequestApprove") return approve({ req, res, user, id });
  if (body.action === "customerRequestReject") return reject({ res, user, id, reason });
  if (body.action === "customerRequestReverse") return reverse({ res, user, id, reason });
  // Return, resubmit, and a submit that is not through the Send request endpoint.
  throw new DomainError(UNSUPPORTED, 501);
}

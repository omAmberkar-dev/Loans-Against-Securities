/*
 * Request customer account with SAP as the store (CUSTOMER_STORE=sap): what the three entry points
 * do instead of touching LAS's own database: the state the screens load, the maker's Send request,
 * and the checker's commands. Nothing here writes to, or reads from, the workspace.
 */
import { sendJson } from "../http/response.mjs";
import { createCustomerForRequest, effectiveSapMode, sapService } from "../integrations/sap/customer.mjs";
import {
  CAPABILITIES,
  UNSUPPORTED,
  createRequest,
  getRequest,
  listRequests,
  markApproved,
  rowToRequest,
} from "../integrations/sap/customer-requests.mjs";
import { notifyRequestApproved } from "../integrations/notifications.mjs";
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
 * The checker's approval: SAP creates the customer business partner first, then the number is written
 * onto the request's row, which is what makes it Approved. The customer and the maker are emailed only
 * after both. Authorisation and the request's state are checked before anything is written to SAP.
 */
async function approve({ req, res, user, id }) {
  if (!permissions.customerRequestApprove.includes(user.role)) throw new DomainError("Your role cannot perform this action.");
  if (effectiveSapMode() !== "live")
    throw new DomainError(
      "A request is approved by the SAP business partner number on its row, and LAS is running in simulation (SAP_MODE). Set SAP_MODE=live to approve.",
      503,
    );
  const row = await getRequest(store(), id);
  if (!row) throw new DomainError("Record not found.", 404);
  const request = rowToRequest(row);
  if (user.username === request.createdBy) throw new DomainError("Maker and checker must be different users.");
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

/** POST /api/command for the customerRequest* actions. */
export async function sapCustomerRequestCommand({ req, res, user, body }) {
  if (body.action === "customerRequestApprove") return approve({ req, res, user, id: body.payload?.id });
  // Reject, return, resubmit, and a submit that is not through the Send request endpoint.
  throw new DomainError(UNSUPPORTED, 501);
}

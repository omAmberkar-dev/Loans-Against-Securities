/*
 * The Loan Closure requests customers raise in the Customer Self Service Portal (2026-11-23). "The customer has asked, nobody
 * has acted yet" is kept in SAP (T049, integrations/sap/closure-requests.mjs); SAP's closure table (LasClosure,
 * services/closure.mjs) starts at the maker's Initiate.
 *
 *   { id: "CR-XXXXXXXX", proposalId: "1000/123", companyCode, sanctionNo, partner, portalId, note,
 *     status: "Requested" | "Declined", requestedAt,
 *     declinedBy, declinedAt, remarks (the maker's reason),
 *     history: [{ at, by, action, note? }] }                                 the audit trail
 *
 * The request is NOT linked to SAP's closure by a field here: the maker's Initiate starts the closure's own Initiate remark with
 * "Customer request CR-XXXXXXXX" (services/portal-closure-ref.mjs), so the link lives in SAP, readable by the browser build and the
 * server alike (this store is the backend's alone: in relay mode the commands run in the browser). Everything after the Initiate
 * (Pending with the checker, Approved, Rejected, the steps, the documents) is SAP's closure row, read from it, never copied here.
 */
import { sapService } from "../integrations/sap/customer.mjs";
import { readClosureRequestsFromSap, saveClosureRequestsToSap } from "../integrations/sap/closure-requests.mjs";
import { closureOfRequest } from "../services/portal-closure-ref.mjs";

// Returned: the maker pushed it back to the customer with a remark (human, 2026-12-07); the customer resubmits it.
export const CLOSURE_REQUEST_STATUS = { requested: "Requested", declined: "Declined", returned: "Returned" };
const storeFile = () => process.env.PORTAL_CLOSURE_STORE || path.join(rootDir, "data", "portal-closure-requests.json");


/* The requests, read from and written to SAP (T049). */
export const loadClosureRequests = () => readClosureRequestsFromSap(sapService("lasReq"));
export const storeClosureRequests = (data) => saveClosureRequestsToSap(sapService("lasReq"), data);

/* The request of this facility still waiting for the maker (not declined, no closure made from it yet), if any. */
export const waitingRequestOf = (requests, proposalId, closures = []) =>
  requests.find((r) => r.proposalId === proposalId && r.status === CLOSURE_REQUEST_STATUS.requested && !closureOfRequest(r, closures));

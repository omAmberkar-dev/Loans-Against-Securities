/*
 * The Loan Closure requests customers raise in the Customer Self Service Portal (2026-11-23): the one thing SAP has no
 * place for. SAP's closure table (LasClosure, services/closure.mjs) starts at the maker's Initiate, so "the customer has
 * asked, nobody has acted yet" lives here, beside the other portal stores (data/portal-closure-requests.json,
 * PORTAL_CLOSURE_STORE names another; same safe write as the refund requests).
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
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { rootDir, sapStores } from "../config.mjs";
import { sapService } from "../integrations/sap/customer.mjs";
import { readClosureRequestsFromSap, saveClosureRequestsToSap } from "../integrations/sap/closure-requests.mjs";
import { DomainError } from "../services/errors.mjs";
import { closureOfRequest } from "../services/portal-closure-ref.mjs";
import { writeStore } from "./collateral-monitoring-store.mjs";

export const CLOSURE_REQUEST_STATUS = { requested: "Requested", declined: "Declined" };
const storeFile = () => process.env.PORTAL_CLOSURE_STORE || path.join(rootDir, "data", "portal-closure-requests.json");

export function readClosureRequests(file = storeFile()) {
  if (!existsSync(file)) return { requests: [] };
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return { ...data, requests: Array.isArray(data.requests) ? data.requests : [] };
  } catch (e) {
    throw new DomainError(`The loan closure request store ${file} could not be read (${e.message}). It was left as it is.`, 500);
  }
}
export const saveClosureRequests = (data, file = storeFile()) => writeStore(data, file);

/* What the handlers use: with LAS_SAP_STORES=on the requests are T049 in SAP (integrations/sap/closure-requests.mjs), else the file above. */
export const loadClosureRequests = async () => (sapStores() ? readClosureRequestsFromSap(sapService("lasReq")) : readClosureRequests());
export const storeClosureRequests = async (data) => (sapStores() ? saveClosureRequestsToSap(sapService("lasReq"), data) : saveClosureRequests(data));

/* The request of this facility still waiting for the maker (not declined, no closure made from it yet), if any. */
export const waitingRequestOf = (requests, proposalId, closures = []) =>
  requests.find((r) => r.proposalId === proposalId && r.status === CLOSURE_REQUEST_STATUS.requested && !closureOfRequest(r, closures));

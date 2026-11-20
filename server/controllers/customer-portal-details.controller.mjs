/*
 * A portal customer's request to update their Demat / Bank details (2026-11-21; integrations/portal-details-requests.mjs),
 * for the Customer Onboarding portal's backend with its key in X-Portal-Key (no LAS session), the customer named by
 * portalId as the drawdowns do:
 *
 *   GET  /api/customer-portal/readiness?portalId=             { found, demat: { missing, request }, bank: { missing, request } }
 *   POST /api/customer-portal/details-update-requests         { portalId, kind: demat | bank, values } -> 201 { request }
 *
 * and, for LAS's Customer onboarding page (a session):
 *
 *   GET  /api/portal/details-requests?status=Requested|Applied|Declined|all   { requests }
 *   POST /api/portal/details-request-action { id, action: apply | decline, remark }   -> 200 { ok, request }
 *
 * The portal's POST only stores a request: its key may not write the customer's T009 row (sap/client.mjs). A maker applies it
 * under their own session. What reaches the portal is for the customer to read; anything SAP did is a plain 503.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { runPortalRead } from "../integrations/sap/client.mjs";
import { createDetailsRequest, listDetailsRequests, detailsRequestAction, portalIdOf, portalReadiness } from "../integrations/portal-details-requests.mjs";
import { forCustomer } from "./customer-portal-drawdowns.controller.mjs";

export const READINESS_UNAVAILABLE = "Your details cannot be checked right now. Please try again in a little while.";
export const DETAILS_NOT_SUBMITTED = "Your request could not be submitted right now. Please try again in a little while.";

export async function getPortalReadiness({ res, url }) {
  const portalId = portalIdOf(url.searchParams.get("portalId"));
  return sendJson(res, 200, await forCustomer("readiness", portalId, READINESS_UNAVAILABLE, () => portalReadiness(portalId)));
}

export async function postPortalDetailsRequest({ req, res }) {
  const body = await readJsonBody(req);
  // The POST reads the customer's T009 row (to see what is empty) but writes nothing to SAP: its scope is the read-only one, so a
  // write is refused there whatever is coded below it (app.mjs gives only the GETs that scope).
  const request = await runPortalRead(() => forCustomer("details-request", body?.portalId, DETAILS_NOT_SUBMITTED, () => createDetailsRequest(body)));
  return sendJson(res, 201, { request });
}

export async function getPortalDetailsRequests({ res, url, user }) {
  return sendJson(res, 200, { requests: listDetailsRequests(user, url.searchParams.get("status") || "all") });
}

export async function postPortalDetailsRequestAction({ req, res, user }) {
  const body = await readJsonBody(req);
  return sendJson(res, 200, { ok: true, request: await detailsRequestAction(user, body) });
}

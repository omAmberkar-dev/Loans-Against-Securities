/*
 * Customers' Demat / Bank details requests, for LAS's Customer onboarding page (a session; integrations/portal-details-requests.mjs):
 *
 *   GET  /api/portal/details-requests?status=Requested|Forwarded|Returned|Applied|Declined|all   { requests }
 *   POST /api/portal/details-request-action { id, action: forward | approve | decline | send_back, remark }   -> 200 { ok, request }
 *
 * The requests are SAP's change-request rows (kind DEMAT / BANK), written by the customer portal itself; the portal no longer calls LAS about
 * them over HTTP (the readiness and create routes are gone), and nothing is stored in LAS. What the maker or checker does is written to SAP.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { listDetailsRequests, detailsRequestAction } from "../integrations/portal-details-requests.mjs";

export async function getPortalDetailsRequests({ res, url, user }) {
  return sendJson(res, 200, { requests: await listDetailsRequests(user, url.searchParams.get("status") || "all") });
}

export async function postPortalDetailsRequestAction({ req, res, user }) {
  const body = await readJsonBody(req);
  return sendJson(res, 200, { ok: true, request: await detailsRequestAction(user, body) });
}

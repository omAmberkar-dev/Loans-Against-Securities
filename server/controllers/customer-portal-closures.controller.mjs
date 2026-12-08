/*
 * A portal customer's Loan Closure requests (2026-11-23; integrations/portal-closures.mjs), for the Customer Self Service Portal's
 * backend with its key in X-Portal-Key (no LAS session), the customer named by portalId as the drawdowns and refunds do:
 *
 *   GET  /api/customer-portal/closure-options?portalId=   their active loans, each with whether it can be closed now
 *   GET  /api/customer-portal/closure-requests?portalId=  their requests, newest first, the status read from SAP's closure row
 *   POST /api/customer-portal/closure-requests            { portalId, facilityId, note? } -> 201 { request }
 *
 * and, for LAS's Loan Closure page (a session):
 *
 *   GET  /api/portal/closure-requests                     every customer request with the loan's details (maker, checker, admin)
 *   POST /api/portal/closure-action { id, action: decline, remark }   the maker's decline (the Initiate is the closureInitiate command)
 *
 * What reaches the portal is for the customer to read: LAS's own refusal (400, 409, 422); anything SAP did is a plain 503.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { closureOptions, createPortalClosure, listPortalClosures, makerPortalClosureAction, makerPortalClosures, portalIdOf, resubmitPortalClosure } from "../integrations/portal-closures.mjs";
import { forCustomer } from "./customer-portal-drawdowns.controller.mjs";

export const CLOSURES_UNAVAILABLE = "Your loan closure details cannot be loaded right now. Please try again in a little while.";
export const CLOSURE_NOT_SUBMITTED = "Your loan closure request could not be submitted right now. Please try again in a little while.";

export async function getPortalClosureOptions({ res, url }) {
  const portalId = portalIdOf(url.searchParams.get("portalId"));
  return sendJson(res, 200, await forCustomer("closure-options", portalId, CLOSURES_UNAVAILABLE, () => closureOptions(portalId)));
}

export async function getPortalClosureRequests({ res, url }) {
  const portalId = portalIdOf(url.searchParams.get("portalId"));
  return sendJson(res, 200, { requests: await forCustomer("closures", portalId, CLOSURES_UNAVAILABLE, () => listPortalClosures(portalId)) });
}

export async function postPortalClosureRequest({ req, res }) {
  const body = await readJsonBody(req);
  const request = await forCustomer("closure", body?.portalId, CLOSURE_NOT_SUBMITTED, () => createPortalClosure(body));
  return sendJson(res, 201, { request });
}

/* PUT /api/customer-portal/closure-requests/<id> { portalId, note? }: the customer's resubmission of a returned request. */
export async function putPortalClosureRequest({ req, res, params, url }) {
  const body = await readJsonBody(req);
  const id = params?.id ?? decodeURIComponent(String(url?.pathname || "").split("/").pop());
  const request = await forCustomer("closure-resubmit", body?.portalId, CLOSURE_NOT_SUBMITTED, () => resubmitPortalClosure(id, body));
  return sendJson(res, 200, { request });
}

export async function getMakerPortalClosures({ res, user }) {
  return sendJson(res, 200, { requests: await makerPortalClosures(user) });
}

export async function postPortalClosureAction({ req, res, user }) {
  const body = await readJsonBody(req);
  const { request, message } = await makerPortalClosureAction(user, body);
  return sendJson(res, 200, { ok: true, request, message });
}

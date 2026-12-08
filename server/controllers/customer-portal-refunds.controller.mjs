/*
 * A portal customer's refund requests (2026-11-20; integrations/portal-refunds.mjs), for the Customer Onboarding
 * portal's backend with its key in X-Portal-Key (no LAS session), the customer named by portalId as the drawdowns do:
 *
 *   GET  /api/customer-portal/refund-options?portalId=   their receipts with an excess to refund (rupees)
 *   GET  /api/customer-portal/refund-requests?portalId=  their requests, newest first
 *   POST /api/customer-portal/refund-requests            { portalId, lines: [{ receiptId, amount }], note? } -> 201 { request }
 *
 * and, for LAS's Refund page (a session, a maker):
 *
 *   POST /api/portal/refund-action { id, action: forward | decline, remark }   -> 200 { ok, request }
 *
 * What reaches the portal is for the customer to read: LAS's own refusal (400, 409, 422); anything SAP did is a plain 503.
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { createPortalRefund, listPortalRefunds, makerPortalRefundAction, portalIdOf, portalRefundOptions, resubmitPortalRefund } from "../integrations/portal-refunds.mjs";
import { forCustomer } from "./customer-portal-drawdowns.controller.mjs";

export const REFUNDS_UNAVAILABLE = "Your refunds cannot be loaded right now. Please try again in a little while.";
export const REFUND_NOT_SUBMITTED = "Your refund request could not be submitted right now. Please try again in a little while.";

export async function getPortalRefundOptions({ res, url }) {
  const portalId = portalIdOf(url.searchParams.get("portalId"));
  return sendJson(res, 200, await forCustomer("refund-options", portalId, REFUNDS_UNAVAILABLE, () => portalRefundOptions(portalId)));
}

export async function getPortalRefundRequests({ res, url }) {
  const portalId = portalIdOf(url.searchParams.get("portalId"));
  return sendJson(res, 200, { requests: await forCustomer("refunds", portalId, REFUNDS_UNAVAILABLE, () => listPortalRefunds(portalId)) });
}

export async function postPortalRefundRequest({ req, res }) {
  const body = await readJsonBody(req);
  const request = await forCustomer("refund", body?.portalId, REFUND_NOT_SUBMITTED, () => createPortalRefund(body));
  return sendJson(res, 201, { request });
}

/* PUT /api/customer-portal/refund-requests/<id> { portalId, lines, note? }: the customer's correction of a returned request. */
export async function putPortalRefundRequest({ req, res, url }) {
  const body = await readJsonBody(req);
  const id = decodeURIComponent(String(url?.pathname || "").split("/").pop());
  const request = await forCustomer("refund-resubmit", body?.portalId, REFUND_NOT_SUBMITTED, () => resubmitPortalRefund(id, body));
  return sendJson(res, 200, { request });
}

export async function postPortalRefundAction({ req, res, user }) {
  const body = await readJsonBody(req);
  const { request, message } = await makerPortalRefundAction(user, body);
  return sendJson(res, 200, { ok: true, request, message });
}

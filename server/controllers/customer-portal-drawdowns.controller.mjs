/*
 * A portal customer's drawdown requests (human, 2026-11-16; integrations/portal-drawdowns.mjs), for
 * the Customer Onboarding portal's backend, with its key in X-Portal-Key (no LAS session):
 *
 *   GET  /api/customer-portal/drawdowns/options?portalId=   their sanctions, the choices and fields
 *   GET  /api/customer-portal/drawdowns?portalId=           every drawdown on their sanctions
 *   POST /api/customer-portal/drawdowns                     a new request (LAS's drawdownRequest)
 *   PUT  /api/customer-portal/drawdowns/<id>                the correction of one returned to them
 *
 * and, for LAS's screens (a session):
 *
 *   GET  /api/portal/drawdown-origins                       every portal request's workflow record
 *   POST /api/portal/drawdown-action { id, action, remark } the maker's forward / return / reject
 *
 * What reaches the portal is for the customer to read: LAS's own validation message (400), a 404,
 * 409 or 422 as said; anything SAP or the relay did is a plain 503, its reason in the server log.
 * The portal's writes run in its write scope (sap/client.mjs runPortalLoanWrite: in relay mode
 * through the job relay as the technical user, LasDrawdown POST / PATCH only).
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import {
  createPortalDrawdown,
  listPortalDrawdowns,
  makerPortalDrawdownAction,
  portalDrawdownOptions,
  portalDrawdownOrigins,
  portalIdOf,
  resubmitPortalDrawdown,
} from "../integrations/portal-drawdowns.mjs";
import { portalReadFailure, runPortalLoanWrite } from "../integrations/sap/client.mjs";
import { DomainError } from "../services/index.mjs";

export const DRAWDOWN_PREFIX = "/api/customer-portal/drawdowns/";
export const DRAWDOWNS_UNAVAILABLE = "Your drawdowns cannot be loaded right now. Please try again in a little while.";
export const DRAWDOWN_NOT_SUBMITTED = "Your drawdown request could not be submitted right now. Please try again in a little while.";

/* The customer-safe refusal as it is; anything else logged and answered with `plain` (503). */
export async function forCustomer(what, portalId, plain, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e.customerSafe) throw e;
    console.error(`CUSTOMER_PORTAL_FAILED ${what} portal=${String(portalId ?? "").slice(0, 12)} reason=${portalReadFailure() || "SAP_ERROR"}: ${e.message}`);
    throw new DomainError(plain, 503);
  }
}

/* GET /api/customer-portal/drawdowns/options?portalId= */
export async function getPortalDrawdownOptions({ res, url }) {
  const portalId = portalIdOf(url.searchParams.get("portalId"));
  return sendJson(res, 200, await forCustomer("drawdown-options", portalId, DRAWDOWNS_UNAVAILABLE, () => portalDrawdownOptions(portalId)));
}

/* GET /api/customer-portal/drawdowns?portalId= */
export async function getPortalDrawdowns({ res, url }) {
  const portalId = portalIdOf(url.searchParams.get("portalId"));
  return sendJson(res, 200, { drawdowns: await forCustomer("drawdowns", portalId, DRAWDOWNS_UNAVAILABLE, () => listPortalDrawdowns(portalId)) });
}

/* POST /api/customer-portal/drawdowns — 201 { drawdown } */
export async function postPortalDrawdown({ req, res }) {
  const body = await readJsonBody(req);
  const drawdown = await runPortalLoanWrite(() => forCustomer("drawdown", body?.portalId, DRAWDOWN_NOT_SUBMITTED, () => createPortalDrawdown(body)));
  return sendJson(res, 201, { drawdown });
}

/* PUT /api/customer-portal/drawdowns/<id> — 200 { drawdown } */
export async function putPortalDrawdown({ req, res, url }) {
  const id = url.pathname.slice(DRAWDOWN_PREFIX.length);
  if (!/^[\w%-]{1,60}$/.test(id)) throw new DomainError("Drawdown request not found.", 404);
  const body = await readJsonBody(req);
  const drawdown = await runPortalLoanWrite(() => forCustomer("drawdown-resubmit", body?.portalId, DRAWDOWN_NOT_SUBMITTED, () => resubmitPortalDrawdown(id, body)));
  return sendJson(res, 200, { drawdown });
}

/* GET /api/portal/drawdown-origins — { drawdowns: { "<companyCode>/<SrNo>": record } } */
export async function getPortalDrawdownOrigins({ res }) {
  return sendJson(res, 200, { drawdowns: await portalDrawdownOrigins() });
}

/* POST /api/portal/drawdown-action { id, action: forward | return | reject, remark } */
export async function postPortalDrawdownAction({ req, res, user }) {
  const body = await readJsonBody(req);
  const result = await makerPortalDrawdownAction(user, body);
  return sendJson(res, 200, { ok: true, ...result });
}

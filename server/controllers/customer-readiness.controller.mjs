/*
 * A customer's Demat / Bank details before a sanction or a drawdown (human, 2026-11-20; integrations/customer-readiness.mjs):
 *
 *   GET  /api/customers/readiness?partner=&kind=demat|bank        { found, requestId, missing: [{ key, label }] }
 *   POST /api/customers/complete-details { partner, kind, values } the maker's "Update details": writes what the T009 row
 *                                                                   holds empty; { filled, missing }
 * Reading needs a signed-in user; updating needs a role that may raise a customer request (customerCreate: maker, admin).
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { completeDetails, readiness } from "../integrations/customer-readiness.mjs";
import { announce, detailsNeededNotice } from "../integrations/portal-events.mjs";
import { DomainError, permissions } from "../services/index.mjs";

export async function getCustomerReadiness({ res, url }) {
  return sendJson(res, 200, await readiness(url.searchParams.get("partner"), url.searchParams.get("kind")));
}

/*
 * POST /api/customers/details-needed { partner, kind }: the sanction or drawdown is held back for the customer's missing
 * details, so the customer's portal is told which ones (portal-events.mjs). { missing, asked }: asked when the portal has
 * the notice (or had it already today); nothing is sent for a customer with no record or nothing missing.
 */
export async function postCustomerDetailsNeeded({ req, res, user }) {
  if (!permissions.customerCreate.includes(user.role))
    throw new DomainError(`You are signed in as ${user.role}; only a maker asks a customer for their details.`, 403);
  const { partner, kind } = await readJsonBody(req);
  const held = await readiness(partner, kind);
  if (!held.found || !held.missing.length) return sendJson(res, 200, { missing: [], asked: false });
  const day = new Date().toISOString().slice(0, 10);
  const outcome = await announce(partner, [detailsNeededNotice(kind, held.missing, partner, day, user.username)]);
  const answer = outcome.notices?.[0] || outcome;
  return sendJson(res, 200, { missing: held.missing, asked: Boolean(answer.pushed || answer.queued || answer.duplicate) });
}

export async function postCompleteCustomerDetails({ req, res, user }) {
  if (!permissions.customerCreate.includes(user.role))
    throw new DomainError(`You are signed in as ${user.role}; only a maker completes a customer's details.`, 403);
  const { partner, kind, values } = await readJsonBody(req);
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new DomainError("values: the fields to save.");
  return sendJson(res, 200, await completeDetails(partner, kind, values, user.username));
}

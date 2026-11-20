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
import { DomainError, permissions } from "../services/index.mjs";

export async function getCustomerReadiness({ res, url }) {
  return sendJson(res, 200, await readiness(url.searchParams.get("partner"), url.searchParams.get("kind")));
}

export async function postCompleteCustomerDetails({ req, res, user }) {
  if (!permissions.customerCreate.includes(user.role))
    throw new DomainError(`You are signed in as ${user.role}; only a maker completes a customer's details.`, 403);
  const { partner, kind, values } = await readJsonBody(req);
  if (!values || typeof values !== "object" || Array.isArray(values)) throw new DomainError("values: the fields to save.");
  return sendJson(res, 200, await completeDetails(partner, kind, values, user.username));
}

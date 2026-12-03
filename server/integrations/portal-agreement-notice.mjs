/*
 * The "agreement sent" notice to the portal (contract v2 section 2), now an SAP event instead of an HTTP call with its own retry queue in
 * data/portal-agreements.json (AGENTS.md; Rakshit's migration plan, #las 2026-12-02: outbox/notices → T030). When the checker's Approve offers an
 * agreement (sap/sanction-agreement.mjs offerAgreement), LAS writes one LasEvent row (sap/agreement-sent-event.mjs) that the portal reads:
 *
 *   queueSentNotice(notice)    writes the event; { state: "delivered" } (an event already written is the delivery), or { state: "failed", lastError }.
 *                              Never throws: the checker's Approve does not wait on, or fail for, the portal. A failure is logged
 *                              (PORTAL_AGREEMENT_SENT_EVENT_FAILED) and Resend writes it again.
 *   noticeStatus(id)           { state, attempts, lastError, at } of the event, or null when none was written
 *   resendNotice(id)           writes the event of an agreement that has none; false when it was already written
 *   startAgreementNotices()    nothing to run any more (there is no queue to flush); kept so the server's start-up call stays as it was
 *
 * Needs no PORTAL_API_URL and no LAS_CALLBACK_SECRET. See sap/agreement-sent-event.mjs for what is unverified.
 */
import { parseAgreementId } from "../../src/utils/sanctionAgreement.js";
import { postSentEvent, findSentEvent } from "./sap/agreement-sent-event.mjs";
import { sapService } from "./sap/customer.mjs";

const text = (v) => String(v ?? "").trim();
const core = () => sapService("lasCore");

export async function queueSentNotice({ customerId, agreementId, version, reissue = false }, { post = postSentEvent, service = core } = {}) {
  try {
    const out = await post(service(), { customerId, agreementId, version, reissue });
    return { state: out.state, ...(out.at && { at: out.at }) };
  } catch (e) {
    console.error(`PORTAL_AGREEMENT_SENT_EVENT_FAILED ${agreementId}: ${e.message}`);
    return { state: "failed", lastError: e.message };
  }
}

export async function noticeStatus(agreementId, { find = findSentEvent, service = core } = {}) {
  const key = parseAgreementId(text(agreementId));
  if (!key) return null;
  const row = await find(service(), text(agreementId), key.version);
  return row ? { state: "delivered", attempts: 1, lastError: "", at: text(row.event_at) } : null;
}

export async function resendNotice(agreementId, deps = {}) {
  const key = parseAgreementId(text(agreementId));
  if (!key) return false;
  const find = deps.find || findSentEvent;
  const post = deps.post || postSentEvent;
  const service = (deps.service || core)();
  if (await find(service, text(agreementId), key.version)) return false;
  // The customer id is not on this screen: the agreement id (company-sr-version) is the event's key, the portal reads the customer from the agreement.
  await post(service, { customerId: "", agreementId: text(agreementId), version: key.version, reissue: false });
  return true;
}

export function startAgreementNotices() {
  return () => {};
}

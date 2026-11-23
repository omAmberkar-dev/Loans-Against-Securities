/*
 * The non-SAP services the frontend's SAP routes need (human, 2026-11-13: "FE is the only thing
 * that should ever call SAP ... BE should only be responsible for the non SAP calls"). The frontend
 * reads and writes SAP itself (routes/sap-routes.mjs, src/local-api/); what needs a secret only this
 * server holds comes here, already worked out:
 *
 *   POST /api/svc/mail           one e-mail, as composed in the browser (approval-mail.mjs there),
 *                                sent through LAS's mailbox (mailer.mjs: the SMTP login). Checkers
 *                                only: every customer e-mail follows a checker's approval or posting
 *   POST /api/svc/notify         one of the shared notification service's messages (its key)
 *   GET  /api/svc/tpi-pledging   TPI's pledging list (its key); ?fresh=1 skips the 5-second cache
 *   POST /api/svc/tpi-pledging   one pledging request to TPI
 *   POST /api/svc/portal-notify  one communication emailed to a portal customer, to the portal's
 *                                Notification Center (approval-mail.mjs). Checkers only, as the mail.
 *                                Through the outbox (portal-outbox.mjs): a portal that is down gets
 *                                it later ({ result: { queued: true } }), never lost
 *   POST /api/svc/closure-sim    DEV ONLY: one call to the simulated loan closure service (closure-sim.mjs)
 *   POST /api/svc/closure-kick   run the loan closure steps now (closure-processor.mjs), after an Approve
 *
 * Errors keep what the browser's callers read: the message and status, TPI's `fields`, and whether
 * TPI answered at all (`unanswered`).
 */
import { readJsonBody } from "../http/request.mjs";
import { sendJson } from "../http/response.mjs";
import { sendMail } from "../integrations/mailer.mjs";
import { simulatedRequest } from "../integrations/sap/closure-sim.mjs";
import { closureSimulationMode } from "../integrations/sap/registry.mjs";
import { kickClosureProcessor } from "../integrations/closure-processor.mjs";
import { notifyRequestApproved, notifyRequestRejected, notifyRequestSent } from "../integrations/notifications.mjs";
import { postPledging, readPledging } from "../integrations/tpi-pledging.mjs";
import { notifyCustomerFallbackEmail } from "../config.mjs";
import { deliverNotice } from "../integrations/portal-outbox.mjs";
import { queueSentNotice } from "../integrations/portal-agreement-notice.mjs";
import { DomainError } from "../services/index.mjs";

const MAIL_LIMIT = 25 * 1024 * 1024; // a few PDFs, base64
const failure = (res, e, extra = {}) =>
  sendJson(res, e.status || 502, { error: e.message, ...(e.fields && { fields: e.fields }), ...(e.unanswered && { unanswered: true }), ...extra });

export async function postServiceMail({ req, res, user }) {
  if (!["checker", "admin"].includes(user?.role)) throw new DomainError("Only a checker's approval or posting sends the customer an e-mail.", 403);
  const { message } = await readJsonBody(req, MAIL_LIMIT);
  if (!message || typeof message !== "object" || typeof message.subject !== "string") throw new DomainError("The e-mail is missing.");
  const attachments = Array.isArray(message.attachments)
    ? message.attachments.map((a) => ({
        filename: String(a.filename || "attachment"),
        contentType: String(a.contentType || "application/octet-stream"),
        content: Buffer.from(String(a.contentBase64 || ""), "base64"),
        ...(a.cid && { cid: String(a.cid) }),
      }))
    : undefined;
  // SAP has no e-mail for the customer: the configured fallback (NOTIFY_CUSTOMER_EMAIL), as before.
  const to = [].concat(message.to || []).filter(Boolean);
  try {
    const sent = await sendMail({ ...message, to: to.length ? to : notifyCustomerFallbackEmail, ...(attachments && { attachments }) });
    return sendJson(res, 200, sent);
  } catch (e) {
    return failure(res, e);
  }
}

const NOTICES = { notifyRequestApproved, notifyRequestRejected, notifyRequestSent };
export async function postServiceNotify({ req, res }) {
  const { kind, args } = await readJsonBody(req);
  const notice = Object.hasOwn(NOTICES, kind) ? NOTICES[kind] : null;
  if (!notice) throw new DomainError("Unknown notification.");
  try {
    return sendJson(res, 200, { result: (await notice(args || {})) ?? null });
  } catch (e) {
    return failure(res, e, { notification: true });
  }
}

export async function getServicePledging({ res, url }) {
  try {
    return sendJson(res, 200, { list: await readPledging({ fresh: url.searchParams.get("fresh") === "1" }) });
  } catch (e) {
    return failure(res, e);
  }
}

export async function postServicePledging({ req, res }) {
  const body = await readJsonBody(req);
  try {
    return sendJson(res, 200, await postPledging(body));
  } catch (e) {
    return failure(res, e);
  }
}

const NOTICE_TYPES = ["memo", "invoice", "email", "refund", "closure", "sanction", "drawdown", "receipt", "allocation", "collateral"];
export async function postServicePortalNotify({ req, res, user }) {
  if (!["checker", "admin"].includes(user?.role)) throw new DomainError("Only a checker's approval or posting tells a customer anything.", 403);
  // The email's PDFs ride along (base64), so the same limit as the email itself.
  const { notification } = await readJsonBody(req, MAIL_LIMIT);
  if (!notification || typeof notification !== "object" || Array.isArray(notification)) throw new DomainError("The notification is missing.");
  if (!/^\d+$/.test(String(notification.portal_id ?? ""))) throw new DomainError("portal_id must be the portal customer's id.");
  if (!NOTICE_TYPES.includes(notification.type)) throw new DomainError(`type must be one of ${NOTICE_TYPES.join(", ")}.`);
  try {
    // Who sent it is the signed-in user, never the tab's word.
    return sendJson(res, 200, { result: await deliverNotice({ ...notification, sent_by: user.username }) });
  } catch (e) {
    return failure(res, e);
  }
}

/* The "agreement sent" notice of an agreement the checker's Approve (in the browser) just offered: kept and sent to the portal (contract v2). */
export async function postServiceAgreementSent({ req, res, user }) {
  if (!["checker", "admin"].includes(user?.role)) throw new DomainError("Only a checker's approval offers an agreement.", 403);
  const b = (await readJsonBody(req)) || {};
  if (!/^\d{1,10}$/.test(String(b.customerId ?? ""))) throw new DomainError("customerId must be the portal customer's id.");
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(String(b.agreementId ?? ""))) throw new DomainError("agreementId is not valid.");
  const n = await queueSentNotice({ customerId: String(b.customerId), agreementId: b.agreementId, version: Number(b.version) || 1, reissue: !!b.reissue });
  return sendJson(res, 200, { result: { state: n.state } });
}

/* DEV ONLY: a call to the simulated closure service, from the browser (which has no store of its own). */
export async function postServiceClosureSim({ req, res }) {
  const b = await readJsonBody(req);
  if (!closureSimulationMode(process.env.CLOSURE_SIMULATION)) return sendJson(res, 404, { error: "Loan closure simulation is off (CLOSURE_SIMULATION)." });
  return sendJson(res, 200, simulatedRequest(undefined, b.method, b.path, b.query, b.body, b.headers));
}

/* The closure steps now, after an Approve made in the browser (the timer would take it at its next run). */
export async function postServiceClosureKick({ res }) {
  kickClosureProcessor();
  return sendJson(res, 200, { ok: true });
}

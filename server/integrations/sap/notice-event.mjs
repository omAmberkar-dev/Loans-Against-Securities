/*
 * A notice LAS sends a portal customer (memo, invoice, receipt, refund, closure, loan stage ...), written to SAP as an event beside its
 * Notification Center push. The same way the agreement's notice goes (sap/agreement-sent-event.mjs): one LasEvent row (T030, service
 * "lasCore") per notice, so the portal reads it from the event stream as well as receiving the push.
 *
 *   action     <type>.sent, e.g. sanction.sent, drawdown.sent, invoice.sent, receipt.sent, refund.sent
 *   obj_type   the notice type in capitals (SANCTION, INVOICE, RECEIPT ...)
 *   obj_key    the document id, else the application reference, sanction no or source key (60 chars)
 *   source_key the notice's source_key (160 chars): the event is written once per notice; a repeat of the same key is the duplicate
 *
 * after_json carries the notice's own facts (type, subject, summary, body, references). It never carries the PDFs (attachments) or the
 * refund record, and not the customer's address (the portal knows its own customer). A body that would make after_json too long is
 * left out and flagged (body_omitted); the summary stays.
 *
 * Off with PORTAL_NOTICE_EVENTS=off (the push goes on as before). A failure is logged (PORTAL_NOTICE_EVENT_FAILED) and never fails the push.
 * Nothing here is cached: the duplicate check reads T030 itself.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";
import { EVENT_SET } from "./agreement-sent-event.mjs";

export const NOTICE_EVENT_MAX = 8000;
const text = (v) => String(v ?? "").trim();
const quote = (v) => text(v).replace(/'/g, "''");
const enabled = () => String(process.env.PORTAL_NOTICE_EVENTS || "").toLowerCase() !== "off";

export const noticeAction = (type) => `${text(type).toLowerCase() || "notice"}.sent`;

/* The LasEvent body for one notice (the push body as LAS builds it, see portal-events.mjs / approval-mail.mjs). Pure. */
export function noticeEventBody(n, { now = new Date().toISOString() } = {}) {
  const sourceKey = text(n.source_key).slice(0, 160);
  const facts = Object.fromEntries(
    Object.entries({
      customer_id: text(n.portal_id),
      source_key: sourceKey,
      type: text(n.type),
      subject: n.subject,
      summary: n.summary,
      body: n.body,
      application_ref: n.application_ref,
      sanction_no: n.sanction_no,
      drawdown_no: n.drawdown_no,
      doc_kind: n.doc_kind,
      doc_id: n.doc_id,
      attachment: n.attachment,
      sent_at: n.sent_at,
    }).filter(([, v]) => v !== undefined && v !== null && text(v) !== ""),
  );
  let json = JSON.stringify(facts);
  if (json.length > NOTICE_EVENT_MAX) {
    const { body, ...rest } = facts;
    json = JSON.stringify({ ...rest, body_omitted: true });
  }
  return {
    source_key: sourceKey,
    target_app: "PORTAL",
    obj_type: text(n.type).toUpperCase().slice(0, 20) || "NOTICE",
    obj_key: text(n.doc_id || n.application_ref || n.sanction_no || sourceKey).slice(0, 60),
    obj_seq: 0,
    action: noticeAction(n.type),
    actor_role: "system",
    actor_user: text(n.sent_by) || "system",
    round_no: 1,
    status_before: "",
    status_after: "SENT",
    event_at: now,
    remark: "",
    before_json: "",
    after_json: json,
  };
}

/* Writes the notice's event once: { state: "delivered", duplicate? }. SAP refusing or not answering throws. */
export async function postNoticeEvent(core, n, deps = {}) {
  const body = noticeEventBody(n, { now: (deps.now || (() => new Date().toISOString()))() });
  const filter = `$filter=${encodeURIComponent(`source_key eq '${quote(body.source_key)}'`)}`;
  const rows = await (deps.readAll || readAll)(core, EVENT_SET, filter, "notice events");
  if (rows[0]) return { state: "delivered", duplicate: true };
  const res = await (deps.request || sapRequest)(core, "POST", EVENT_SET, "", body);
  if (res.status < 200 || res.status >= 300)
    throw new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} the ${body.action} event of ${body.source_key}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return { state: "delivered" };
}

/* Called for each notice pushed to the portal. Never throws; resolves to the outcome for the tests and logs failures. */
export async function recordNoticeEvent(n, deps = {}) {
  if (!enabled() || !text(n?.source_key)) return { skipped: "off" };
  try {
    const core = deps.core || (await import("./customer.mjs")).sapService("lasCore");
    return await postNoticeEvent(core, n, deps);
  } catch (e) {
    console.error(`PORTAL_NOTICE_EVENT_FAILED ${n?.source_key || ""}: ${e.message}`);
    return { error: e.message };
  }
}

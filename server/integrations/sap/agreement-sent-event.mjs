/*
 * "An agreement is ready to sign", told to the portal through SAP (Rakshit's migration plan, #las 2026-12-02: outbox/notices → T030; the plan's
 * Phase 3 "agreement.sent event (POST LasEvent)"), in place of the HTTP notice and its retry queue in data/portal-agreements.json.
 *
 *   one LasEvent row (T030, service "lasCore"): source_key "AGREEMENT|<agreement id>|<version>|SENT", target_app PORTAL, obj_type AGREEMENT,
 *   obj_key the agreement id, action agreement.sent, round_no the version, after_json { customer_id, agreement_id, version, reissue }.
 *
 *   findSentEvent(core, id, version)   the row, or null
 *   postSentEvent(core, notice)        { state: "delivered", duplicate?, at }: posts it once; one already there is the delivery (the key is unique,
 *                                      so a second Approve or a Resend cannot send it twice). SAP refusing or not answering throws.
 *
 * T030 is create-only (no update, no delete): a row, once written, stays. The portal reads the stream by its cursor, so there is no queue, no
 * attempt count and no lease to keep here: the SAP write is the delivery. UNVERIFIED against the portal: the exact fields the ABAP determination
 * `fillevent` fills (seq_no is read-only, event_uuid managed) and whether the portal reads this action have not been tried with a live row.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const EVENT_SET = "LasEvent";
export const SENT_ACTION = "agreement.sent";

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
export const sentKey = (agreementId, version) => `AGREEMENT|${text(agreementId)}|${Number(version) || 1}|SENT`;

export async function findSentEvent(core, agreementId, version, deps = {}) {
  const filter = `$filter=${encodeURIComponent(`source_key eq '${quote(sentKey(agreementId, version))}'`)}`;
  const rows = await (deps.readAll || readAll)(core, EVENT_SET, filter, "agreement events");
  return rows[0] || null;
}

export async function postSentEvent(core, { customerId, agreementId, version, reissue = false }, deps = {}) {
  const held = await findSentEvent(core, agreementId, version, deps);
  if (held) return { state: "delivered", duplicate: true, at: text(held.event_at) };
  const now = (deps.now || (() => new Date().toISOString()))();
  const body = {
    source_key: sentKey(agreementId, version).slice(0, 160),
    target_app: "PORTAL",
    obj_type: "AGREEMENT",
    obj_key: text(agreementId).slice(0, 60),
    obj_seq: 0,
    action: SENT_ACTION,
    actor_role: "system",
    actor_user: "system",
    round_no: Number(version) || 1,
    status_before: "",
    status_after: "SENT",
    event_at: now,
    remark: reissue ? "reissue" : "",
    before_json: "",
    after_json: JSON.stringify({ customer_id: text(customerId), agreement_id: text(agreementId), version: Number(version) || 1, reissue: !!reissue }),
  };
  const res = await (deps.request || sapRequest)(core, "POST", EVENT_SET, "", body);
  if (res.status < 200 || res.status >= 300)
    throw new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} the agreement-sent event of ${agreementId}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);
  return { state: "delivered", at: now };
}

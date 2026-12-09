/*
 * The customers' Demat and Bank details requests, read and decided in SAP's change-request tables instead of data/customer-details-requests.json
 * (AGENTS.md; the portal's SAP-SCHEMA-PLAN §5.4/5.5). The portal writes the request (kind DEMAT or BANK); LAS's maker and checker act on it.
 * Service "lasOnb" (ZFS_SD_LASONB), properties as read from the live $metadata on 2026-12-03:
 *
 *   LasChangeRequest       T044  key change_req_id (11): customer_id (the portal's CR… id), business_partner, kind, origin, status (20), origin_status,
 *                                requested_by_user, requested_at, maker_user, maker_at, checker_user, checker_at, applied_at, customer_reason (string),
 *                                local_last_changed_at (the ETag)
 *   LasChangeRequestValue  T045  key change_req_id + field_key (40): t009_field, old_value, new_value. The field keys are LAS's own
 *                                (demat_id, dp_id, bo_id, depository; account_holder_name, bank_name, branch_name, bank_account_no, ifsc_code).
 *
 * T044 status: REQUESTED (the maker's queue), FORWARDED (the checker's), RETURNED, REJECTED, APPLIED, CANCELLED; a blank status is a row the
 * portal has not finished writing and is not listed. customer_reason is the reason the customer reads (the maker's return, the decline).
 * The request the screens use is the file store's, unchanged: { id, portalId, partner, customerName, kind, values, status, requestedAt, remark,
 * makerRemark, forwardedBy, history }, status Requested | Forwarded | Returned | Applied | Declined (CANCELLED reads as Declined).
 *
 *   readDetailsRequests(service, { names })      the requests of kind DEMAT and BANK, newest first; `names` ({ [partner]: name }) fills customerName
 *   readDetailsRequest(service, id, { names })   one, or null
 *   decideDetailsRequest(service, id, { from, to, fields })   moves the request from status `from` to `to`, with `fields` (maker_user, customer_reason ...),
 *                                                PATCHed with the row's ETag (a 412 is read again once); a request no longer in `from` is a 409
 *
 * The history is rebuilt from the columns, as T044 has no history table. The checker's note when sending a forwarded request back to the maker is a
 * return round of the generic return set (T024, entity type CHANGE_REQ, returned to MAKER, overall remark; sap/returns.mjs), not customer_reason,
 * which the customer reads. readSendBackRemarks gives the notes still waiting for a maker (open rounds, status 05).
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const HEAD_SET = "LasChangeRequest";
export const VALUE_SET = "LasChangeRequestValue";
export const KIND_OF = { DEMAT: "demat", BANK: "bank" };
export const SAP_STATUS = { requested: "REQUESTED", forwarded: "FORWARDED", returned: "RETURNED", rejected: "REJECTED", applied: "APPLIED", cancelled: "CANCELLED" };
export const LAS_STATUS = { REQUESTED: "Requested", FORWARDED: "Forwarded", RETURNED: "Returned", REJECTED: "Declined", APPLIED: "Applied", CANCELLED: "Declined" };

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const ok = (res) => res.status >= 200 && res.status < 300;
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const headPath = (id) => `${HEAD_SET}(change_req_id='${quote(id)}')`;
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

/* The history, from the columns. `at` of a step is the time SAP holds for it. */
export function historyOf(h) {
  const status = text(h.status);
  const out = [{ at: text(h.requested_at), by: "customer portal", role: "customer", action: "Requested by customer" }];
  const maker = { at: text(h.maker_at), by: text(h.maker_user) };
  const checker = { at: text(h.checker_at), by: text(h.checker_user) };
  const reason = text(h.customer_reason);
  if (status === "FORWARDED" || status === "APPLIED") out.push({ ...maker, action: "Forwarded to checker" });
  if (status === "APPLIED") out.push({ at: text(h.applied_at) || checker.at, by: checker.by, action: "Approved and applied" });
  if (status === "RETURNED") out.push({ ...maker, action: "Returned to customer", note: reason });
  if (status === "REJECTED") out.push({ ...(checker.by ? checker : maker), action: "Declined", note: reason });
  if (status === "CANCELLED") out.push({ at: text(h.local_last_changed_at), by: "customer", role: "customer", action: "Cancelled" });
  return out.filter((e) => e.at || e.by);
}

/* A T044 header and its T045 values → the request the screens use; only the values of the kind's own keys. */
export function requestOf(h, values = [], names = {}, sendBacks = {}) {
  const kind = KIND_OF[text(h.kind)] || text(h.kind).toLowerCase();
  const status = LAS_STATUS[text(h.status)] || text(h.status);
  const partner = unpadded(h.business_partner);
  return {
    id: text(h.change_req_id),
    portalId: text(h.customer_id),
    partner,
    customerName: text(names[partner]),
    kind,
    values: Object.fromEntries(values.map((v) => [text(v.field_key), text(v.new_value)]).filter(([k, v]) => k && v !== "")),
    status,
    requestedAt: text(h.requested_at),
    remark: ["Declined", "Returned"].includes(status) ? text(h.customer_reason) : "",
    // The checker's note to the maker: the open internal return round of this request (T024, CHANGE_REQ), shown while it waits as Requested.
    makerRemark: status === "Requested" ? text(sendBacks[text(h.change_req_id)]) : "",
    // Who forwarded it (the checker must be someone else); the screens ignore it.
    forwardedBy: status === "Forwarded" ? text(h.maker_user) : "",
    history: historyOf(h),
  };
}

const valuesByRequest = (rows) => {
  const by = new Map();
  for (const v of rows) by.set(text(v.change_req_id), [...(by.get(text(v.change_req_id)) || []), v]);
  return by;
};

export async function readDetailsRequests(service, { names = {}, sendBacks = {} } = {}, deps = {}) {
  const all = deps.readAll || readAll;
  const kinds = Object.keys(KIND_OF).map((k) => `kind eq '${k}'`).join(" or ");
  const [heads, values] = await Promise.all([
    all(service, HEAD_SET, `$filter=${encodeURIComponent(kinds)}`, "customers' details requests"),
    all(service, VALUE_SET, "", "customers' details request values"),
  ]);
  const by = valuesByRequest(values);
  return heads
    .filter((h) => text(h.status)) // a row the portal has not finished writing has no status yet
    .map((h) => requestOf(h, by.get(text(h.change_req_id)) || [], names, sendBacks))
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt));
}

export async function readDetailsRequest(service, id, { names = {}, sendBacks = {} } = {}, deps = {}) {
  const res = await (deps.request || sapRequest)(service, "GET", headPath(id));
  if (res.status === 404) return null;
  if (!ok(res)) throw refused(`details request ${id}`, res);
  if (!KIND_OF[text(res.body.kind)]) return null;
  const filter = `$filter=${encodeURIComponent(`change_req_id eq '${quote(id)}'`)}`;
  const values = await (deps.readAll || readAll)(service, VALUE_SET, filter, `details request ${id} values`);
  return requestOf(res.body, values, names, sendBacks);
}

/* The checker's notes waiting for the maker: the open internal rounds (T024 status 05) of entity type CHANGE_REQ, { [change_req_id]: overall remark }. */
export async function readSendBackRemarks(returnService, deps = {}) {
  const filter = `$filter=${encodeURIComponent("entity_type eq 'CHANGE_REQ' and status eq '05'")}`;
  const rows = await (deps.readAll || readAll)(returnService, "LasReturn", filter, "returns waiting for the maker");
  return Object.fromEntries(rows.map((r) => [text(r.entity_key), text(r.overall_remark)]));
}

/* Moves a request from `from` to `to` with `fields`; read again once when the row changed under us (412). Returns the request as it is now. */
export async function decideDetailsRequest(service, id, { from, to, fields = {}, expect = (head) => {} }, deps = {}) {
  const request = deps.request || sapRequest;
  for (let attempt = 1; ; attempt++) {
    const read = await request(service, "GET", headPath(id));
    if (read.status === 404) throw new DomainError("That details update request no longer exists.", 404);
    if (!ok(read)) throw refused(`details request ${id}`, read);
    const head = read.body;
    if (!KIND_OF[text(head.kind)]) throw new DomainError("That request is not a Demat or Bank details update.", 404);
    const now = LAS_STATUS[text(head.status)] || text(head.status);
    if (text(head.status) !== from) throw new DomainError(`Details update ${id} is ${now}, not ${(LAS_STATUS[from] || from).toLowerCase()}. Refresh the list.`, 409);
    expect(head);
    const etag = head["@odata.etag"];
    if (!etag) throw new DomainError(`SAP did not return details request ${id} with an ETag (HTTP ${read.status}).`, 502);
    const res = await request(service, "PATCH", headPath(id), "", { status: to, ...fields }, { "if-match": etag });
    if (ok(res)) return;
    if (res.status === 412 && attempt === 1) continue;
    if (res.status === 412) throw new DomainError(`Details update ${id} was changed in SAP meanwhile. Refresh the list.`, 409);
    throw refused(`the change of details update ${id}`, res);
  }
}

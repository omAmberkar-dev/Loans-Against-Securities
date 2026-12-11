/*
 * One customer, one open request per detail (2026-12-10). The portal writes three kinds of change request to SAP (T044 header, T045
 * values): PROFILE (shown as "Portal change"), BANK and DEMAT (shown as "Details update"). Nothing in SAP stops a PROFILE and a BANK
 * request for the same Account No from being open together (CR_OPEN keeps one open request per kind), so LAS refuses to move either
 * on while the other is still open:
 *
 *   readOpenRequests(service, deps)        the open requests (REQUESTED or FORWARDED, any of the three kinds), with their field names
 *   overlapsOf(request, open)              the other open requests of the same customer that share a field with it
 *   overlapMap(service, deps)              { [request id]: [{ id, kind, label, fields }] } for every open request that has such a sibling
 *   assertNoOverlap(service, id, deps)     throws a 409 naming the other request when `id` shares a field with another open one
 *
 * Two requests share a field when any of their names meet: the portal writes its own key in field_key and the T009 column in
 * t009_field, and for bank and demat fields the two differ (ac_no / bank_account_no), so both are read, through one canonical name.
 * Rejecting, returning or completing a request closes it and lets the other proceed. The reads are SAP's: nothing is kept in LAS.
 */
import { DomainError } from "../../services/index.mjs";
import { readAll } from "./security-class.mjs";

export const HEAD_SET = "LasChangeRequest";
export const VALUE_SET = "LasChangeRequestValue";
export const OPEN_STATUSES = ["REQUESTED", "FORWARDED"];
export const OVERLAP_KINDS = ["PROFILE", "BANK", "DEMAT"];
export const KIND_LABEL = { PROFILE: "Portal change", BANK: "Details update, Bank", DEMAT: "Details update, Demat" };

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");

/* SAP's T009 names of the bank fields → the portal's keys (the same pairs as change-requests.mjs); any other name is its own. */
const CANON = { ac_name: "account_holder_name", bank_name: "bank_name", branch: "branch_name", ac_no: "bank_account_no", ifsc: "ifsc_code" };
export const canonicalField = (name) => {
  const n = text(name).toLowerCase();
  return CANON[n] || n;
};

const label = (field) => field.replace(/_/g, " ");

/* The open requests, each { id, kind, status, partner, customerId, fields: Set }. */
export async function readOpenRequests(service, deps = {}) {
  const all = deps.readAll || readAll;
  const status = OPEN_STATUSES.map((s) => `status eq '${s}'`).join(" or ");
  const kind = OVERLAP_KINDS.map((k) => `kind eq '${k}'`).join(" or ");
  const filter = `$filter=${encodeURIComponent(`(${status}) and (${kind})`)}`;
  const [heads, values] = await Promise.all([
    all(service, HEAD_SET, filter, "the open change requests"),
    all(service, VALUE_SET, "", "the open change requests' fields"),
  ]);
  const fieldsOf = new Map();
  for (const v of values) {
    const id = text(v.change_req_id);
    const set = fieldsOf.get(id) || new Set();
    for (const name of [v.field_key, v.t009_field]) if (text(name)) set.add(canonicalField(name));
    fieldsOf.set(id, set);
  }
  return heads
    .filter((h) => OPEN_STATUSES.includes(text(h.status).toUpperCase()) && OVERLAP_KINDS.includes(text(h.kind).toUpperCase()))
    .map((h) => ({
      id: text(h.change_req_id),
      kind: text(h.kind).toUpperCase(),
      status: text(h.status).toUpperCase(),
      partner: unpadded(h.business_partner),
      customerId: text(h.customer_id),
      fields: fieldsOf.get(text(h.change_req_id)) || new Set(),
    }));
}

const sameCustomer = (a, b) => (!!a.partner && a.partner === b.partner) || (!!a.customerId && a.customerId === b.customerId);

/* The other open requests of the same customer sharing a field with `request`: [{ id, kind, label, fields }]. */
export function overlapsOf(request, open) {
  return open
    .filter((o) => o.id !== request.id && sameCustomer(request, o))
    .map((o) => ({ id: o.id, kind: o.kind, label: KIND_LABEL[o.kind] || o.kind, fields: [...o.fields].filter((f) => request.fields.has(f)) }))
    .filter((o) => o.fields.length);
}

export async function overlapMap(service, deps = {}) {
  const open = await readOpenRequests(service, deps);
  const out = {};
  for (const r of open) {
    const others = overlapsOf(r, open);
    if (others.length) out[r.id] = others;
  }
  return out;
}

/* Refuses (409) while another open request of the same customer covers any field of request `id`. A request not open is not this guard's. */
export async function assertNoOverlap(service, id, deps = {}) {
  const open = await readOpenRequests(service, deps);
  const me = open.find((o) => o.id === text(id));
  if (!me) return;
  const [other] = overlapsOf(me, open);
  if (!other) return;
  throw new DomainError(
    `Request ${other.id} (${other.label}) already covers ${other.fields.map(label).join(", ")}. Reject or complete one of them first.`,
    409,
  );
}

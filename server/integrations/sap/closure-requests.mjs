/*
 * The Loan Closure requests customers raise in the portal, kept in SAP instead of data/portal-closure-requests.json (AGENTS.md; Rakshit's
 * migration plan, #las 2026-12-02: portal-closure-requests.json → T049). ZFS_SD_LASREQ (service "lasReq"), entity LasClosureRequest (T049,
 * key closure_req_id), properties as read from the live $metadata on 2026-12-03:
 *
 *   closure_req_id (11)  company_code (4)  sr_no (8)  sanction_no (13)  business_partner (10)  customer_id (10)  note (200)
 *   status (10)  requested_at  declined_by_user (100)  declined_at  remarks (500)  local_last_changed_at (computed)
 *
 * The request the controllers use is unchanged ({ id, proposalId: "1000/123", companyCode, sanctionNo, partner, portalId, note, status,
 * requestedAt, declinedBy, declinedAt, remarks, history }):
 *
 *   readClosureRequestsFromSap(service)        { requests } newest first, as the file store gave it
 *   saveClosureRequestsToSap(service, data)    writes the requests that are new or changed since the read
 *
 * `proposalId` is company_code + "/" + sr_no. A request has only two history entries, "Requested by customer" and, once the maker declines
 * it, "Declined" (portal-closures.mjs); both come from the columns above, so no history is stored. `customer_id` holds the portal's RequestID
 * (CR…, 10 characters); `remarks` is the maker's reason for declining, as in the file.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";

export const REQUEST_SET = "LasClosureRequest";

const SNAP = Symbol("closureRequestSnapshot");
const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");
const ok = (res) => res.status >= 200 && res.status < 300;
const requestPath = (id) => `${REQUEST_SET}(closure_req_id='${quote(id)}')`;
const iso = (v) => {
  const d = new Date(text(v));
  return text(v) && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};
const refused = (what, res) =>
  new DomainError(`SAP ${res.status === 502 ? "could not be reached, so" : "refused"} ${what}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 502 ? 503 : 502);

/* The T049 body of a request. */
export function headOf(r) {
  const [company, sr] = text(r.proposalId).split("/");
  return {
    closure_req_id: text(r.id).slice(0, 11),
    company_code: text(r.companyCode || company).slice(0, 4),
    sr_no: text(sr).slice(0, 8),
    sanction_no: text(r.sanctionNo).slice(0, 13),
    business_partner: text(r.partner).slice(0, 10),
    customer_id: text(r.portalId).slice(0, 10),
    note: text(r.note).slice(0, 200),
    // T049 keeps Customer Central's words: REQUESTED / DECLINED / RETURNED (it creates the rows, and reads them back).
    status: text(r.status).toUpperCase().slice(0, 10),
    requested_at: iso(r.requestedAt),
    declined_by_user: text(r.declinedBy).slice(0, 100),
    declined_at: iso(r.declinedAt),
    remarks: text(r.remarks).slice(0, 500),
  };
}

/* T049's status, in any case, as LAS's word ("REQUESTED" -> "Requested"); an unknown word is kept as it is. */
const statusWord = (v) => {
  const s = text(v);
  return s ? s[0].toUpperCase() + s.slice(1).toLowerCase() : s;
};

/* A T049 row → the request the controllers take. The history is rebuilt from the columns. */
export function requestOf(row) {
  const note = text(row.note);
  const requestedAt = text(row.requested_at);
  const status = statusWord(row.status);
  const declined = status === "Declined";
  const r = {
    id: text(row.closure_req_id),
    proposalId: `${text(row.company_code)}/${text(row.sr_no)}`,
    companyCode: text(row.company_code),
    sanctionNo: text(row.sanction_no),
    partner: text(row.business_partner),
    portalId: text(row.customer_id),
    note,
    status,
    requestedAt,
    history: [{ at: requestedAt, by: "customer portal", role: "customer", action: "Requested by customer", ...(note && { note }) }],
  };
  if (declined) {
    r.declinedBy = text(row.declined_by_user);
    r.declinedAt = text(row.declined_at);
    r.remarks = text(row.remarks);
    r.history.push({ at: r.declinedAt, by: r.declinedBy, action: "Declined", note: r.remarks });
  }
  return r;
}

const signature = (r) => JSON.stringify(headOf(r));

/* { requests } newest first, each remembered as read so that a save writes only what changed. */
export async function readClosureRequestsFromSap(service, deps = {}) {
  const all = deps.readAll || readAll;
  const rows = await all(service, REQUEST_SET, "", "loan closure requests");
  const requests = rows.map(requestOf).sort((a, b) => text(b.requestedAt).localeCompare(text(a.requestedAt)));
  const data = { requests };
  Object.defineProperty(data, SNAP, { value: new Map(requests.map((r) => [r.id, signature(r)])), enumerable: false });
  return data;
}

/* Writes the requests that are new or changed since the read: a new one is created, a changed one updated. */
export async function saveClosureRequestsToSap(service, data, deps = {}) {
  const request = deps.request || sapRequest;
  const seen = data[SNAP] instanceof Map ? data[SNAP] : new Map();
  for (const r of data.requests) {
    if (seen.get(r.id) === signature(r)) continue;
    if (!text(r.id)) throw new DomainError("A loan closure request has no id.", 500);
    const body = headOf(r);
    const held = await request(service, "GET", requestPath(r.id));
    if (held.status === 404) {
      // SAP numbers a closure request itself (early numbering, range ZFS_LAS23, "CL-"): it dumps if the caller supplies the id. So the
      // request is created without one and LAS adopts the number SAP answers with, in place.
      const { closure_req_id, ...createBody } = body;
      const made = await request(service, "POST", REQUEST_SET, "", createBody);
      if (!ok(made)) throw refused(`the loan closure request ${r.id}`, made);
      const assigned = text(made.body?.closure_req_id);
      if (!assigned) throw new DomainError(`SAP created loan closure request ${r.id} but did not answer with its number, so it cannot be kept.`, 502);
      r.id = assigned;
    } else if (ok(held)) {
      const { closure_req_id, ...change } = body;
      const patched = await request(service, "PATCH", requestPath(r.id), "", change, { "If-Match": held.body?.["@odata.etag"] || "*" });
      if (!ok(patched)) throw refused(`the loan closure request ${r.id}`, patched);
    } else throw refused(`the loan closure request ${r.id}`, held);
    seen.set(r.id, signature(r));
  }
  return data;
}

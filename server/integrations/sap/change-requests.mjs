/*
 * The customers' change requests, read from SAP (docs/SAP-CHANGE-REQUEST-QUEUE.md): service ZFS_SD_LASCHGREQ (config "lasChangeReq"),
 * entity LasChangeRequest = view ZFS_I_LASCHGREQ, T044 (the request) left-joined to T045 (one row per changed field). Read only.
 * Properties are the view's aliases: ChangeReqID, CustomerID, BusinessPartner, Kind, Origin, Status, OriginStatus, RequestedBy,
 * RequestedAt, MakerUser, MakerAt, CheckerUser, CheckerAt, AppliedAt, CustomerReason, FieldKey, T009Field, OldValue, NewValue.
 *
 *   listChangeRequestsFromSap(service, queue)   the list the page shows, in the shape the portal's GET /las/change-requests had:
 *                                               { id, customer_id, customer_no, customer_email, requested_at, status, queue,
 *                                                 changed_fields, kind, origin, maker_actor, checker_actor, ... }
 *
 * Queues (SAP-SCHEMA-PLAN 5.4): maker = REQUESTED, checker = FORWARDED, all = every request. Requests of Kind DEMAT and BANK are LAS's
 * own details requests: they have their own list on the same page, so they are left out here. The values of a request are sent in the
 * list only as the names of the changed fields (changed_fields): the old and new values are PII and the dialog reads them on its own.
 */
import { DomainError } from "../../services/index.mjs";
import { readAll } from "./security-class.mjs";

export const CHANGE_REQUEST_SET = "LasChangeRequest";

/* SAP's status (domain ZDO_LAS_CRSTAT) in the words the page's badges already know. */
export const STATUS_WORDS = {
  REQUESTED: "update requested",
  FORWARDED: "sent for approval",
  RETURNED: "returned",
  REJECTED: "rejected",
  APPLIED: "approved",
  CANCELLED: "cancelled",
};
const QUEUE_OF = { REQUESTED: "maker", FORWARDED: "checker" };
const QUEUE_STATUS = { maker: "REQUESTED", checker: "FORWARDED" };
const LAS_OWN_KINDS = ["DEMAT", "BANK"];

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");

export function queryFor(queue) {
  if (!["maker", "checker", "all"].includes(queue)) throw new DomainError("queue must be maker, checker or all.", 400);
  const parts = LAS_OWN_KINDS.map((k) => `Kind ne '${quote(k)}'`);
  if (queue !== "all") parts.unshift(`Status eq '${QUEUE_STATUS[queue]}'`);
  return `$filter=${encodeURIComponent(parts.join(" and "))}`;
}

/* The rows of a request (one per changed field, or one with no FieldKey) → one request. */
export function groupRequests(rows) {
  const byId = new Map();
  for (const r of rows) {
    const id = text(r.ChangeReqID);
    if (!id) continue;
    let q = byId.get(id);
    if (!q) {
      const status = text(r.Status).toUpperCase();
      q = {
        id,
        customer_id: text(r.CustomerID),
        customer_no: text(r.BusinessPartner),
        customer_email: text(r.RequestedBy),
        kind: text(r.Kind),
        origin: text(r.Origin),
        status: STATUS_WORDS[status] || text(r.Status).toLowerCase(),
        queue: QUEUE_OF[status] || "",
        requested_at: text(r.RequestedAt),
        maker_actor: text(r.MakerUser),
        maker_at: text(r.MakerAt),
        checker_actor: text(r.CheckerUser),
        checker_at: text(r.CheckerAt),
        updated_at: text(r.AppliedAt) || text(r.CheckerAt) || text(r.MakerAt) || text(r.RequestedAt),
        rejection_reason: text(r.CustomerReason),
        changed_fields: [],
      };
      byId.set(id, q);
    }
    const field = text(r.FieldKey);
    if (field && !q.changed_fields.includes(field)) q.changed_fields.push(field);
  }
  // The newest first, as every table shows them.
  return [...byId.values()].sort((a, b) => b.requested_at.localeCompare(a.requested_at) || b.id.localeCompare(a.id));
}

export async function listChangeRequestsFromSap(service, queue, deps = {}) {
  const rows = await (deps.readAll || readAll)(service, CHANGE_REQUEST_SET, queryFor(text(queue).toLowerCase()), "customer change requests");
  return groupRequests(rows);
}
/*
 * Customer change requests, read from SAP. The Customer Onboarding portal no longer serves them: its
 * /las API was removed (commit ffa0467), so every call to it answers 404. They live in the SAP service
 * ZFS_SD_LASONB (registry key "lasOnb"): LasChangeRequest (key change_req_id, the header) and
 * LasChangeRequestValue (key change_req_id + field_key, one changed field with its old and new value).
 *
 *   listChangeRequests(queue)   maker = status REQUESTED, checker = FORWARDED, all = every row
 *   getChangeRequest(id)        one request: its changed fields, old and new values, the customer's current values
 *   actOnChangeRequest(id)      refused by name. SAP publishes no action on ZFS_SD_LASONB for forward, approve,
 *                               reject or return (MISSING_ACTIONS), so nothing is written. Never invented here.
 *
 * The screen's shape is kept (PortalChangeRequests.jsx, PortalChangeRequestDialog.jsx). A request's customer is
 * its T009 row (LasWebTP), found by customer_id, which SAP holds as the RequestID (e.g. CR00000086).
 *
 * Read from the live rows (2026-11-30): statuses REQUESTED, FORWARDED (open), APPLIED, REJECTED (closed); kinds
 * PROFILE, CORRECTION, DEMAT; t009_field names are snake_case (state_name, ac_name, year_est, ...).
 * Not confirmed: whether SAP has a Returned status (none seen); a status or field name not in the tables below is
 * shown as SAP sends it. Every request is shown locked: SAP holds no loan-disbursement check here.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { sapService } from "./customer.mjs";
import { getRequest } from "./customer-requests.mjs";

const SET = "LasChangeRequest";
const VALUES = "LasChangeRequestValue";
const str = (v) => String(v ?? "").trim();
const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;

export const QUEUE_STATUS = { maker: "REQUESTED", checker: "FORWARDED" };
const QUEUE_OF = { REQUESTED: "maker", FORWARDED: "checker" };
/* SAP status -> the words the screen's status badges read (PortalChangeRequestDialog.jsx changeStatus). */
const STATUS_TEXT = { REQUESTED: "update requested", FORWARDED: "sent for approval", APPLIED: "approved", REJECTED: "rejected" };
const LOCKED_REASON = "LAS cannot yet check this customer's loan in SAP, so the change cannot be applied from here.";

/* What SAP must publish before LAS can act on a change request. Names are SAP's to choose. */
export const MISSING_ACTIONS = [
  "forward a requested change to the checker (maker)",
  "approve a forwarded change and write its values to the customer's T009 row (checker)",
  "reject a change (maker or checker, with a remark)",
  "return a change to the customer or the maker (with a remark)",
];

/* SAP's field name -> the screen's key (FIELD_LABELS) and the T009 column that holds the customer's current value. */
const FIELD = {
  city: { key: "city", t009: "City" },
  district: { key: "district", t009: "District" },
  postal_code: { key: "postal_code", t009: "PostalCode" },
  state_name: { key: "region", t009: "StateName" },
  branch: { key: "branch_name", t009: "Branch" },
  customer_type: { key: "vendor_type", t009: "CustomerType" },
  ac_name: { key: "account_holder_name", t009: "AcName" },
  bank_name: { key: "bank_name", t009: "BankName" },
  year_est: { key: "year_established", t009: "YearEst" },
  ac_no: { key: "bank_account_no", t009: "AcNo" },
  ifsc: { key: "ifsc_code", t009: "Ifsc" },
  demat_id: { key: "demat_id", t009: "demat_id" },
  dp_id: { key: "dp_id", t009: "dp_id" },
  bo_id: { key: "bo_id", t009: "bo_id" },
  depository: { key: "depository", t009: "depository" },
  vendor_legal_name: { key: "vendor_legal_name", t009: "ClientName" },
  title: { key: "title", t009: "Title" },
  name: { key: "name", t009: "ContactName" },
  email: { key: "email", t009: "Email" },
  contact_no: { key: "contact_no", t009: "MobileNo" },
  street: { key: "street", t009: "ClientAddress" },
  country: { key: "country", t009: "Country" },
  currency: { key: "currency", t009: "Currency" },
  pan: { key: "pan", t009: "Pan" },
  gstin: { key: "gstin", t009: "Gstin" },
  aadhaar_no: { key: "aadhaar_no", t009: "Aadhar" },
  msme_status: { key: "msme_status", t009: "MsmeStatus" },
  udyam_number: { key: "udyam_number", t009: "UdyamRegNo" },
  registration_number: { key: "registration_number", t009: "CompRegno" },
};
const fieldOf = (name) => FIELD[name] || { key: name, t009: null };

const requestId = (value) => {
  const id = str(value);
  if (!/^[A-Za-z0-9-]{1,11}$/.test(id)) throw new DomainError("A change request id is up to 11 letters and digits.", 400);
  return id;
};

async function valuesOf(id) {
  const res = await sapRequest(sapService("lasOnb"), "GET", VALUES, `$filter=${encodeURIComponent(`change_req_id eq ${lit(id)}`)}&$format=json`);
  if (res.status !== 200) throw new DomainError(`SAP did not return the changed fields of request ${id}: ${odataErrorMessage(res.body)}`, 502);
  return (Array.isArray(res.body?.value) ? res.body.value : []).filter((v) => str(v.t009_field));
}

/* The customer's T009 row, by the request's customer_id (SAP's RequestID), or null when SAP has none. */
const customerOf = (customerId) => (str(customerId) ? getRequest(sapService("lasWeb"), str(customerId)) : null);

/* One SAP request and its values, in the shape the screen reads. */
function toScreen(row, values, customer) {
  const changed = values.map((v) => ({ name: str(v.t009_field), ...fieldOf(str(v.t009_field)), old: str(v.old_value), new: str(v.new_value) }));
  const oldValues = {};
  const newValues = {};
  const current = {};
  for (const c of changed) {
    oldValues[c.key] = c.old;
    newValues[c.key] = c.new;
    if (customer && c.t009 && c.t009 in customer) current[c.key] = str(customer[c.t009]);
  }
  return {
    id: str(row.change_req_id),
    status: STATUS_TEXT[row.status] || str(row.status).toLowerCase(),
    queue: QUEUE_OF[row.status] || null,
    kind: str(row.kind),
    customer_name: str(customer?.ClientName),
    customer_email: str(customer?.Email),
    customer_no: str(row.business_partner || customer?.BusinessPartner),
    portal_customer_id: str(row.customer_id),
    changed_fields: changed.map((c) => c.key),
    old_values: oldValues,
    new_values: newValues,
    current_values: current,
    locked: true,
    locked_reason: LOCKED_REASON,
    requested_at: row.requested_at || "",
    updated_at: row.local_last_changed_at || "",
    maker_actor: str(row.maker_user),
    checker_actor: str(row.checker_user),
    rejection_reason: "",
    history: [],
  };
}

/* The queue's change requests as the screen's list: an array. `all` is every row, closed ones too. */
export async function listChangeRequests(queue) {
  const where = QUEUE_STATUS[String(queue || "").toLowerCase()];
  const query = [where && `$filter=${encodeURIComponent(`status eq ${lit(where)}`)}`, "$top=500", "$format=json"].filter(Boolean).join("&");
  const res = await sapRequest(sapService("lasOnb"), "GET", SET, query);
  if (res.status !== 200) throw new DomainError(`SAP did not return the change requests: ${odataErrorMessage(res.body)}`, 502);
  const rows = Array.isArray(res.body?.value) ? res.body.value : [];
  return Promise.all(rows.map(async (row) => toScreen(row, await valuesOf(str(row.change_req_id)), await customerOf(row.customer_id))));
}

/* One change request for the dialog, or a 404 when SAP has no such row. */
export async function getChangeRequest(id) {
  const rid = requestId(id);
  const res = await sapRequest(sapService("lasOnb"), "GET", `${SET}(${lit(rid)})`, "$format=json");
  if (res.status === 404) throw new DomainError(`Change request ${rid} was not found in SAP.`, 404);
  if (res.status !== 200) throw new DomainError(`SAP did not return change request ${rid}: ${odataErrorMessage(res.body)}`, 502);
  return toScreen(res.body, await valuesOf(rid), await customerOf(res.body.customer_id));
}

/* Forward, approve, reject and return have no SAP action yet: refused, nothing is written to SAP. */
export async function actOnChangeRequest(id, { action } = {}) {
  const rid = requestId(id);
  throw new DomainError(
    `LAS cannot ${str(action) || "act on"} change request ${rid} yet: SAP publishes no action for it on ZFS_SD_LASONB. Needed from the SAP team: ${MISSING_ACTIONS.join("; ")}. Nothing was changed in SAP.`,
    501,
  );
}

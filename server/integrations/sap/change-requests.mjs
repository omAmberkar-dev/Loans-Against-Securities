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
 * Queues (SAP-SCHEMA-PLAN 5.4): maker = REQUESTED, checker = FORWARDED, all = every request. Kinds DEMAT and BANK (the portal's
 * details requests, written to SAP now) are listed like the rest; the portal no longer writes them to LAS's local store. The values of a request are sent in the
 * list only as the names of the changed fields (changed_fields): the old and new values are PII and the dialog reads them on its own.
 */
import { DomainError } from "../../services/index.mjs";
import { odataErrorMessage, sapRequest } from "./client.mjs";
import { readAll } from "./security-class.mjs";
import { sapService } from "./customer.mjs";
import { getRequest } from "./customer-requests.mjs";

const lit = (v) => `'${quote(String(v))}'`;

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

const text = (v) => String(v ?? "").trim();
const quote = (v) => String(v ?? "").replace(/'/g, "''");

export function queryFor(queue) {
  if (!["maker", "checker", "all"].includes(queue)) throw new DomainError("queue must be maker, checker or all.", 400);
  // Every kind is listed, Demat and Bank included: the portal writes those requests to SAP now, and they are acted on here.
  const parts = [];
  if (queue !== "all") parts.push(`Status eq '${QUEUE_STATUS[queue]}'`);
  return parts.length ? `$filter=${encodeURIComponent(parts.join(" and "))}` : "";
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

/* What SAP must publish before LAS can act on a change request. The view (ZFS_SD_LASCHGREQ) publishes no action. */
export const MISSING_ACTIONS = [
  "forward a requested change to the checker (maker)",
  "approve a forwarded change and write its values to the customer's T009 row (checker)",
  "reject a change (maker or checker, with a remark)",
  "return a change to the customer or the maker (with a remark)",
];
const LOCK_DISBURSED = "Your details can't be changed after the customer's loan has been disbursed.";
const LOCK_UNKNOWN = "LAS cannot check this customer's loan in SAP right now, so the change cannot be applied. Try again later.";

/* The lock from the customer's drawdowns (customer-journey.mjs customerDisbursed, the journey's own rule). A customer with
   no partner has no loan. A failed read locks: it never unlocks. */
async function lockOf(partner) {
  try {
    const { customerDisbursed } = await import("../../integrations/customer-journey.mjs");
    return (await customerDisbursed(partner)) ? { locked: true, locked_reason: LOCK_DISBURSED } : { locked: false, locked_reason: "" };
  } catch (e) {
    console.error(`CHANGE_REQUEST_LOCK_UNKNOWN partner=${partner}: ${e.message}`);
    return { locked: true, locked_reason: LOCK_UNKNOWN };
  }
}

/* SAP's T009Field name -> the screen's key (PortalChangeRequestDialog.jsx FIELD_LABELS) and the T009 column with the customer's current value. */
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

/* One change request for the dialog: the header, its changed fields with old and new values, and the customer's current values. 404 when SAP has no such request. */
export async function getChangeRequest(id) {
  const rid = text(id);
  if (!/^[A-Za-z0-9-]{1,11}$/.test(rid)) throw new DomainError("A change request id is up to 11 letters and digits.", 400);
  const rows = await readAll(sapService("lasChangeReq"), CHANGE_REQUEST_SET, `$filter=${encodeURIComponent(`ChangeReqID eq '${quote(rid)}'`)}`, "a customer change request");
  const [head] = groupRequests(rows);
  if (!head) throw new DomainError(`Change request ${rid} was not found in SAP.`, 404);
  const customer = head.customer_id ? await getRequest(sapService("lasWeb"), head.customer_id) : null;
  const partner = head.customer_no || text(customer?.BusinessPartner);
  const lock = partner ? await lockOf(partner) : { locked: false, locked_reason: "" };
  const oldValues = {};
  const newValues = {};
  const current = {};
  for (const r of rows.filter((x) => text(x.FieldKey))) {
    // The view fills FieldKey for every changed field (Demat rows leave T9Field blank), so the name is either.
    const f = fieldOf(text(r.T9Field) || text(r.FieldKey));
    oldValues[f.key] = text(r.OldValue);
    newValues[f.key] = text(r.NewValue);
    if (customer && f.t009 && f.t009 in customer) current[f.key] = text(customer[f.t009]);
  }
  return {
    ...head,
    customer_name: text(customer?.ClientName),
    customer_email: text(customer?.Email) || head.customer_email,
    customer_no: partner,
    portal_customer_id: head.customer_id,
    changed_fields: Object.keys(newValues),
    old_values: oldValues,
    new_values: newValues,
    current_values: current,
    locked: lock.locked,
    locked_reason: lock.locked_reason,
    history: [],
  };
}

/*
 * INTERIM PATH. SAP publishes no action for a change request yet (ZFS_SD_LASONB, ZFS_SD_LASCHGREQ and ZFS_SD_LASWEB were
 * checked, 2026-11-30). Until it does, LAS moves the status itself: a PATCH of the T044 header (LasChangeRequest on lasOnb,
 * If-Match its ETag). SAP's own actions replace this whole block; delete it then.
 *   forward  maker:   REQUESTED -> FORWARDED (maker_user, maker_at)
 *   reject   maker:   REQUESTED -> REJECTED, or checker: FORWARDED -> REJECTED (customer_reason = the remark)
 *   return   maker:   REQUESTED -> RETURNED, or checker: FORWARDED -> RETURNED (customer_reason = the remark)
 *   approve  checker: FORWARDED -> APPLIED, DEMAT and BANK only. The customer's values are written first (completeDetails:
 *            fills only the fields the record leaves empty), then the status. A refused status PATCH leaves the values
 *            written and the request Forwarded: approving again does not write them twice.
 * Every other kind (PROFILE, CORRECTION) keeps refusing approve by name: writing those values is SAP's job.
 */
const HEADER = "LasChangeRequest";
const LAS_KIND_OF_FIELD = { ac_name: "account_holder_name", bank_name: "bank_name", branch: "branch_name", ac_no: "bank_account_no", ifsc: "ifsc_code" };
const now = () => new Date().toISOString();
const refuse = (message, status) => new DomainError(message, status);

/* The header and its ETag, read from lasOnb (the writable service). 404 when SAP has no such request. */
async function readHeader(service, rid) {
  const res = await sapRequest(service, "GET", `${HEADER}(${lit(rid)})`, "$format=json");
  if (res.status === 404) throw refuse(`Change request ${rid} was not found in SAP.`, 404);
  if (res.status !== 200) throw refuse(`SAP did not return change request ${rid}: ${odataErrorMessage(res.body)}`, 502);
  return res.body;
}

/* The one status write. SAP's refusal is shown with its own text, and nothing else is written. */
async function patchHeader(service, rid, etag, patch) {
  if (!etag) throw refuse(`SAP did not send the version of change request ${rid}, so it was not changed. Try again.`, 409);
  const res = await sapRequest(service, "PATCH", `${HEADER}(${lit(rid)})`, "", patch, { "if-match": etag });
  if (res.status >= 200 && res.status < 300) return;
  const why = odataErrorMessage(res.body) || `HTTP ${res.status}`;
  throw refuse(`SAP refused to set ${patch.status} on change request ${rid}: ${why}. Nothing else was changed.`, res.status >= 400 && res.status < 500 ? res.status : 502);
}

/* The approved values of a request, in completeDetails' keys, from its changed fields on the read view. */
async function valuesOfRequest(rid, kind) {
  const rows = await readAll(sapService("lasChangeReq"), CHANGE_REQUEST_SET, `$filter=${encodeURIComponent(`ChangeReqID eq '${quote(rid)}'`)}`, "the change's values");
  const values = {};
  for (const r of rows.filter((x) => text(x.FieldKey))) {
    const name = text(r.FieldKey);
    values[kind === "BANK" ? LAS_KIND_OF_FIELD[name] || name : name] = text(r.NewValue);
  }
  return values;
}

export async function actOnChangeRequest(id, { action, role, by, remark } = {}) {
  const rid = text(id);
  if (!/^[A-Za-z0-9-]{1,11}$/.test(rid)) throw refuse("A change request id is up to 11 letters and digits.", 400);
  const act = text(action).toLowerCase();
  const as = text(role).toLowerCase();
  const who = text(by);
  if (!["forward", "approve", "reject", "return"].includes(act)) throw refuse(`Unknown action "${act}".`, 400);
  const service = sapService("lasOnb");
  const head = await readHeader(service, rid);
  const etag = head["@odata.etag"] || "";
  const status = text(head.status).toUpperCase();
  const note = text(remark);
  const waiting = (from) => refuse(`This change is ${STATUS_WORDS[status] || status || "not in a state to do that"}; ${act} needs it ${STATUS_WORDS[from] || from.toLowerCase()}.`, 409);
  const byWho = (patch) => (as === "checker" ? { ...patch, checker_user: who, checker_at: now() } : { ...patch, maker_user: who, maker_at: now() });

  if (act === "forward") {
    if (as !== "maker") throw refuse("Only a maker forwards a change to the checker.", 403);
    if (status !== "REQUESTED") throw waiting("REQUESTED");
    await patchHeader(service, rid, etag, { status: "FORWARDED", maker_user: who, maker_at: now() });
    return { ok: true, id: rid, status: STATUS_WORDS.FORWARDED };
  }

  if (act === "reject" || act === "return") {
    if (!note) throw refuse(`Enter the ${act === "reject" ? "rejection reason" : "remark"} for the customer or maker.`, 400);
    const from = as === "checker" ? "FORWARDED" : "REQUESTED";
    if (!["maker", "checker"].includes(as)) throw refuse("Only a maker or a checker can do this.", 403);
    if (status !== from) throw waiting(from);
    const to = act === "reject" ? "REJECTED" : "RETURNED";
    await patchHeader(service, rid, etag, byWho({ status: to, customer_reason: note }));
    return { ok: true, id: rid, status: STATUS_WORDS[to] };
  }

  // approve
  if (as !== "checker") throw refuse("Only a checker approves a change.", 403);
  if (!["DEMAT", "BANK"].includes(text(head.kind).toUpperCase()))
    throw refuse(`Approve is not available yet for a ${text(head.kind) || "this"} change: writing those values to the customer record needs an action SAP has not published (${MISSING_ACTIONS[1]}).`, 501);
  if (status !== "FORWARDED") throw waiting("FORWARDED");
  if (text(head.maker_user).toLowerCase() === who.toLowerCase()) throw refuse("Maker and checker must be different users: you forwarded this change.", 403);
  const partner = text(head.business_partner) || text((await getRequest(sapService("lasWeb"), text(head.customer_id)))?.BusinessPartner);
  if (!partner) throw refuse("This change has no customer record in SAP, so it cannot be approved.", 409);
  const lock = await lockOf(partner);
  if (lock.locked) throw refuse(lock.locked_reason, 409);
  const { completeDetails } = await import("../../integrations/customer-readiness.mjs");
  const kind = text(head.kind).toLowerCase();
  // SAP's values first, under the checker's session. A failure stops here: the status is not written.
  await completeDetails(partner, kind, await valuesOfRequest(rid, text(head.kind).toUpperCase()), who);
  await patchHeader(service, rid, etag, { status: "APPLIED", checker_user: who, checker_at: now(), applied_at: now() });
  return { ok: true, id: rid, status: STATUS_WORDS.APPLIED };
}

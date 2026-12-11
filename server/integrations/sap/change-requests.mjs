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
import { getRequest, overwriteColumns } from "./customer-requests.mjs";
import { BP_FIELDS, updateBusinessPartner } from "./bp-update.mjs";
import { READINESS } from "../../services/customer-readiness-rules.mjs";
import { lockedIn } from "../../services/change-request-rules.mjs";
import { createReturn, openRound, resubmitReturn } from "./returns.mjs";
import { assertNoOverlap, overlapMap } from "./change-request-overlap.mjs";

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
  const read = deps.readAll || readAll;
  const list = groupRequests(await read(service, CHANGE_REQUEST_SET, queryFor(text(queue).toLowerCase()), "customer change requests"));
  // A request sharing a detail with another open one of the customer carries duplicate_of (an optional field), on both rows. Best effort.
  const twins = await (async () => overlapMap(deps.onbService || sapService("lasOnb"), { readAll: read }))().catch(() => ({}));
  const flagged = list.map((c) => (twins[c.id] ? { ...c, duplicate_of: twins[c.id].map(({ id, kind, label }) => ({ id, kind, label })) } : c));
  return withNames(flagged, read);
}

/* The customer's business partner, by Customer Central's rule (sap_customers.partner_by_email): the T009 row's own
   BusinessPartner, else the one partner named by the other T009 rows with the same e-mail. A migrated customer's row often
   has none: its partner sits on a second row LAS's maker made. Several different partners, or none, give "" (refused). */
export async function partnerOfCustomer(customerId, deps = {}) {
  const service = sapService("lasWeb");
  const row = await (deps.getRequest || getRequest)(service, customerId);
  const own = text(row?.BusinessPartner);
  if (own) return own;
  const email = text(row?.Email).toLowerCase();
  if (!email) return "";
  const rows = await (deps.readAll || readAll)(
    service,
    "LasWebTP",
    `$select=RequestID,BusinessPartner&$filter=${encodeURIComponent(`Email eq '${quote(email)}' and BusinessPartner ne ''`)}`,
    "the customer's partner by e-mail",
  );
  const partners = [...new Set(rows.map((r) => text(r.BusinessPartner)).filter(Boolean))];
  return partners.length === 1 ? partners[0] : "";
}

/* The view carries no customer name (nor, mostly, the partner), so the names come from T009 by request ID, in one read.
   A failed read leaves the names out: the list still shows. */
async function withNames(list, read) {
  const ids = [...new Set(list.map((c) => c.customer_id).filter((id) => /^[A-Za-z0-9-]{1,20}$/.test(id)))];
  if (!ids.length) return list;
  try {
    const filter = ids.map((id) => `RequestID eq '${id}'`).join(" or ");
    const rows = await read(sapService("lasWeb"), "LasWebTP", `$select=RequestID,ClientName&$filter=${encodeURIComponent(filter)}`, "customer names");
    const names = new Map(rows.map((r) => [text(r.RequestID), text(r.ClientName)]));
    return list.map((c) => ({ ...c, customer_name: c.customer_name || names.get(c.customer_id) || "" }));
  } catch (e) {
    console.error(`CHANGE_REQUEST_NAMES_UNREAD: ${e.message}`);
    return list;
  }
}

/* What SAP must publish before LAS can act on a change request. The view (ZFS_SD_LASCHGREQ) publishes no action. */
export const MISSING_ACTIONS = [
  "forward a requested change to the checker (maker)",
  "approve a forwarded change and write its values to the customer's T009 row (checker)",
  "reject a change (maker or checker, with a remark)",
  "return a change to the customer or the maker (with a remark)",
];
/* Change requests are allowed after a loan is disbursed (decided 2026-12-07): no loan lock. What a change may touch is
   limited by CHANGE_REQUEST_LOCKED_FIELDS (change-request-rules.mjs) alone. `locked` stays in the reply, always false, so
   the dialog's shape does not change. */
async function lockOf() {
  return { locked: false, locked_reason: "" };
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
/* The same entries by the screen's key too: the portal stores a bank change as account_holder_name, bank_account_no, branch_name and
   ifsc_code, which FIELD (keyed by SAP's T9 names) does not list. Without this, approval refused those fields as "unknown". */
const FIELD_BY_KEY = Object.fromEntries(Object.values(FIELD).map((f) => [f.key, f]));
const fieldOf = (name) => FIELD[name] || FIELD_BY_KEY[name] || { key: name, t009: null };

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
    // Fields a change request may not change (change-request-rules.mjs); approving refuses while any is listed.
    locked_fields: lockedIn(Object.keys(newValues)),
    // Fields whose current value is neither what the request saw nor what it asks (the dialog warns; approving refuses): optional.
    changed_since_requested: Object.keys(newValues).filter(
      (k) => k in current && !same(current[k], newValues[k]) && !same(current[k], oldValues[k]),
    ),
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
 *   approve  checker: FORWARDED -> APPLIED, DEMAT and BANK only. The customer's values are written first (applyDetailsChange:
 *            each field filled or overwritten), then the status. A refused status PATCH leaves the values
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

/*
 * A Demat or Bank change on approval (human, 2026-12-11): each requested value is validated with the readiness rules, then written
 * over the customer's T009 row, filling an empty field and overwriting one that holds another value (overwriteColumns). A field
 * changed since it was requested stops the approval, as a change of details does (staleAndPending). Both writes are idempotent:
 * a failure leaves the request Forwarded, and approving again finishes it.
 */
export async function applyDetailsChange(rid, customerId, kindCode, who, deps = {}) {
  const fields = READINESS[kindCode.toLowerCase()].fields;
  const rows = await (deps.readAll || readAll)(sapService("lasChangeReq"), CHANGE_REQUEST_SET, `$filter=${encodeURIComponent(`ChangeReqID eq '${quote(rid)}'`)}`, "the change's values");
  const changes = [];
  for (const r of rows.filter((x) => text(x.FieldKey))) {
    const name = text(r.FieldKey);
    const key = kindCode === "BANK" ? LAS_KIND_OF_FIELD[name] || name : name;
    const field = fields.find((f) => f.key === key);
    if (!field) throw refuse(`LAS does not know where to write ${key} on the customer record, so the change was not applied.`, 501);
    const value = field.clean(text(r.NewValue));
    const problem = field.check(value);
    if (problem) throw refuse(`${field.label}: ${problem}`, 400);
    changes.push({ key, t009: field.column, value, old: text(r.OldValue) });
  }
  if (!changes.length) throw refuse(`Change request ${rid} lists no changed field, so there is nothing to apply.`, 409);
  const web = sapService("lasWeb");
  const row = await (deps.getRequest || getRequest)(web, customerId);
  if (!row) throw refuse(`The customer record ${customerId} was not found in SAP.`, 404);
  const { stale, pending } = staleAndPending(changes, row);
  if (stale.length) {
    throw refuse(
      `The record changed since this was requested: ${stale.map((s) => `${s.key} was "${s.old}" when requested, now "${s.current}"`).join("; ")}. Reject or return the request instead of overwriting it.`,
      409,
    );
  }
  if (pending.length) await (deps.overwriteColumns || overwriteColumns)(web, row, Object.fromEntries(pending.map((c) => [c.t009, c.value])), who);
  console.log(`CHANGE_REQUEST_APPLIED ${rid} customer=${customerId} kind=${kindCode} fields=${pending.map((c) => c.key).join(",") || "none"} by=${who}`);
  return { fields: pending.map((c) => c.key) };
}

/*
 * A change of details (PROFILE) on approval (human, 2026-12-07): its new values over the customer's T009 row, then the same
 * values on the SAP business partner (bp-update.mjs), then the caller sets APPLIED. A locked field
 * (change-request-rules.mjs) refuses the whole change before anything is written. Both writes are idempotent: a failure
 * leaves the request Forwarded, and approving again finishes it.
 */
export async function applyProfileChange(rid, customerId, partner, who, deps = {}) {
  const rows = await (deps.readAll || readAll)(sapService("lasChangeReq"), CHANGE_REQUEST_SET, `$filter=${encodeURIComponent(`ChangeReqID eq '${quote(rid)}'`)}`, "the change's values");
  const changes = rows.filter((x) => text(x.FieldKey)).map((r) => ({ ...fieldOf(text(r.T9Field) || text(r.FieldKey)), value: text(r.NewValue), old: text(r.OldValue) }));
  if (!changes.length) throw refuse(`Change request ${rid} lists no changed field, so there is nothing to apply.`, 409);
  const locked = lockedIn(changes.map((c) => c.key));
  if (locked.length) throw refuse(`This change asks to change ${locked.join(", ")}, which cannot be changed by a change request. Reject it instead.`, 409);
  const unknown = changes.filter((c) => !c.t009).map((c) => c.key);
  if (unknown.length) throw refuse(`LAS does not know where to write ${unknown.join(", ")} on the customer record, so the change was not applied.`, 501);
  const web = sapService("lasWeb");
  const row = await (deps.getRequest || getRequest)(web, customerId);
  if (!row) throw refuse(`The customer record ${customerId} was not found in SAP.`, 404);
  // A field that already holds the requested value is applied: not written again. One that no longer holds what the request saw
  // (its old value) was changed meanwhile: the approval stops with a warning, never overwriting it without notice.
  const { stale, pending } = staleAndPending(changes, row);
  if (stale.length) {
    throw refuse(
      `The record changed since this was requested: ${stale.map((s) => `${s.key} was "${s.old}" when requested, now "${s.current}"`).join("; ")}. Reject or return the request instead of overwriting it.`,
      409,
    );
  }
  const { row: saved } = pending.length
    ? await (deps.overwriteColumns || overwriteColumns)(web, row, Object.fromEntries(pending.map((c) => [c.t009, c.value])), who)
    : { row };
  const values = Object.fromEntries(changes.map((c) => [c.key, c.value]));
  const toBp = Object.fromEntries(Object.entries(values).filter(([k]) => BP_FIELDS.includes(k)));
  const bp = Object.keys(toBp).length ? await (deps.updateBusinessPartner || updateBusinessPartner)(partner, { ...toBp, bank_name: values.bank_name, branch_name: values.branch_name }, saved) : [];
  console.log(`CHANGE_REQUEST_APPLIED ${rid} customer=${customerId} bp=${partner} t009=${pending.map((c) => c.key).join(",") || "none"} already_applied=${changes.filter((c) => !pending.includes(c)).map((c) => c.key).join(",") || "none"} bp_fields=${bp.join(",") || "none"} by=${who}`);
  return { t009: pending.map((c) => c.key), bp };
}

/* Compared as the screens show them: trimmed, case and inner spacing ignored. */
const same = (a, b) => text(a).replace(/\s+/g, " ").toLowerCase() === text(b).replace(/\s+/g, " ").toLowerCase();

/* The changes of a request against the customer's row: `pending` still to write, `stale` the fields whose current value is neither the
   one the request saw (old) nor the requested one. Fields the row does not carry are never stale. */
export function staleAndPending(changes, row) {
  const pending = [];
  const stale = [];
  for (const c of changes) {
    if (!c.t009 || !(c.t009 in row)) {
      pending.push(c);
      continue;
    }
    const current = text(row[c.t009]);
    if (same(current, c.value)) continue; // already applied
    if (!same(current, c.old)) stale.push({ key: c.key, old: c.old, current });
    pending.push(c);
  }
  return { pending, stale };
}

/* A change request's pushbacks in SAP's return tables (LasReturnEntity CHANGE_REQ: the maker's go to the customer, the checker's to the maker). */
export const CR_RETURN_TYPE = "CHANGE_REQ";

export async function actOnChangeRequest(id, { action, role, by, remark } = {}, deps = {}) {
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
    // Never two open requests for one detail of a customer (change-request-overlap.mjs).
    await (deps.assertNoOverlap || assertNoOverlap)(service, rid, deps.overlap);
    // A checker's pushback still open is answered by this forward (its round closes: resubmitted).
    const open = await (deps.openRound || openRound)(sapService("lasReturn"), CR_RETURN_TYPE, rid);
    if (open) await (deps.resubmitReturn || resubmitReturn)(sapService("lasReturn"), CR_RETURN_TYPE, rid, open.round_no);
    await patchHeader(service, rid, etag, { status: "FORWARDED", maker_user: who, maker_at: now() });
    return { ok: true, id: rid, status: STATUS_WORDS.FORWARDED };
  }

  if (act === "reject" || act === "return") {
    if (!note) throw refuse(`Enter the ${act === "reject" ? "rejection reason" : "remark"} for the customer or maker.`, 400);
    const from = as === "checker" ? "FORWARDED" : "REQUESTED";
    if (!["maker", "checker"].includes(as)) throw refuse("Only a maker or a checker can do this.", 403);
    if (status !== from) throw waiting(from);
    if (act === "return") {
      // A pushback goes back one step (human, 2026-12-07): the checker's to the maker (REQUESTED again), the maker's to the
      // customer (RETURNED, the remark in customer_reason). Every pushback is logged as a return round (CHANGE_REQ).
      const toMaker = as === "checker";
      const open = await (deps.openRound || openRound)(sapService("lasReturn"), CR_RETURN_TYPE, rid);
      if (open) await (deps.resubmitReturn || resubmitReturn)(sapService("lasReturn"), CR_RETURN_TYPE, rid, open.round_no);
      await (deps.createReturn || createReturn)(sapService("lasReturn"), {
        entityType: CR_RETURN_TYPE,
        entityKey: rid,
        fromRole: toMaker ? "CHECKER" : "MAKER",
        toRole: toMaker ? "MAKER" : "CUSTOMER",
        byUser: who,
        overallRemark: note,
        items: [],
      });
      const to = toMaker ? "REQUESTED" : "RETURNED";
      await patchHeader(service, rid, etag, toMaker ? { status: to, checker_user: who, checker_at: now() } : byWho({ status: to, customer_reason: note }));
      return { ok: true, id: rid, status: STATUS_WORDS[to] };
    }
    await patchHeader(service, rid, etag, byWho({ status: "REJECTED", customer_reason: note }));
    return { ok: true, id: rid, status: STATUS_WORDS.REJECTED };
  }

  // approve
  if (as !== "checker") throw refuse("Only a checker approves a change.", 403);
  const kindCode = text(head.kind).toUpperCase();
  if (!["DEMAT", "BANK", "PROFILE"].includes(kindCode))
    throw refuse(`Approve is not available for a ${text(head.kind) || "this"} change: only a change of details (PROFILE), Demat or Bank is applied here.`, 501);
  if (status !== "FORWARDED") throw waiting("FORWARDED");
  if (text(head.maker_user).toLowerCase() === who.toLowerCase()) throw refuse("Maker and checker must be different users: you forwarded this change.", 403);
  await (deps.assertNoOverlap || assertNoOverlap)(service, rid, deps.overlap);
  const partner = text(head.business_partner) || (await partnerOfCustomer(text(head.customer_id), deps));
  if (!partner) throw refuse("This change has no customer record in SAP, so it cannot be approved.", 409);
  const lock = await lockOf(partner);
  if (lock.locked) throw refuse(lock.locked_reason, 409);
  if (kindCode === "PROFILE") {
    await applyProfileChange(rid, text(head.customer_id), partner, who);
    await patchHeader(service, rid, etag, { status: "APPLIED", checker_user: who, checker_at: now(), applied_at: now() });
    return { ok: true, id: rid, status: STATUS_WORDS.APPLIED };
  }
  // The requested values over the customer's row first. A failure stops here: the status is not written.
  await applyDetailsChange(rid, text(head.customer_id), kindCode, who, deps.details);
  await patchHeader(service, rid, etag, { status: "APPLIED", checker_user: who, checker_at: now(), applied_at: now() });
  return { ok: true, id: rid, status: STATUS_WORDS.APPLIED };
}

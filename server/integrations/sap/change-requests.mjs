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

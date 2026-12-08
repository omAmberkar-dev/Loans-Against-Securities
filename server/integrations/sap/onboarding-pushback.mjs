/*
 * Pushback on a customer's onboarding (Stage 1, human 2026-12-07): the whole application goes back one step, always with a
 * remark, and every pushback is a round in SAP's return tables (T024/T025, returns.mjs), which is the log.
 *
 *   LAS checker  -> LAS maker        round CHECKER -> MAKER (status 05); SAP moves PortalStatus 05 -> 01
 *   LAS maker    -> Customer Central round MAKER -> CUSTOMER (status 02), no items = the whole application; SAP sets 04
 *   customer     -> LAS maker        Customer Central calls LasWebTP's resubmit; SAP closes the round (03) and sets 01
 *   LAS maker    -> LAS checker      Forward: an open internal round is resubmitted (03), PortalStatus 05
 *
 * The record is the customer's T009 row (entity_type CUSTOMER, entity_key its RequestID, as Customer Central reads it). Which
 * PortalStatus each step gives is SAP's configuration (LasReturnEntity CUSTOMER: return to customer 04, internal 01, resubmit
 * after a maker's return 01, after a checker's 05). Each step reads the row back and PATCHes PortalStatus only when SAP has
 * not already moved it, so the result is the same whichever side moves it.
 *
 * Stage 2 (only the flagged fields go back) adds items to the customer round; nothing else here changes.
 */
import { DomainError } from "../../services/index.mjs";
import { sapRequest, odataErrorMessage } from "./client.mjs";
import { sapService } from "./customer.mjs";
import { getRequest, stageOf } from "./customer-requests.mjs";
import { createReturn, openRound, readItems, readRounds, resubmitReturn, RETURN_STATUS } from "./returns.mjs";

export const ENTITY_TYPE = "CUSTOMER";
/* T009 PortalStatus, as Customer Central reads it (its core/auth.py). */
export const PORTAL = { draft: "00", maker: "01", approved: "02", rejected: "03", withCustomer: "04", checker: "05", resubmitted: "06" };
export { stageOf };

const text = (v) => String(v ?? "").trim();
const lasWeb = () => sapService("lasWeb");
const lasReturn = () => sapService("lasReturn");
const path = (id) => `LasWebTP('${String(id).replace(/'/g, "''")}')`;

/* Sets the row's PortalStatus unless it already has it (SAP's own action may have set it). Read back to confirm. */
async function ensurePortalStatus(id, wanted, deps = {}) {
  const read = deps.getRequest || ((i) => getRequest(lasWeb(), i));
  const request = deps.request || sapRequest;
  const row = await read(id);
  if (!row) throw new DomainError(`Customer request ${id} was not found in SAP.`, 404);
  if (text(row.PortalStatus) === wanted) return row;
  const res = await request(lasWeb(), "PATCH", path(id), "", { PortalStatus: wanted }, { "if-match": row["@odata.etag"] || "*" });
  if (res.status < 200 || res.status >= 300) throw new DomainError(`SAP refused to move request ${id} to portal status ${wanted}: ${odataErrorMessage(res.body, `HTTP ${res.status}.`)}`, res.status === 412 ? 409 : 502);
  const after = await read(id);
  if (text(after?.PortalStatus) !== wanted) throw new DomainError(`SAP accepted the move of request ${id} to portal status ${wanted}, but the row reads ${text(after?.PortalStatus) || "blank"}.`, 502);
  return after;
}

/* The request's T009 row, checked to be at `stage`. */
async function rowAt(id, stage, deps = {}) {
  const row = await (deps.getRequest || ((i) => getRequest(lasWeb(), i)))(id);
  if (!row) throw new DomainError(`Customer request ${id} was not found in SAP.`, 404);
  if (text(row.BusinessPartner)) throw new DomainError(`Customer request ${id} is already approved (customer ${text(row.BusinessPartner)}).`, 409);
  const at = stageOf(row.PortalStatus);
  if (at !== stage) {
    const where = { draft: "not submitted by the customer yet", maker: "with the maker", checker: "with the checker", customer: "with the customer for correction" }[at] || `at portal status ${text(row.PortalStatus) || "blank"}`;
    throw new DomainError(`Customer request ${id} is ${where}, so this cannot be done now.`, 409);
  }
  return row;
}

/* An open round the checker sent to the maker is closed before the maker moves the request on (resubmit: status 03). */
async function closeInternalRound(id, deps = {}) {
  const open = await openRound(lasReturn(), ENTITY_TYPE, id, deps);
  if (!open) return null;
  if (text(open.status) === RETURN_STATUS.withCustomer) throw new DomainError(`Customer request ${id} is with the customer for correction (round ${Number(open.round_no)}).`, 409);
  await (deps.resubmitReturn || resubmitReturn)(lasReturn(), ENTITY_TYPE, id, open.round_no, deps);
  return Number(open.round_no);
}

const remarkOf = (remark, min) => {
  const r = text(remark);
  if (r.length < min) throw new DomainError(r ? `Enter remarks of at least ${min} characters.` : "Remarks are required for a pushback.", 400);
  if (r.length > 1000) throw new DomainError(`The remarks are ${r.length} characters; SAP keeps 1000.`, 400);
  return r;
};

/* The checker's pushback to the maker. */
export async function returnToMaker(id, { by, remark, min = 1 }, deps = {}) {
  const overall = remarkOf(remark, min);
  await rowAt(id, "checker", deps);
  const round = await (deps.createReturn || createReturn)(lasReturn(), { entityType: ENTITY_TYPE, entityKey: id, fromRole: "CHECKER", toRole: "MAKER", byUser: by, overallRemark: overall, items: [] }, deps);
  await ensurePortalStatus(id, PORTAL.maker, deps);
  return round;
}

/* The maker's pushback to the customer: the whole application (no items). */
export async function returnToCustomer(id, { by, remark, min = 1 }, deps = {}) {
  const overall = remarkOf(remark, min);
  await rowAt(id, "maker", deps);
  const closed = await closeInternalRound(id, deps);
  const round = await (deps.createReturn || createReturn)(lasReturn(), { entityType: ENTITY_TYPE, entityKey: id, fromRole: "MAKER", toRole: "CUSTOMER", byUser: by, overallRemark: overall, items: [] }, deps);
  await ensurePortalStatus(id, PORTAL.withCustomer, deps);
  return { ...round, closedRound: closed };
}

/* The maker's forward to the checker (after a review, a correction or the checker's own pushback). */
export async function forwardToChecker(id, { by }, deps = {}) {
  await rowAt(id, "maker", deps);
  const closed = await closeInternalRound(id, deps);
  await ensurePortalStatus(id, PORTAL.checker, deps);
  return { id, closedRound: closed, by };
}

/* Every pushback of a request, oldest first, as the dialog's log shows it. */
export async function pushbackHistory(id, deps = {}) {
  const rounds = await readRounds(lasReturn(), ENTITY_TYPE, id, deps);
  const out = [];
  for (const r of rounds) {
    const items = deps.withItems === false ? [] : await readItems(lasReturn(), ENTITY_TYPE, id, r.round_no, deps).catch(() => []);
    out.push({
      round: Number(r.round_no),
      from: text(r.returned_from_role).toLowerCase(),
      to: text(r.returned_to_role).toLowerCase(),
      by: text(r.returned_by_user),
      at: text(r.returned_at),
      remark: text(r.overall_remark),
      status: { "01": "open", "02": "with customer", "05": "with maker", "03": "resubmitted", "06": "withdrawn" }[text(r.status)] || text(r.status),
      open: ["01", "02", "05"].includes(text(r.status)),
      items: items.map((i) => ({ field: text(i.field_key), label: text(i.field_label), remark: text(i.remark), fixed: !!i.fixed })),
    });
  }
  return out;
}

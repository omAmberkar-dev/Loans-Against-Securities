/*
 * The pushback log every review type shares (Stage 1, human 2026-12-07): each pushback is one round in SAP's return tables
 * (T024/T025, returns.mjs), keyed by entity_type + entity_key. Customer onboarding (onboarding-pushback.mjs) was first; the
 * others call these three:
 *
 *   logPushback(type, key, { from, to, by, remark })   a new round (the whole record: no items). An open internal round, the
 *                                                       checker's pushback the maker is answering, is closed first: SAP keeps
 *                                                       one open round per record.
 *   closeOpenRound(type, key)                          the maker moves the record on (forward, resubmit): the open internal
 *                                                       round is closed (03). A round with the customer is not closed here:
 *                                                       the customer's resubmit closes it.
 *   pushbackHistory(type, key)                         every round, oldest first, for the dialog's log.
 *
 * Rules (the same for every type): pushback goes one step back (checker -> maker; maker -> customer when the record came from
 * Customer Central), always carries a remark, always is logged. Moving the record's own status is the caller's: SAP's
 * LasReturnEntity sets it only for CUSTOMER.
 */
import { DomainError } from "../../services/index.mjs";
import { sapService } from "./customer.mjs";
import { createReturn, openRound, readItems, readRounds, resubmitReturn, RETURN_STATUS, withdrawReturn } from "./returns.mjs";

/* SAP's entity types (LasReturnEntity). RECEIPT, PREPAYMENT, SALE and CLOSURE (LAS's own closure row, LasClosure) are
   LAS-internal (checker -> maker only); CLOSURE_REQ and REFUND_REQ are the customer's requests on the portal. */
export const PUSHBACK_TYPES = {
  customer: "CUSTOMER",
  changeRequest: "CHANGE_REQ",
  loanApplication: "LOAN_APP",
  drawdown: "DRAWDOWN",
  closure: "CLOSURE_REQ",
  loanClosure: "CLOSURE",
  refund: "REFUND_REQ",
  receipt: "RECEIPT",
  prepayment: "PREPAYMENT",
  sale: "SALE",
};

/* The one step back each role may push to. */
export const NEXT_BACK = { CHECKER: "MAKER", MAKER: "CUSTOMER" };

const text = (v) => String(v ?? "").trim();
const lasReturn = () => sapService("lasReturn");

/* One key form in LasReturn.entity_key, whatever form the caller holds: "<CompanyCode>-<SrNo>" (a hyphen), as Customer
   Central reads it. Ids without a slash (closure and refund request ids, customer ids) pass through unchanged. */
export const entityKey = (key) => text(key).replace("/", "-");

export const MIN_REMARK = 10;

export function remarkOf(remark, min = MIN_REMARK) {
  const r = text(remark);
  if (r.length < min) throw new DomainError(r ? `Enter remarks of at least ${min} characters.` : "Remarks are required for a pushback.", 400);
  if (r.length > 1000) throw new DomainError(`The remarks are ${r.length} characters; SAP keeps 1000.`, 400);
  return r;
}

/* Closes the open internal round, if any. A round with the customer refuses: the record is not the maker's to move. */
export async function closeOpenRound(type, key, deps = {}) {
  key = entityKey(key);
  const open = await openRound(lasReturn(), type, key, deps);
  if (!open) return null;
  if (text(open.status) === RETURN_STATUS.withCustomer)
    throw new DomainError(`This record is with the customer for correction (pushback ${Number(open.round_no)}), so it cannot be moved now.`, 409);
  await (deps.resubmitReturn || resubmitReturn)(lasReturn(), type, key, open.round_no, deps);
  return Number(open.round_no);
}

/* The customer's resubmission closes the round that was with them (02 -> 03). Nothing open, or an internal round, is left
   as it is: only the customer's own round is theirs to answer. Returns the round closed, or null. */
export async function closeCustomerRound(type, key, deps = {}) {
  key = entityKey(key);
  const open = await openRound(lasReturn(), type, key, deps);
  if (!open || text(open.status) !== RETURN_STATUS.withCustomer) return null;
  await (deps.resubmitReturn || resubmitReturn)(lasReturn(), type, key, open.round_no, deps);
  return Number(open.round_no);
}

/* Takes back a round just logged (06 withdrawn) when the record's status write that should follow it failed. Never throws:
   a round left open shows in the log, and the failure is logged. */
export async function withdrawOpenRound(type, key, deps = {}) {
  key = entityKey(key);
  try {
    const open = await openRound(lasReturn(), type, key, deps);
    if (open) await (deps.withdrawReturn || withdrawReturn)(lasReturn(), type, key, open.round_no, deps);
    return open ? Number(open.round_no) : null;
  } catch (e) {
    console.error(`PUSHBACK_UNDO_FAILED ${type} ${key}: ${e.message}`);
    return null;
  }
}

/* Logs one pushback. `from`/`to`: CHECKER/MAKER/CUSTOMER; only one step back is allowed. */
export async function logPushback(type, key, { from, to, by, remark, min = MIN_REMARK }, deps = {}) {
  key = entityKey(key);
  const fromRole = text(from).toUpperCase();
  const toRole = text(to).toUpperCase();
  if (NEXT_BACK[fromRole] !== toRole) throw new DomainError(`A pushback goes one step back: the ${fromRole.toLowerCase() || "?"} cannot send it to the ${toRole.toLowerCase() || "?"}.`, 400);
  const overall = remarkOf(remark, min);
  const closedRound = await closeOpenRound(type, key, deps);
  const round = await (deps.createReturn || createReturn)(lasReturn(), { entityType: type, entityKey: key, fromRole, toRole, byUser: text(by), overallRemark: overall, items: [] }, deps);
  return { ...round, closedRound };
}

const STATUS_WORD = { "01": "open", "02": "with customer", "05": "with maker", "03": "resubmitted", "06": "withdrawn" };

/* Every pushback of a record, oldest first. */
export async function pushbackHistory(type, key, deps = {}) {
  key = entityKey(key);
  const rounds = await readRounds(lasReturn(), type, key, deps);
  const out = [];
  for (const r of rounds) {
    const items = deps.withItems === false ? [] : await readItems(lasReturn(), type, key, r.round_no, deps).catch(() => []);
    out.push({
      round: Number(r.round_no),
      from: text(r.returned_from_role).toLowerCase(),
      to: text(r.returned_to_role).toLowerCase(),
      by: text(r.returned_by_user),
      at: text(r.returned_at),
      remark: text(r.overall_remark),
      status: STATUS_WORD[text(r.status)] || text(r.status),
      open: ["01", "02", "05"].includes(text(r.status)),
      items: items.map((i) => ({ field: text(i.field_key), label: text(i.field_label), remark: text(i.remark), fixed: !!i.fixed })),
    });
  }
  return out;
}

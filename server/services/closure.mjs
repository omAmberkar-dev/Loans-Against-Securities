/*
 * Loan Closure's rules and its SAP row's shape (human, 2026-11-17), pure: the integration
 * (integrations/sap/loan-closure.mjs) reads and writes SAP, the screens read src/utils/closure.js.
 * Spec: docs/LOAN-CLOSURE.md.
 *
 * LAS keeps no data of its own, so a closure is one row of SAP's closure table (LasClosure, with
 * its security lines): the maker's Initiate writes it Pending; the checker's decision sets it
 * Approved (the steps then run on their own, closure-processor.mjs), Rejected or Returned; the
 * processor sets each step's state and, at the end, Completed.
 *
 *   status    01 Pending approval · 02 In progress (approved) · 03 Rejected · 04 Returned to maker ·
 *             05 Completed
 *   step      01 Pending · 02 Running · 03 Done · 04 Failed      (pledge, collateral, documents, cibil)
 */
import { CLOSING_STAGE, CLOSURE_STATUS, STEP_STATE, closureOf, isOpenClosure } from "../../src/utils/closure.js";
import { DomainError } from "./errors.mjs";

export const CLOSURE_CODE = { pending: "01", approved: "02", rejected: "03", returned: "04", completed: "05" };
const STATUS_OF = {
  "01": CLOSURE_STATUS.pending,
  "02": CLOSURE_STATUS.running,
  "03": CLOSURE_STATUS.rejected,
  "04": CLOSURE_STATUS.returned,
  "05": CLOSURE_STATUS.completed,
};
export const STEP_CODE = { pending: "01", running: "02", done: "03", failed: "04" };
const STEP_OF = { "01": STEP_STATE.pending, "02": STEP_STATE.running, "03": STEP_STATE.done, "04": STEP_STATE.failed };
/* Each step's three fields in the row: Z<prefix>Status, Z<prefix>Note, Z<prefix>At (ZpledgeStatus ...) (a timestamp). The
   service is ZFS_SD_LASCLOSURE (ZFS_LAS_WEB_T021): the collateral step is its "Sale", the documents step its "Letter". */
export const STEP_FIELDS = { pledge: "pledge", collateral: "sale", documents: "letter", cibil: "cibil" };
/* A step's field name in the row. */
export const stepField = (key, part) => `Z${STEP_FIELDS[key]}${part}`;

/* The decisions the checker takes, and the code each sets. */
export const DECISION_CODE = { Approve: CLOSURE_CODE.approved, Reject: CLOSURE_CODE.rejected, Pushback: CLOSURE_CODE.returned };

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");

/* One closure row (with _Lines) → the closure the screens and rules read. `stamp(date, time)` maps
   SAP's UTC stamp to the LAS date (sap-workspace.mjs sapStamp). */
export function closureFromSap(r, stamp = (d) => ({ date: d || "", time: "" })) {
  const created = stamp(r.ZinitOn, ""),
    approved = stamp(r.ZapprOn, "");
  const step = (key) => ({
    status: STEP_OF[text(r[stepField(key, "Status")])] || STEP_STATE.pending,
    at: text(r[stepField(key, "At")]).slice(0, 10),
    note: text(r[stepField(key, "Note")]),
  });
  return {
    id: `${text(r.Zbukrs)}/${text(r.ZclosureNo)}`,
    closureNo: unpadded(r.ZclosureNo),
    // SAP's own, zero-padded (10): the key of its row.
    sapClosureNo: text(r.ZclosureNo),
    companyCode: text(r.Zbukrs),
    proposalId: `${text(r.Zbukrs)}/${text(r.Zsrno)}`,
    sanctionNo: unpadded(r.ZsanctionNo),
    status: STATUS_OF[text(r.Zstatus)] || CLOSURE_STATUS.pending,
    initiatedBy: text(r.ZinitBy).toLowerCase(),
    initiatedOn: created.date,
    ...(text(r.ZapprBy) && { approvedBy: text(r.ZapprBy).toLowerCase(), approvedOn: approved.date }),
    remarks: text(r.ZapprRemarks) || text(r.ZinitRemarks),
    // The maker's own words at Initiate, kept apart: a customer's request is linked by them (services/portal-closure-ref.mjs).
    initRemarks: text(r.ZinitRemarks),
    // The documents step's own record, so a retry never sends the customer a second email nor files a second copy.
    mailedAt: text(r.ZmailedOn),
    letterDocNo: text(r.ZdmsRef),
    certificateDocNo: text(r.ZdmsCert),
    steps: Object.fromEntries(Object.keys(STEP_FIELDS).map((k) => [k, step(k)])),
    lines: (Array.isArray(r._Lines) ? r._Lines : []).map((l) => ({
      lineNo: text(l.ZlineNo),
      // The facility's own collateral line (T003 line number) this closure line stands for.
      collLineNo: text(l.ZcollLinenum),
      securityClass: text(l.Zsecurity),
      isin: text(l.Zisin),
      quantity: l.Zquantity == null ? null : Number(l.Zquantity),
      tpiStatus: text(l.ZtpiStatus),
      saleTransaction: text(l.ZsaleTransaction),
      status: STEP_OF[text(l.ZsaleStatus)] || STEP_STATE.pending,
      note: text(l.ZerrorMsg),
    })),
  };
}

/* The facility's stage by its closure: Closing while one is approved and unfinished, Closed once
   completed; the facility's own stage (80) otherwise. */
export function stageWithClosure(p, closures) {
  const c = closureOf(p, closures);
  if (!c) return p.stage;
  if (c.status === CLOSURE_STATUS.completed) return 90;
  if (c.status === CLOSURE_STATUS.running) return CLOSING_STAGE;
  return p.stage;
}

/* Why the maker may not initiate closure of `p` now (a DomainError), or nothing. `check` is the
   dues check (services/closure-check.mjs): no dues, no principal, nothing ahead, no excess. */
export function checkInitiate(p, closures, check) {
  if (!p) throw new DomainError("Facility not found.", 404);
  if (p.stage !== 80) throw new DomainError("Only an active facility can be closed.", 409);
  if (isOpenClosure(closureOf(p, closures)))
    throw new DomainError(`Facility ${unpadded(p.sanctionNo)} already has a closure ${closureOf(p, closures).status.toLowerCase()}.`, 409);
  if (!check) throw new DomainError("The facility's dues could not be checked, so closure was not started.", 503);
  checkClear(check, "Closure was not started");
}

/* The dues test, for the maker's Initiate and again for the checker's Approve (the letters say nothing is
   owed, and an unpledge is hard to undo): a DomainError opened by `prefix`, or nothing. */
export function checkClear(check, prefix, advice = "") {
  const fail = (why) => {
    throw new DomainError(`${prefix}: ${why}${advice}`, 409);
  };
  if (Math.round(check.dues * 100) > 0) fail("dues are still payable on the facility.");
  if (Math.round((check.principal || 0) * 100) > 0) fail("principal is still owed on the facility.");
  if (check.futureFlows) fail("the facility still has flows ahead. Only a repaid loan, or one prepaid in full, can be closed.");
  if (Math.round(check.excess * 100) > 0) fail("the customer holds an excess balance on the facility. Refund it first.");
}

/* Before the checker's Approve: the facility must still pass the test the maker's Initiate passed. */
export function checkApprovable(check) {
  if (!check) throw new DomainError("The facility's dues could not be checked, so the closure was not approved.", 503);
  checkClear(check, "The closure was not approved", " Push it back to the maker.");
}

/* Why the maker may not resubmit `closure` (a DomainError), or nothing: only one the checker pushed back (04), with the
   maker's note on what was corrected. The dues are checked again by the caller, as at Initiate. */
export function checkResubmit(closure, reason) {
  if (!closure) throw new DomainError("Closure not found.", 404);
  if (closure.status !== CLOSURE_STATUS.returned)
    throw new DomainError(`Closure ${closure.closureNo} was not pushed back to the maker (${closure.status.toLowerCase()}), so there is nothing to resubmit.`, 409);
  if (!text(reason)) throw new DomainError("Say what was corrected before resubmitting the closure.");
}

/* Why the checker may not decide `closure` as `username` (a DomainError), or nothing. */
export function checkDecision(closure, decision, username, reason) {
  if (!closure) throw new DomainError("Closure not found.", 404);
  if (!DECISION_CODE[decision]) throw new DomainError("Choose an approval decision.");
  if (closure.status !== CLOSURE_STATUS.pending)
    throw new DomainError(`Closure ${closure.closureNo} is no longer pending approval (${closure.status.toLowerCase()}). Refresh the list.`, 409);
  if (decision !== "Approve" && !text(reason)) throw new DomainError(decision === "Reject" ? "Say why the closure is rejected." : "Say what the maker is to correct.");
  /* Maker and checker differ, where SAP names the maker (a technical user stamps every row it did
     not get a name for: drawdowns, 2026-10-27). */
  const maker = text(closure.initiatedBy).toLowerCase();
  if (maker && maker === text(username).toLowerCase().slice(0, 12))
    throw new DomainError("Maker and checker must be different users.", 403);
}

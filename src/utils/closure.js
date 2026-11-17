/*
 * Loan Closure, as the screens read it (human, 2026-11-17). Plain data and pure rules, safe in the
 * browser and the server alike (as pledging.js and lasStatus.js are).
 *
 * The unit is the whole facility (the sanction). A closure is the maker's request, approved once by
 * the checker with the draft Closure Letter and No Dues Certificate in view; the steps after the
 * approval then run on their own (a server job): TPI pledge cancellation (polled until every line is
 * Released), the collateral update in SAP (a sale deal per line at its purchase price), the issue of
 * the two documents, and the CIBIL mark. LAS keeps no data of its own, so the record lives in a SAP
 * closure table that the server has yet to read: until it does, `data.closures` is empty and no
 * facility shows a closure.
 *
 *   data.closures         [closure]  one row per closure, newest decisive (not yet supplied)
 *   GET /api/closure/check?id=  { dues, excess, futureFlows, futureAmount, openFlows, asOf }: the
 *                         dues check (server/services/closure-check.mjs), read when the popup opens
 *
 *   closure: { id, proposalId, status, initiatedBy, initiatedOn, approvedBy, approvedOn, remarks,
 *              steps: { pledge, collateral, documents, cibil }: { status, at, note },
 *              lines: [{ securityClass, name, isin, quantity, tpiStatus, saleTransaction }] }
 */

/* The facility's stage while a closure runs: after Active (80), before Closed (90). Monitoring, EOD
   accrual and invoicing act on stage 80 only, so a closing facility drops out of them. */
export const CLOSING_STAGE = 85;

export const CLOSURE_STATUS = {
  pending: "Pending Approval",
  running: "In Progress",
  completed: "Completed",
  rejected: "Rejected",
  returned: "Returned to Maker",
};
/* A closure still alive: the facility cannot start another while one is. */
const OPEN = new Set([CLOSURE_STATUS.pending, CLOSURE_STATUS.running, CLOSURE_STATUS.returned]);

export const STEP_STATE = { pending: "Pending", running: "Running", done: "Done", failed: "Failed" };
/* The steps after the approval, in the order they run. */
export const CLOSURE_STEPS = [
  { key: "pledge", title: "Pledge Cancellation (TPI)", hint: "Every pledged line is released; LAS polls TPI until all are Released." },
  { key: "collateral", title: "Collateral Update in SAP", hint: "A sale deal per security, at its purchase price, nets the position to zero (simulated for now)." },
  { key: "documents", title: "Closure Letter & No Dues Certificate", hint: "Emailed to the customer and stored in SAP DMS." },
  { key: "cibil", title: "CIBIL Update", hint: "Marked updated; the bureau submission is to come." },
];

const text = (v) => String(v ?? "").trim();
const paise = (v) => Math.round(Number(v || 0) * 100);

/* The facility's closure: the open one, else the latest. undefined when none was ever raised. */
export function closureOf(p, closures = []) {
  const mine = (closures || []).filter((c) => c?.proposalId === p?.id);
  return mine.find((c) => OPEN.has(c.status)) || mine.at(-1);
}
export const isOpenClosure = (c) => !!c && OPEN.has(c.status);

/* A step's state, "Pending" when the server has not reported it. */
export const stepOf = (closure, key) => closure?.steps?.[key] || { status: STEP_STATE.pending };

/*
 * Whether the maker may initiate closure now, and if not, why it reads as it does:
 *   canInitiate   the button shows
 *   excess        the customer is owed money: say the refund must be done first (no button)
 *   notice        the words for the facility's popup when there is something to say
 * Only an active facility with no dues, no principal owed and no flows still ahead is offered closure (human,
 * 2026-11-17: "we would never close a loan that has future flows left": such a facility is outside
 * the closure flow, so it shows neither a button nor a notice; one repaid early has none left, a
 * Full Early Repayment cancelling them). `check` is the server's dues check for it
 * ({ dues, principal, excess, futureFlows }); without one nothing is offered, never a guess. Checked in that
 * order, so a facility with flows ahead is never told to refund an excess that would not let it close.
 */
export function closureEligibility(p, check, closure) {
  const none = { canInitiate: false, excess: 0, notice: "" };
  if (!p || p.stage !== 80 || isOpenClosure(closure) || !check) return none;
  const dues = paise(check.dues),
    excess = paise(check.excess);
  // Principal still owed keeps it out too, whatever its flows say: SAP may hold none for a drawn deal.
  if (dues > 0 || paise(check.principal) > 0 || check.futureFlows) return none;
  if (excess > 0)
    return {
      ...none,
      excess: excess / 100,
      notice: "The customer has an excess balance on this facility. Refund it before the facility can be closed.",
    };
  return { ...none, canInitiate: true };
}

/* The one line a closure's progress reads as (a badge's text beside the status). */
export function closureProgress(closure) {
  if (!closure) return "";
  const done = CLOSURE_STEPS.filter((s) => stepOf(closure, s.key).status === STEP_STATE.done).length;
  if (closure.status === CLOSURE_STATUS.running) return `${done} of ${CLOSURE_STEPS.length} steps done`;
  return closure.status;
}

export const closureTone = (status) =>
  ({
    [CLOSURE_STATUS.pending]: "amber",
    [CLOSURE_STATUS.running]: "blue",
    [CLOSURE_STATUS.completed]: "green",
    [CLOSURE_STATUS.rejected]: "red",
    [CLOSURE_STATUS.returned]: "amber",
  })[status] || "grey";
export const stepTone = (status) =>
  ({ [STEP_STATE.done]: "green", [STEP_STATE.running]: "blue", [STEP_STATE.failed]: "red" })[status] || "grey";
export const noteOf = (step) => text(step?.note);

/*
 * Loan Closure's command handlers (human, 2026-11-17). The workspace change is discarded (LAS keeps
 * no data of its own): what matters is the rules and the audit row; the SAP half (closure row) is
 * integrations/sap/loan-closure.mjs. Rules: services/closure.mjs.
 */
import { checkDecision, checkInitiate, checkResubmit } from "../closure.mjs";
import { check, find } from "../validation.mjs";

export const closureCommands = {
  closureInitiate(s, u, b, { pre } = {}) {
    const p = find(s.proposals, b.id);
    // With the SAP half's dues check when SAP made one; otherwise the stage rule alone.
    if (pre?.facilityCheck) checkInitiate(p, s.closures || [], pre.facilityCheck);
    else check(p.stage === 80, "Only an active facility can be closed.");
    return p.id;
  },
  closureDecide(s, u, b) {
    const closure = find(s.closures || [], b.id);
    checkDecision(closure, b.decision, u.username, b.reference);
    return closure.id;
  },
  // The maker's resubmission of a closure the checker pushed back (human, 2026-12-07: pushback in every review).
  closureResubmit(s, u, b) {
    const closure = find(s.closures || [], b.id);
    checkResubmit(closure, b.reference);
    return closure.id;
  },
};

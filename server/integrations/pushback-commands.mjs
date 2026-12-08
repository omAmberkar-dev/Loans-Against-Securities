/*
 * The LAS-internal pushbacks (checker -> maker) of every review type the command route runs, logged in SAP's return tables
 * (sap/pushback-log.mjs). One table says which action is a pushback, which a resubmission, and where its remark is:
 *
 *   before(action, payload, user)  a pushback's round is logged BEFORE the record's status moves: SAP refusing the round leaves
 *                                  everything as it was. Returns an undo for the caller to run if the status write then fails.
 *   after(action, payload)         a resubmission closes the open round (03) once the record is back with the checker.
 *
 * The entity key is the record's LAS id as the command carries it (company code / number), as LOAN_APP's already was.
 */
import { DomainError } from "../services/index.mjs";
import { sapService } from "./sap/customer.mjs";
import { closeOpenRound, logPushback, PUSHBACK_TYPES as T } from "./sap/pushback-log.mjs";
import { openRound, withdrawReturn } from "./sap/returns.mjs";

/* Checker -> maker pushbacks: the action, when it is one, and its remark. */
const PUSHBACKS = {
  proposalReverse: { type: T.loanApplication, remark: (p) => p.reference },
  requestDecide: { type: T.drawdown, when: (p) => p.decision === "Pushback", remark: (p) => p.reason },
  receiptReturn: { type: T.receipt, remark: (p) => p.reason },
  prepaymentPushBack: { type: T.prepayment, remark: (p) => p.reason },
  closureDecide: { type: T.loanClosure, when: (p) => p.decision === "Pushback", remark: (p) => p.reference },
};
/* The maker's resubmission after a pushback. */
const RESUBMITS = {
  proposalResubmit: T.loanApplication,
  drawdownResubmit: T.drawdown,
  receiptResubmit: T.receipt,
  prepaymentResubmit: T.prepayment,
  closureResubmit: T.loanClosure,
};

const keyOf = (p) => String(p?.id ?? "").trim();

export async function before(action, payload = {}, user = {}, deps = {}) {
  const rule = PUSHBACKS[action];
  if (!rule || (rule.when && !rule.when(payload))) return null;
  const key = keyOf(payload);
  if (!key) throw new DomainError("The record to push back is missing its id.", 400);
  const round = await (deps.logPushback || logPushback)(rule.type, key, { from: "CHECKER", to: "MAKER", by: user.username, remark: rule.remark(payload) }, deps);
  // The undo: the round is withdrawn (06) when the status write that should follow it fails.
  return async () => {
    try {
      const open = await openRound(sapService("lasReturn"), rule.type, key, deps);
      if (open) await (deps.withdrawReturn || withdrawReturn)(sapService("lasReturn"), rule.type, key, open.round_no, deps);
    } catch (e) {
      console.error(`PUSHBACK_UNDO_FAILED ${rule.type} ${key} round=${round?.roundNo}: ${e.message}`);
    }
  };
}

export async function after(action, payload = {}, deps = {}) {
  const type = RESUBMITS[action];
  if (!type) return null;
  const key = keyOf(payload);
  try {
    return await (deps.closeOpenRound || closeOpenRound)(type, key, deps);
  } catch (e) {
    // The resubmission is in SAP already; a round left open shows in the log and is closed by the next move.
    console.error(`PUSHBACK_CLOSE_FAILED ${type} ${key}: ${e.message}`);
    return null;
  }
}

export const isPushbackAction = (action) => action in PUSHBACKS;

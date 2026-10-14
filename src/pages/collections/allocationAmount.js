/*
 * The checks on an amount the checker types against a flow (FlowAllocation.jsx), in paise
 * so they are exact. They only explain: the server repeats them against SAP's latest
 * balances before it writes (server/integrations/sap/allocation.mjs).
 */
import { num } from "../../utils/format.js";

export const paise = (v) => Math.round(Number(v || 0) * 100);

/* What is wrong with the amount, or "". */
export function amountProblem(value, flowLeft, receiptLeft) {
  const s = String(value ?? "").trim().replace(/,/g, "");
  if (!s) return "Enter the amount to allocate.";
  if (!/^\d+(\.\d+)?$/.test(s)) return "Enter the amount as a number.";
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return "Use at most two decimals.";
  const p = paise(s);
  if (p <= 0) return "The amount must be above zero.";
  if (p > paise(flowLeft)) return `More than what remains of this flow: at most ${num(flowLeft)}.`;
  if (p > paise(receiptLeft)) return `More than what remains of the receipt: at most ${num(receiptLeft)}.`;
  return "";
}

const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
/* Whether a receipt (T007) may pay a due's flows (T008): same company code and customer,
   and, when the receipt names them, the due's disbursement (TRM deal) and sanction. The
   server checks the same (allocation.mjs receiptLinkProblem). */
export const receiptLinked = (r, due) =>
  r.companyCode === due.companyCode &&
  unpadded(r.customerCode) === unpadded(due.customer) &&
  (!unpadded(r.disbursementNo) || unpadded(r.disbursementNo) === unpadded(due.deal)) &&
  (!unpadded(r.sanctionNo) || unpadded(r.sanctionNo) === unpadded(due.sanctionNo));

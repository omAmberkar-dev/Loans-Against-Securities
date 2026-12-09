/*
 * The dues check behind Loan Closure (human, 2026-11-17): is anything still owed on a facility, and
 * does the customer hold an excess? Pure: the controller reads SAP and passes the rows in.
 *
 *   dues          every T008 flow of the facility (its sanction, or one of its TRM deals) that is
 *                 unpaid and due on or before today: principal, interest, fees, charges and GST.
 *                 A flow of category 10 is money paid out (a disbursement), never a due. A flow
 *                 with no date at all counts as due: nothing is assumed paid.
 *   futureFlows   an unpaid flow still ahead of today. What closure does about it is the SAP
 *                 team's open question, answered 2026-11-17: a facility with flows ahead is outside the closure flow (utils/closure.js closureEligibility).
 *   principal     what is still owed of the drawdowns (the loans' principal: the drawdown amount less
 *                 what T008 shows repaid). Read beside the flows, never instead: SAP may hold no
 *                 flows at all for a deal (a drawn ₹145,000 facility had none, 2026-11-17), and
 *                 "no flows" must never read as "paid". Any principal left keeps it out of closure.
 *   excess        the approved receipts' balance (T007 ZbAmt) held against this facility: a receipt
 *                 on one of its TRM deals, or on its sanction with no deal. A customer-level
 *                 receipt (neither) is never counted: it may belong to another facility.
 *
 * Penal (DPD) charges are posted as flow 1430 with the dues at Approve Finance (2026-12-10): a posted
 * 1430 is a due like any other here; a calculated, unposted one is not in the check.
 *
 *   closureCheck({ proposal, dues, receipts, deals, loans, categoryOf, receiptFlows, today })
 *     receiptFlows  the flow types that are receipts, not dues (invoice-report RECIEPT_FLOWS): left out of the dues
 *     dues      T008 rows as allocationFromSap maps them (flowAmount, remaining, dueDate, payDate ...)
 *     deals     the facility's TRM deal numbers
 *     loans     the facility's loans (workspace s.loans): { principal }
 *   → { dues, principal, excess, futureFlows, futureAmount, openFlows, asOf }  (rupees)
 */
const unpadded = (n) => String(n ?? "").trim().replace(/^0+(?=\d)/, "");
const paise = (v) => Math.round(Number(v || 0) * 100);
const PAID_OUT_CATEGORY = "10";

export function closureCheck({ proposal: p, dues = [], receipts = [], deals = [], loans = [], categoryOf = () => "", receiptFlows = [], today }) {
  const sanction = unpadded(p?.sanctionNo);
  const mine = new Set(deals.map(unpadded).filter(Boolean));
  const company = String(p?.companyCode ?? "").trim();
  const ofFacility = (d) =>
    (!company || !d.companyCode || d.companyCode === company) &&
    ((sanction && unpadded(d.sanctionNo) === sanction) || mine.has(unpadded(d.disbursementNo)));

  // A receipt flow (1108, 1110) is the customer's payment, not a due: it never blocks closure; the principal it repaid is taken off the loan (loansFromDrawdowns).
  const open = dues.filter((d) => ofFacility(d) && categoryOf(d.flowType) !== PAID_OUT_CATEGORY && !receiptFlows.includes(d.flowType) && paise(d.remaining) > 0);
  const dayOf = (d) => String(d.dueDate || d.payDate || "").slice(0, 10);
  const due = open.filter((d) => !dayOf(d) || dayOf(d) <= today);
  const ahead = open.filter((d) => dayOf(d) && dayOf(d) > today);
  const sum = (rows, f) => rows.reduce((a, r) => a + paise(f(r)), 0) / 100;

  // `remaining` is 0 until a receipt is approved (receiptFromSap), so only approved receipts count.
  const held = receipts.filter(
    (r) =>
      (!company || !r.companyCode || r.companyCode === company) &&
      paise(r.remaining) > 0 &&
      (unpadded(r.disbursementNo) ? mine.has(unpadded(r.disbursementNo)) : !!sanction && unpadded(r.sanctionNo) === sanction),
  );
  return {
    dues: sum(due, (d) => d.remaining),
    principal: sum(loans, (l) => l.principal),
    excess: sum(held, (r) => r.remaining),
    futureFlows: ahead.length > 0,
    futureAmount: sum(ahead, (d) => d.remaining),
    openFlows: open.length,
    asOf: today,
  };
}

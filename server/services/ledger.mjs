/* Accrual, invoicing, receipt allocation, journals and the audit trail. */
import { addDays, businessDate } from "./calendar.mjs";
import { marginScan } from "./margin.mjs";
import { applyPrincipal } from "./schedule.mjs";
import { check, date, find, id, round, today } from "./validation.mjs";
/*
 * Is this facility in default on the given day? Either a principal instalment has
 * come and gone unpaid, or a billed interest invoice is past its due date.
 */
export function inDefault(s, l, day) {
  if ((l.schedule || []).some((r) => r.amount > r.paid && r.due < day))
    return true;
  return s.invoices.some(
    (i) => i.proposalId === l.proposalId && i.balance > 0 && i.due < day,
  );
}
/*
 * Daily simple interest. A facility in default accrues at the contract rate plus the
 * penal spread, and because the rate is decided per day, a facility that falls
 * overdue part-way through an accrual span is only penalised for the days it was
 * actually overdue. Days are summed before rounding, so a span that is never in
 * default produces exactly the same figure as charging the whole span at once.
 */
export function accrue(s, asOf) {
  date(asOf);
  check(asOf <= today(), "Cannot accrue a future date.");
  const penal = s.settings.penalRate || 0;
  for (const l of s.loans.filter((x) => x.status === "Active")) {
    // Already accrued past this date (a loan stamped in IST while today() is UTC, just after midnight): nothing to accrue, and lastAccrued must not move back.
    if (asOf < l.lastAccrued) continue;
    const p = find(s.proposals, l.proposalId);
    const days = Math.round(
      (Date.parse(asOf) - Date.parse(l.lastAccrued)) / 86400000,
    );
    let interest = 0,
      penalty = 0;
    for (let n = 1; n <= days; n++) {
      const day = addDays(l.lastAccrued, n);
      const extra = penal && inDefault(s, l, day) ? penal : 0;
      // A drawdown's own rate where it set one; loans made before it carry the sanction's.
      interest += (l.principal * ((l.rate ?? p.rate) + extra)) / 100 / s.settings.dayBasis;
      penalty += (l.principal * extra) / 100 / s.settings.dayBasis;
    }
    l.accrued = round(l.accrued + interest);
    // Cumulative penal interest, kept separately so it can be reported and waived.
    if (penalty) l.penalCharged = round((l.penalCharged || 0) + penalty);
    l.lastAccrued = asOf;
  }
}
export function journal(s, entity, amount, debit, credit, flow) {
  s.journals.unshift({
    id: id("JRN"),
    entity,
    amount: round(amount),
    debit,
    credit,
    flow,
    status: "Ready",
    date: today(),
  });
}
/* Exported so the command controller writes its out-of-band rows (SAP_CUSTOMER_FAILED,
   SAP_CUSTOMER_ORPHANED) with the same id format and shape as every other audit row. */
export function audit(s, u, action, entity, detail = "") {
  s.audit.unshift({
    id: id("AUD"),
    at: new Date().toISOString(),
    actor: u.username,
    action,
    entity,
    detail,
  });
}
export function issueInvoice(s, p, asOf, required) {
  const loans = s.loans.filter((l) => l.proposalId === p.id);
  const amount = round(loans.reduce((a, l) => a + l.accrued, 0));
  if (required)
    check(
      amount > 0,
      "No unbilled accrued interest. Run EOD after at least one elapsed day.",
    );
  if (amount <= 0) return null;
  const inv = {
    id: id("INV"),
    proposalId: p.id,
    date: asOf,
    due: businessDate(asOf, 7, s.settings.holidays),
    amount,
    balance: amount,
    status: "Unpaid",
  };
  s.invoices.unshift(inv);
  loans.forEach((l) => {
    l.interest = round(l.interest + l.accrued);
    l.accrued = 0;
  });
  journal(s, inv.id, amount, "Interest receivable", "Interest income", "1230");
  return inv;
}
export function allocate(s, r) {
  const p = find(s.proposals, r.proposalId);
  let cash = r.amount + r.tds;
  const allocations = [];
  for (const inv of s.invoices
    .filter(
      (i) => !r.salePrincipalOnly && i.proposalId === p.id && i.balance > 0,
    )
    .sort((a, b) => a.due.localeCompare(b.due))) {
    const amount = round(Math.min(cash, inv.balance));
    if (!amount) break;
    inv.balance = round(inv.balance - amount);
    inv.status = inv.balance === 0 ? "Paid" : "Part paid";
    cash = round(cash - amount);
    allocations.push({ type: "Interest", reference: inv.id, amount });
    let remaining = amount;
    for (const l of s.loans.filter((l) => l.proposalId === p.id)) {
      const n = Math.min(remaining, l.interest);
      l.interest = round(l.interest - n);
      remaining = round(remaining - n);
    }
  }
  check(
    r.tds <= allocations.reduce((a, v) => a + v.amount, 0),
    "TDS cannot exceed allocated interest.",
  );
  if (r.principal) {
    const loans = s.loans
      .filter((l) => l.proposalId === p.id && l.principal > 0)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    const total = loans.reduce((a, l) => a + l.principal, 0);
    const pay = Math.min(cash, total);
    let distributed = 0;
    for (let ix = 0; ix < loans.length; ix++) {
      const l = loans[ix];
      const amount =
        s.settings.allocation === "Proportional"
          ? Math.max(
              0,
              Math.min(
                l.principal,
                round(pay - distributed),
                ix === loans.length - 1
                  ? round(pay - distributed)
                  : round((pay * l.principal) / total),
              ),
            )
          : Math.min(cash, l.principal);
      if (amount > 0) {
        l.principal = round(l.principal - amount);
        applyPrincipal(l, amount);
        cash = round(cash - amount);
        distributed = round(distributed + amount);
        allocations.push({ type: "Principal", reference: l.id, amount });
      }
    }
  }
  for (const a of allocations)
    journal(
      s,
      r.id,
      a.amount,
      "Customer clearing",
      a.type === "Interest" ? "Interest receivable" : "Loan principal",
      a.type === "Interest" ? "INTEREST-RECEIPT" : "1110",
    );
  r.allocations = allocations;
  r.unallocated = round(cash);
  r.status = "Allocated";
  journal(s, r.id, r.amount, "Bank", "Customer clearing", "RECEIPT");
  if (r.tds)
    journal(s, r.id, r.tds, "TDS receivable", "Customer clearing", "TDS");
  marginScan(s);
}

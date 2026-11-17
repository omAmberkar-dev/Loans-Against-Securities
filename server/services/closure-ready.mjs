/*
 * Which facilities are ready for Loan Closure (human, 2026-11-17): the Loan Closure page lists them
 * so the maker need not open each facility to find out. Pure: the integration reads SAP and passes
 * the rows in.
 *
 * A facility is the unit of closure, so a row is a facility. It is ready on the Key Date when
 *   - it is active (stage 80) and has no closure under way (a rejected one may be raised again);
 *   - it is past maturity: every one of its drawdown loans matured BEFORE the Key Date (the latest
 *     maturity is the facility's). A facility with no drawdowns goes by its sanction's end date;
 *   - nothing is outstanding on it: no dues, no principal, no flows ahead (services/closure-check.mjs).
 * A facility whose customer holds an excess is listed too, flagged: it cannot be closed until the
 * excess is refunded (utils/closure.js closureEligibility).
 *
 * The Key Date stands in for today while the screen is tested. It never reaches the closure itself:
 * "nothing outstanding" is the same on any date (an unpaid flow blocks closure whether it is due or
 * still ahead), so Initiate and Approve check against SAP's real clock and agree with this list.
 *
 *   maturityOf(p, loans)                       → "YYYY-MM-DD" (the facility's last maturity, or "")
 *   closureCandidates({ proposals, loans, closures, keyDate })
 *                                              → [{ p, maturity }]  active, no open closure, matured before keyDate
 *   readyRows(candidates, checkOf, keyDate)    → rows for the page; `checkOf(p)` is the dues check
 */
import { isOpenClosure, closureOf } from "../../src/utils/closure.js";

const day = (v) => String(v ?? "").slice(0, 10);
const paise = (v) => Math.round(Number(v || 0) * 100);

/* The facility's maturity: the latest of its drawdown loans', else its sanction's end date. */
export function maturityOf(p, loans = []) {
  const ends = loans.filter((l) => l.proposalId === p.id).map((l) => day(l.maturity)).filter(Boolean);
  return ends.length ? ends.reduce((a, b) => (a > b ? a : b)) : day(p.endDate);
}

/* Active facilities with no closure under way whose maturity is before the Key Date. */
export function closureCandidates({ proposals = [], loans = [], closures = [], keyDate }) {
  return proposals
    .filter((p) => p.stage === 80 && !isOpenClosure(closureOf(p, closures)))
    .map((p) => ({ p, maturity: maturityOf(p, loans) }))
    .filter(({ maturity }) => maturity && maturity < keyDate);
}

/* The page's rows: candidates with nothing outstanding, the excess carried. A candidate whose dues
   could not be checked (`checkOf` gives nothing) is left out: never a guess. */
export function readyRows(candidates, checkOf, keyDate) {
  const rows = [];
  for (const { p, maturity } of candidates) {
    const check = checkOf(p);
    if (!check || paise(check.dues) > 0 || paise(check.principal) > 0 || check.futureFlows) continue;
    rows.push({
      id: p.id,
      sanctionNo: p.sanctionNo,
      companyCode: p.companyCode,
      customer: p.partner,
      customerName: p.partnerDesc,
      sanction: p.sanction,
      currency: p.currency,
      endDate: p.endDate,
      maturity,
      daysPastMaturity: Math.max(0, Math.round((Date.parse(keyDate) - Date.parse(maturity)) / 86400000)),
      excess: paise(check.excess) / 100,
    });
  }
  return rows.sort((a, b) => a.maturity.localeCompare(b.maturity) || a.id.localeCompare(b.id));
}

/*
 * Which facilities are ready for Loan Closure (human, 2026-11-17): the Loan Closure page lists them
 * so the maker need not open each facility to find out. Pure: the integration reads SAP and passes
 * the rows in.
 *
 * A facility is the unit of closure, so a row is a facility. It is ready on the Key Date when
 *   - it is active (stage 80) and has no closure under way (a rejected one may be raised again);
 *   - and ONE of these holds (human, 2026-11-19: closed and undrawn facilities are listed even before maturity):
 *       no drawdowns   it has none at all, whatever its end date (an approved sanction never drawn);
 *       all closed     every drawdown loan has nothing left to repay (principal 0), whatever its maturity;
 *       matured        every drawdown loan matured BEFORE the Key Date (the latest maturity is the facility's);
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
 *                                              → [{ p, maturity, reason }]  active, no open closure, and undrawn, all
 *                                                drawdowns closed, or matured before keyDate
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

/* Why a facility is a candidate, or "" when it is not (yet): see the file's header. */
export const REASON = { undrawn: "No drawdowns", closed: "All drawdowns closed", matured: "Past maturity" };
export function candidacy(p, loans, keyDate) {
  const own = loans.filter((l) => l.proposalId === p.id);
  if (!own.length) return REASON.undrawn;
  if (own.every((l) => paise(l.principal) <= 0)) return REASON.closed;
  const maturity = maturityOf(p, loans);
  return maturity && maturity < keyDate ? REASON.matured : "";
}

/* Active facilities with no closure under way that are undrawn, fully closed, or matured before the Key Date. */
export function closureCandidates({ proposals = [], loans = [], closures = [], keyDate }) {
  return proposals
    .filter((p) => p.stage === 80 && !isOpenClosure(closureOf(p, closures)))
    .map((p) => ({ p, maturity: maturityOf(p, loans), reason: candidacy(p, loans, keyDate) }))
    .filter(({ reason }) => reason);
}

/* The page's rows: candidates with nothing outstanding, the excess carried. A candidate whose dues
   could not be checked (`checkOf` gives nothing) is left out: never a guess. */
export function readyRows(candidates, checkOf, keyDate) {
  const rows = [];
  for (const { p, maturity, reason } of candidates) {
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
      reason,
      daysPastMaturity: maturity ? Math.max(0, Math.round((Date.parse(keyDate) - Date.parse(maturity)) / 86400000)) : 0,
      excess: paise(check.excess) / 100,
    });
  }
  return rows.sort((a, b) => (a.maturity || "").localeCompare(b.maturity || "") || a.id.localeCompare(b.id));
}

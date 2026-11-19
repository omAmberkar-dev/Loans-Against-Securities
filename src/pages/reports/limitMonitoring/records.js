/*
 * The Limit Monitoring Report's rows from its two sources, pure (no fetch): shared by the screen
 * (source.js) and the server's end-of-day limit check (server/integrations/limit-monitor.mjs), so
 * the e-mailed figures are the very ones the screen shows (human, 2026-11-04).
 *
 *   live       GET /api/collateral-monitoring/live (collateral-monitor.mjs liveValuation)
 *   sanctions  the sanctions feed (GET /api/sanctions, loan-sanction.mjs sanctionRecords)
 *
 * One row per collateral line of each approved facility, its price at creation beside its price
 * now (see source.js for the column mapping).
 */
import { alphaOut } from "../../../utils/sapNumber.js";
import { figure } from "./model.js";

const text = (v) => String(v ?? "").trim();
export const keyOf = (companyCode, srNo) => `${text(companyCode).toUpperCase()}/${alphaOut(text(srNo))}`;
const round = (v) => Math.round(v * 100) / 100;

export function limitRecords(live, sanctionsList = []) {
  const sanctions = new Map((sanctionsList || []).map((s) => [keyOf(s.CompanyCode, s.SrNo), s]));
  /* One record per collateral line (human, 2026-11-04: per security, its price at creation (SAP's
     T003 line) beside its price now (FSDB), for display), each carrying its facility's own values:
     the rule is the facility's, unchanged — the previous collateral value (the last daily run's,
     else the value at sanction) against the updated one (now). */
  return (live?.loans || []).flatMap((loan) => {
    const s = sanctions.get(keyOf(loan.companyCode, loan.srNo));
    const failure = text(loan.updated?.failure);
    const previous = figure(loan.previous?.value),
      updated = figure(loan.updated?.value);
    const facility = {
      // The facility's rule values, as before: previous (run / sanction) and updated (now).
      facilityPrevious: previous,
      facilityUpdated: updated,
      facilityDifference: previous != null && updated != null ? round(updated - previous) : null,
      previousBasis: loan.previous?.basis || "",
      previousOn: text(loan.previous?.date),
      facilityNote:
        updated == null
          ? failure || "FSDB could not value this facility now."
          : previous == null
            ? "SAP holds no value at sanction for this facility's lines, and no daily run has valued it yet."
            : "",
      facilityId: alphaOut(text(loan.sanctionNo || s?.SanctionNumber)),
      // The sanctioned amount, shown: SAP's sanction header (T001 RequestedAmount, the sanctions
      // feed's LimitAmount). T003 holds the collateral lines only.
      // SAP reads an unset RequestedAmount as 0: no sanctioned amount, never a limit of 0.
      sanctionAmount: figure(s?.LimitAmount) > 0 ? figure(s.LimitAmount) : null,
      // Os Amt: the outstanding amount (liveValuation, SAP's dues): what the rule compares the
      // Updated Max Loan Amount with since 2026-11-19 (model.js limitCheck).
      outstanding: figure(loan.outstanding),
      customerName: text(loan.customerName || s?.BusinessPartnerDescription),
      createdOn: text(s?.CreatedOn || loan.previous?.date).slice(0, 10),
      updatedBasis: loan.updated?.basis || "",
      companyCode: text(loan.companyCode || s?.CompanyCode),
      srNo: alphaOut(text(loan.srNo || s?.SrNo)),
      customerNo: alphaOut(text(loan.customerNo || s?.BusinessPartner)),
      applicationId: text(loan.applicationId || s?.ApplicationId),
    };
    /* The sanction's own T003 lines, from the sanctions feed LAS already reads: each line's
       quantity, CollateralValue and LtvPct as SAP holds them. The valued lines name their
       security; one the valuation does not list still shows, from T003 alone. */
    /* Each T003 line by its LineNum (human, 2026-11-16: a security pledged again is a line of its
       own), else by its security, for lines without one. */
    const t003Lines = s?.CollateralLines || [];
    const byNo = new Map(t003Lines.filter((c) => text(c.LineNum)).map((c) => [alphaOut(text(c.LineNum)), c]));
    const bySecurity = new Map(t003Lines.map((c) => [alphaOut(text(c.Security)), c]));
    const t003Of = (l) => (text(l.lineNo) && byNo.get(alphaOut(text(l.lineNo)))) || bySecurity.get(alphaOut(text(l.security)));
    const valued = (loan.lines || []).length
      ? loan.lines
      : t003Lines.map((c) => ({ lineNo: text(c.LineNum), security: text(c.Security), quantity: c.Quantity }));
    const rows = valued.map((l) => {
      /* The mapping (human, 2026-11-04):
           Actual Price          T003 CollateralValue: one unit's value as the sanction was created
           Actual Total Amount   quantity × Actual Price
           Max Loan Amount       Actual Total Amount × LTV% (T003)
           Updated Price         FSDB's price of one unit now
           Updated Total Amount  quantity × Updated Price, and its max loan × the same LTV%
         The quantity is T003's, the same on both sides. */
      const c = t003Of(l);
      const quantity = figure(c?.Quantity) ?? figure(l.creationQuantity) ?? figure(l.quantity),
        ltv = figure(c?.LtvPct) ?? figure(l.creationLtv) ?? figure(l.ltvPercent),
        actualPrice = figure(c?.CollateralValue) ?? figure(l.creationPrice),
        updatedPrice = figure(l.price);
      const maxLoan = (total) => (total != null && ltv != null ? round((total * ltv) / 100) : null);
      const totalAtCreation = quantity != null && actualPrice != null ? round(quantity * actualPrice) : null;
      const maxLoanAtCreation = maxLoan(totalAtCreation);
      const totalNow = quantity != null && updatedPrice != null ? round(quantity * updatedPrice) : null;
      const maxLoanNow = maxLoan(totalNow);
      return {
        ...facility,
        id: `${loan.loanKey}|${text(l.security)}|${text(l.lineNo)}`,
        classId: text(l.security),
        lineNo: text(l.lineNo || c?.LineNum),
        securityName: text(l.name),
        isin: text(l.isin),
        quantity,
        actualPrice,
        ltv,
        totalAtCreation,
        maxLoanAtCreation,
        updatedPrice,
        totalNow,
        maxLoanNow,
        valuedAt: text(l.priceTimeIst || loan.updated?.valuedAt),
        // The IST day of FSDB's price (its valuationDate), "" when unpriced.
        priceDate: text(l.priceDate),
        // The line's own comparison, shown under its facility: its max loan at creation and now.
        previousCollateralValue: maxLoanAtCreation,
        updatedCollateralValue: maxLoanNow,
        note:
          updatedPrice == null
            ? failure || "FSDB has no price for this security now."
            : actualPrice == null
              ? "SAP holds no collateral value at creation for this line."
              : "",
      };
    });
    // A facility with no line to show still shows, as before: its own values, no collateral row.
    return rows.length ? rows : [{ ...facility, id: loan.loanKey, placeholder: true, classId: "", securityName: "", isin: "", note: facility.facilityNote }];
  });
}

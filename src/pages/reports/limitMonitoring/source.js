/*
 * Where the Limit Monitoring Report's rows come from: the one place between the screen and its
 * data. The screen calls loadLimitMonitoring(workspace) and shows the LimitMonitoringResult it
 * resolves to; it knows nothing of the sources below.
 *
 * The valuation is the collateral monitoring's own, done when the screen opens (human,
 * 2026-11-04: "it must show as soon as we are on the screen"): GET /api/collateral-monitoring/live
 * (server/integrations/collateral-monitor.mjs liveValuation, read only: no email, nothing stored;
 * the server keeps the answer 60 s). One row per collateral line of each approved facility
 * (human, 2026-11-04), its price at creation beside its price now:
 *
 *   Class ID, Quantity          the line valued (TPI's pledged line, else the sanction's own)
 *   Facility ID                 SAP's Facility No (the sanction's)
 *   Actual price                the value of one unit SAP holds on the line (T003 CollateralValue),
 *                               as the sanction was created; its Total Amount and Max Loan Amount
 *                               are the line's stored ones too (T003 value, MaxLoanAmount)
 *   Updated price               FSDB's price now
 *   LTV                         the line's (T003 LtvPct, else the collateral master's), now too
 *   Total amount, Max loan      quantity × price, and that × LTV ÷ 100: at creation and now
 *   Creation Date               the sanction's CreatedOn (the sanctions feed)
 *
 * A line FSDB could not price, or with no value at creation, has no comparison: the rule reads
 * it as unknown, never as a fall, and the row says why. Read only.
 */
import { getLiveCollateralValuation, getSanctions } from "../../../api/endpoints.js";
import { alphaOut } from "../../../utils/sapNumber.js";
import { figure } from "./model.js";

const text = (v) => String(v ?? "").trim();
const keyOf = (companyCode, srNo) => `${text(companyCode).toUpperCase()}/${alphaOut(text(srNo))}`;

/**
 * @param {object} workspace  the workspace (its sanctions; GET /api/sanctions when it has none)
 * @param {{ fresh?: boolean }} [options]  fresh: value again now, not the server's last minute's
 * @returns {Promise<import("./model.js").LimitMonitoringResult>}
 */
export async function loadLimitMonitoring(workspace, { fresh = false } = {}) {
  const [live, sanctionsFeed] = await Promise.all([
    getLiveCollateralValuation({ fresh }),
    getSanctions(workspace).catch(() => ({ records: [] })),
  ]);
  const sanctions = new Map((sanctionsFeed.records || []).map((s) => [keyOf(s.CompanyCode, s.SrNo), s]));
  /* One record per collateral line (human, 2026-11-04: per security, its price at creation (SAP's
     T003 line) beside its price now (FSDB), for display), each carrying its facility's own values:
     the rule is the facility's, unchanged — the previous collateral value (the last daily run's,
     else the value at sanction) against the updated one (now). */
  const round = (v) => Math.round(v * 100) / 100;
  const records = (live.loans || []).flatMap((loan) => {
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
      // The sanctioned amount the rule compares with: SAP's sanction header (T001 RequestedAmount,
      // the sanctions feed's LimitAmount). T003 holds the collateral lines only.
      // SAP reads an unset RequestedAmount as 0: no sanctioned amount, never a limit of 0.
      sanctionAmount: figure(s?.LimitAmount) > 0 ? figure(s.LimitAmount) : null,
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
    const t003 = new Map((s?.CollateralLines || []).map((c) => [alphaOut(text(c.Security)), c]));
    const valued = (loan.lines || []).length
      ? loan.lines
      : [...t003.values()].map((c) => ({ security: text(c.Security), quantity: c.Quantity }));
    const rows = valued.map((l) => {
      /* The mapping (human, 2026-11-04):
           Actual Price          T003 CollateralValue: one unit's value as the sanction was created
           Actual Total Amount   quantity × Actual Price
           Max Loan Amount       Actual Total Amount × LTV% (T003)
           Updated Price         FSDB's price of one unit now
           Updated Total Amount  quantity × Updated Price, and its max loan × the same LTV%
         The quantity is T003's, the same on both sides. */
      const c = t003.get(alphaOut(text(l.security)));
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
        id: `${loan.loanKey}|${text(l.security)}`,
        classId: text(l.security),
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
  // How many facilities' previous value is a stored run's, and how many SAP's value at sanction.
  const loans = live.loans || [];
  const priced = records.map((r) => r.valuedAt).filter(Boolean).sort();
  return {
    source: "sap",
    records,
    date: text(live.date),
    valuedAt: priced.at(-1) || text(live.valuedAt),
    errors: live.errors || [],
    previousBases: {
      run: loans.filter((l) => l.previous?.basis === "run").length,
      sanction: loans.filter((l) => l.previous?.basis === "sanction").length,
    },
  };
}

/*
 * Where the Limit Monitoring Report's rows come from: the one place between the screen and its
 * data. The screen calls loadLimitMonitoring(workspace) and shows the LimitMonitoringResult it
 * resolves to; it knows nothing of the sources below.
 *
 * The valuation is the collateral monitoring's own, done when the screen opens (human,
 * 2026-11-04: "it must show as soon as we are on the screen"): GET /api/collateral-monitoring/live
 * (server/integrations/collateral-monitor.mjs liveValuation, read only: no email, nothing stored;
 * the server keeps the answer 60 s). One row per approved facility:
 *
 *   Updated Collateral Value   the eligible value now: quantity × FSDB price × LTV, of TPI's
 *                              pledged lines (as the daily run values them), else of the
 *                              sanction's own lines
 *   Previous Collateral Value  the latest stored daily run's eligible value for the facility, else
 *                              the value SAP holds on the sanction's lines (T003 quantity × value
 *                              × LTV, the value at sanction); `previousBasis` says which
 *   Facility ID                SAP's Facility No (the sanction's)
 *   Class ID, Quantity         the lines valued
 *   LTV, Creation Date         the sanction's (the sanctions feed): its blended LTV, its CreatedOn
 *
 * A facility FSDB could not price, or with no value at sanction, has no comparison: the rule reads
 * it as unknown, never as a fall, and the row says why. Read only.
 */
import { getLiveCollateralValuation, getSanctions } from "../../../api/endpoints.js";
import { alphaOut } from "../../../utils/sapNumber.js";
import { figure } from "./model.js";

const text = (v) => String(v ?? "").trim();
const keyOf = (companyCode, srNo) => `${text(companyCode).toUpperCase()}/${alphaOut(text(srNo))}`;
const sum = (values) => (values.length && values.every((v) => v != null) ? Math.round(values.reduce((t, v) => t + v, 0) * 1000) / 1000 : null);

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
  const records = (live.loans || []).map((loan) => {
    const s = sanctions.get(keyOf(loan.companyCode, loan.srNo));
    const lines = loan.lines || [];
    const previous = figure(loan.previous?.value);
    const updated = figure(loan.updated?.value);
    const single = lines.length === 1 ? lines[0].ltvPercent : null;
    return {
      id: loan.loanKey,
      classId: [...new Set(lines.map((l) => text(l.security)).filter(Boolean))].join(", "),
      facilityId: alphaOut(text(loan.sanctionNo || s?.SanctionNumber)),
      previousCollateralValue: previous,
      updatedCollateralValue: updated,
      quantity: sum(lines.map((l) => figure(l.quantity))),
      ltv: figure(s?.LtvPct) ?? figure(single),
      createdOn: text(s?.CreatedOn || loan.previous?.date).slice(0, 10),
      // Beside the model's fields: who, which security, what each value is and when it was taken,
      // and the keys the Action's workflows open the facility by.
      customerName: text(loan.customerName || s?.BusinessPartnerDescription),
      securityName: lines.length === 1 ? text(lines[0].name) : lines.length > 1 ? `${lines.length} securities` : "",
      previousBasis: loan.previous?.basis || "",
      previousOn: text(loan.previous?.date),
      updatedBasis: loan.updated?.basis || "",
      valuedAt: text(loan.updated?.valuedAt),
      companyCode: text(loan.companyCode || s?.CompanyCode),
      srNo: alphaOut(text(loan.srNo || s?.SrNo)),
      customerNo: alphaOut(text(loan.customerNo || s?.BusinessPartner)),
      applicationId: text(loan.applicationId || s?.ApplicationId),
      note:
        updated == null
          ? text(loan.updated?.failure) || "FSDB could not value this facility now."
          : previous == null
            ? "SAP holds no value at sanction for this facility's lines, and no daily run has valued it yet."
            : "",
    };
  });
  const priced = records.map((r) => r.valuedAt).filter(Boolean).sort();
  return {
    source: "sap",
    records,
    date: text(live.date),
    valuedAt: priced.at(-1) || text(live.valuedAt),
    errors: live.errors || [],
    // How many facilities' previous value is a stored run's, and how many SAP's value at sanction.
    previousBases: {
      run: records.filter((r) => r.previousBasis === "run").length,
      sanction: records.filter((r) => r.previousBasis === "sanction").length,
    },
  };
}

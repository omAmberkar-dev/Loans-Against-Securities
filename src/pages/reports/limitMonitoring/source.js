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
// The rows themselves are worked out in records.js, shared with the server's end-of-day limit check.
import { limitRecords } from "./records.js";

const text = (v) => String(v ?? "").trim();

/**
 * @param {object} workspace  the workspace (its sanctions; GET /api/sanctions when it has none)
 * @param {{ fresh?: boolean, date?: string }} [options]  fresh: value again now, not the last
 *   minute's; date: the report as of that day (YYYY-MM-DD), today's when none
 * @returns {Promise<import("./model.js").LimitMonitoringResult>}
 */
export async function loadLimitMonitoring(workspace, { fresh = false, date = "" } = {}) {
  const [live, sanctionsFeed] = await Promise.all([
    getLiveCollateralValuation({ fresh, date }),
    getSanctions(workspace).catch(() => ({ records: [] })),
  ]);
  const records = limitRecords(live, sanctionsFeed.records || []);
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

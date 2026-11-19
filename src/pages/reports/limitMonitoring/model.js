/*
 * Limit Monitoring Report: the record the screen shows and the one rule it applies.
 *
 * The record's shape, whatever its source (source.js maps the collateral monitoring's live
 * valuation and SAP's sanctions to it), and a plain comparison of the two collateral values. The final Limit
 * Monitoring business logic is not built here: no two-day rule, no LTV threshold, no exposure.
 */

/**
 * One collateral line of a facility, as the report shows it. Every source is mapped to this
 * shape before the screen sees it (source.js), so the screen never reads a source's own names.
 *
 * @typedef {Object} LimitMonitoringRecord
 * @property {string} id                         Row key, unique within one result.
 * @property {string} classId                    Collateral (security) class ID.
 * @property {string} facilityId                 Facility ID (the facility the collateral secures).
 * @property {number|null} previousCollateralValue  Collateral value at the previous valuation (₹); null if unknown.
 * @property {number|null} updatedCollateralValue   Collateral value at the latest valuation (₹); null if unknown.
 * @property {number|null} quantity              Quantity of the collateral held.
 * @property {number|null} ltv                   Loan-to-value, in percent.
 * @property {string} createdOn                  Date of creation, ISO YYYY-MM-DD ("" if unknown).
 * @property {string} [customerName]             The facility's business partner, for the reader.
 * @property {string} [securityName]             The class's security name.
 * @property {string} [previousBasis]            "run": the last daily run's value; "sanction": SAP's value at sanction.
 * @property {string} [previousOn]               The date of the previous valuation (ISO).
 * @property {string} [updatedBasis]             "pledged": TPI's pledged lines; "sanction": the sanction's own.
 * @property {string} [valuedAt]                 When FSDB priced the updated value.
 * @property {string} [updatedOn]                The date of the updated valuation (ISO).
 * @property {string} [companyCode]              SAP keys the Action's workflows open the facility by:
 * @property {string} [srNo]                       the sanction's Request Id,
 * @property {string} [customerNo]                 its business partner,
 * @property {string} [applicationId]              its LAS application.
 * @property {string} [note]                     Why there is no updated value, when there is none.
 */

/**
 * What a source hands the screen.
 *
 * @typedef {Object} LimitMonitoringResult
 * @property {LimitMonitoringRecord[]} records
 * @property {"sap"} source
 * @property {string} [valuedAt]  when FSDB priced the latest of the updated values
 * @property {string[]} [errors]   what could not be read for every facility (TPI, FSDB)
 * @property {{ run: number, sanction: number }} [previousBases]  how many previous values are each basis
 */

/* A row's status. "unknown": a value is missing, so nothing can be concluded either way. */
export const STATUS = { action: "action", none: "none", unknown: "unknown" };
export const STATUS_LABEL = {
  action: "Action Required",
  none: "No Action Required",
  unknown: "—",
};

/* A figure as a number, or null: "", null and non-numbers are "not known", never 0. */
export const figure = (v) => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).replaceAll(",", ""));
  return Number.isFinite(n) ? n : null;
};

/**
 * The report's only rule (human, 2026-11-04): the updated collateral value against the previous
 * one. Lower → action required (the Action button is enabled); equal or higher → no action
 * (disabled). Either value missing → unknown (disabled, "—"): a gap in the data is not a fall.
 *
 * @param {number|string|null|undefined} previous
 * @param {number|string|null|undefined} updated
 * @returns {{ status: "action"|"none"|"unknown", difference: number|null }}
 *   difference is updated − previous (negative when the value fell); null when unknown.
 */
export function compareValuation(previous, updated) {
  const before = figure(previous),
    after = figure(updated);
  if (before === null || after === null) return { status: STATUS.unknown, difference: null };
  // Rounded to the paisa, so floating-point noise never turns "equal" into a fall.
  const difference = Math.round((after - before) * 100) / 100;
  return { status: difference < 0 ? STATUS.action : STATUS.none, difference };
}

/**
 * The facility's rule (human, 2026-11-19, was the Sanctioned Amount since 2026-11-04): the Action is
 * enabled when its Updated Max Loan Amount (each collateral's quantity × FSDB's price × its T003 LTV%,
 * summed) is below its Outstanding (Os Amt: what the customer owes now). That is the business's
 *   Current LTV (%) = Total Outstanding Balance ÷ Current Market Value of Pledged Shares × 100
 * above the LTV allowed: outstanding ÷ market value > LTV ⇔ outstanding > market value × LTV = the
 * updated max loan. Either missing → unknown (disabled, "—"): a collateral FSDB cannot price leaves the
 * sum unknown, never a partial sum.
 *
 * @returns {{ status: "action"|"none"|"unknown", difference: number|null, shortfall: number|null }}
 *   difference is updated max loan − outstanding; shortfall how far it is below (0 when not).
 */
export function limitCheck(outstanding, updatedMaxLoan) {
  const limit = figure(outstanding),
    cover = figure(updatedMaxLoan);
  if (limit === null || cover === null) return { status: STATUS.unknown, difference: null, shortfall: null };
  const difference = Math.round((cover - limit) * 100) / 100;
  return { status: difference < 0 ? STATUS.action : STATUS.none, difference, shortfall: difference < 0 ? -difference : 0 };
}

const round = (v) => Math.round(v * 100) / 100;
const sumOf = (rows, k) => (rows.length && rows.every((r) => r[k] != null) ? round(rows.reduce((t, r) => t + r[k], 0)) : null);

/*
 * The facilities of `records` (one per collateral line, source.js), in the order they come: each
 * with its collaterals, the sums of their figures at creation and now, its Sanctioned Amount, the
 * rule (limitCheck) and whether its collateral value fell since the previous valuation (the last
 * daily run's, else the value at sanction: the Collateral Value Decreased card, as before).
 */
export function facilitiesOf(records) {
  const byKey = new Map();
  for (const r of records) {
    const key = `${r.companyCode}/${r.facilityId}`;
    if (!byKey.has(key)) byKey.set(key, { key, all: [] });
    byKey.get(key).all.push(r);
  }
  return [...byKey.values()].map(({ key, all }) => {
    const f = all[0];
    const lines = all.filter((l) => !l.placeholder);
    const totalAtCreation = sumOf(lines, "totalAtCreation"),
      maxLoanAtCreation = sumOf(lines, "maxLoanAtCreation"),
      totalNow = sumOf(lines, "totalNow"),
      maxLoanNow = sumOf(lines, "maxLoanNow");
    const outstanding = f.outstanding ?? null;
    const rule = limitCheck(outstanding, maxLoanNow);
    const note =
      outstanding == null
        ? "SAP holds no outstanding amount for this facility."
        : maxLoanNow == null
          ? lines.find((l) => l.updatedPrice == null)?.note || f.facilityNote || "A collateral has no price now."
          : "";
    return {
      key,
      lines,
      facilityId: f.facilityId,
      companyCode: f.companyCode,
      customerNo: f.customerNo,
      customerName: f.customerName,
      applicationId: f.applicationId,
      srNo: f.srNo,
      createdOn: f.createdOn,
      classIds: lines.map((l) => l.classId).filter(Boolean),
      sanctionAmount: f.sanctionAmount,
      outstanding,
      totalAtCreation,
      maxLoanAtCreation,
      totalNow,
      maxLoanNow,
      // Blended over the lines: max loan ÷ total.
      ltv: totalAtCreation ? round((maxLoanAtCreation / totalAtCreation) * 100) : null,
      // The business's Current LTV (%): outstanding ÷ the pledged shares' market value now × 100.
      currentLtv: outstanding != null && totalNow ? round((outstanding / totalNow) * 100) : null,
      decreased: compareValuation(f.facilityPrevious, f.facilityUpdated).status === STATUS.action,
      ...rule,
      // What the Action and its workflows work on: the facility against its outstanding.
      classId: lines.map((l) => l.classId).filter(Boolean).join(", "),
      securityName: `${lines.length} collateral${lines.length === 1 ? "" : "s"}`,
      previousCollateralValue: outstanding,
      updatedCollateralValue: maxLoanNow,
      facilityPrevious: outstanding,
      facilityUpdated: maxLoanNow,
      facilityDifference: rule.difference,
      note,
    };
  });
}

/* The summary cards, by facility: Collateral Value Decreased since the previous valuation (as
   before); Action Required and No Action Required by the rule against the outstanding. */
export function summariseFacilities(records) {
  const facilities = facilitiesOf(records);
  return {
    total: facilities.length,
    decreased: facilities.filter((x) => x.decreased).length,
    action: facilities.filter((x) => x.status === STATUS.action).length,
    none: facilities.filter((x) => x.status === STATUS.none).length,
  };
}

/* The summary cards' counts. Collateral Value Decreased and Action Required are the same rows
   under today's one rule; they are kept apart because the business's later rules (e.g. how long
   a fall lasts) may require action on fewer facilities than saw a fall. */
export function summarise(records) {
  const statuses = records.map((r) => compareValuation(r.previousCollateralValue, r.updatedCollateralValue).status);
  const count = (s) => statuses.filter((x) => x === s).length;
  return {
    total: records.length,
    decreased: count(STATUS.action),
    action: count(STATUS.action),
    none: count(STATUS.none),
  };
}

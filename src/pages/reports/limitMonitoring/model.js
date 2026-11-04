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

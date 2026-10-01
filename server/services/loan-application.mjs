/*
 * The loan application's declared collateral (workbook Loan Application sheet). One
 * rule, shared by proposalCreate and the seed so sample data obeys it too; the form in
 * src/utils/amount.js applies the same formula for its live figure.
 */
/* The collateral types of applications raised before the collateral master drove
   them (the seed's), still accepted from a caller that sends no collateral lines. */
export const COLLATERAL_TYPES = ["Equity Shares", "Equity MF", "Debt MF"];
const paise = (n) => Math.round(n * 100) / 100;

/*
 * Collateral lines as sent ({ productType, entitySet, securityClass, quantity,
 * collateralValue, ltvPercent }) → the stored lines and their totals. The security must be one of the
 * collateral master's records as SAP returned them (`records`, readCollateralMaster),
 * of the product type the line names. Its LTV is the one LAS keeps for it in the
 * collateral master (`master`, workspace.collateralMaster), never the client's: a
 * class without one cannot be lent against, and an LTV sent that differs means the
 * master changed while the form was open. The collateral value is the one typed.
 * `fail(message)` throws; it is the caller's validation error.
 */
export function collateralLinesFromMaster(lines, records, master, fail) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 50)
    fail("Add between one and fifty collateral lines.");
  const seen = new Set();
  const stored = lines.map((l, i) => {
    const n = `Collateral line ${i + 1}: `;
    const productType = String(l?.productType ?? "").trim();
    if (!productType) fail(n + "select a collateral type.");
    const id = `${l.entitySet}/${String(l.securityClass ?? "").trim()}`;
    const r = records.find((x) => x.id === id);
    if (!r) fail(n + "select a security from the collateral master.");
    const name = r.longName || r.shortName || r.securityClass;
    if (r.productType !== productType)
      fail(n + `${name} is not of product type ${productType}.`);
    if (seen.has(id)) fail(n + `${name} is already listed.`);
    seen.add(id);
    // Units held, to three decimals (mutual fund units); recorded, not priced.
    const quantity = Number(l.quantity);
    if (
      !(quantity > 0) ||
      quantity > 1e9 ||
      Math.abs(quantity * 1000 - Math.round(quantity * 1000)) > 1e-6
    )
      fail(n + "enter a quantity above zero (up to 3 decimals).");
    const value = Number(l.collateralValue);
    if (
      !(value > 0) ||
      value > 1e15 ||
      Math.abs(value * 100 - Math.round(value * 100)) > 1e-6
    )
      fail(n + "enter a collateral value above zero, to the paisa.");
    const ltvPercent = master.find((x) => x.id === id)?.ltvPercent ?? null;
    if (ltvPercent == null)
      fail(
        n +
          `security class ${r.securityClass} has no LTV in the collateral master. Set its LTV in Collateral Master Maintenance first.`,
      );
    const sent = l.ltvPercent;
    if (sent !== undefined && sent !== null && sent !== "" && Number(sent) !== ltvPercent)
      fail(
        n +
          `the LTV of security class ${r.securityClass} is now ${ltvPercent}% in the collateral master. Close the form and open it again.`,
      );
    return {
      productType,
      securityId: id,
      entitySet: r.entitySet,
      securityClass: r.securityClass,
      name,
      isin: r.isin || "",
      quantity,
      value,
      ltvPercent,
      maxLoanAmount: maxLoanAmount(value, ltvPercent),
    };
  });
  return {
    lines: stored,
    total: paise(stored.reduce((t, l) => t + l.value, 0)),
    maxLoan: paise(stored.reduce((t, l) => t + l.maxLoanAmount, 0)),
  };
}

/* Whole months from start to end date, the end date counted in and any part month
   rounded up: 25-09-2026 → 24-09-2029 is 36. */
export function termMonths(startDate, endDate) {
  const start = new Date(startDate),
    end = new Date(endDate);
  end.setUTCDate(end.getUTCDate() + 1);
  let months =
    (end.getUTCFullYear() - start.getUTCFullYear()) * 12 +
    end.getUTCMonth() -
    start.getUTCMonth();
  if (end.getUTCDate() > start.getUTCDate()) months += 1;
  return Math.max(1, months);
}

/* Collateral value × LTV % ÷ 100, to the paisa; null until both are known. */
export const maxLoanAmount = (collateralValue, ltvPercent) =>
  collateralValue == null || ltvPercent == null
    ? null
    : Math.round(collateralValue * ltvPercent) / 100;

/*
 * The loan application's declared collateral (workbook Loan Application sheet). One
 * rule, shared by proposalCreate and the seed so sample data obeys it too; the form in
 * src/utils/amount.js applies the same formula for its live figure.
 */
export const COLLATERAL_TYPES = ["Equity Shares", "Equity MF", "Debt MF"];
/* Collateral type → the securities master's `type` for the holdings it covers. */
export const SECURITY_TYPE = {
  "Equity Shares": "Equity",
  "Equity MF": "Equity MF",
  "Debt MF": "Debt MF",
};
const paise = (n) => Math.round(n * 100) / 100;

/* Collateral lines as sent ({ collateralType, securityId, quantity, ltvPercent }) →
   the stored lines, priced from the securities master (never from the client), and
   their total. Each line's LTV is its own; when every line carries one, `maxLoan` is
   the total of each line's value × LTV, otherwise null. `fail(message)` throws; it is
   the caller's validation error. */
export function priceCollateralLines(lines, securities, fail) {
  if (!Array.isArray(lines) || !lines.length || lines.length > 50)
    fail("Add between one and fifty collateral lines.");
  const seen = new Set();
  const priced = lines.map((l, i) => {
    const n = `Collateral line ${i + 1}: `;
    if (!COLLATERAL_TYPES.includes(l?.collateralType))
      fail(n + "select a valid collateral type.");
    const s = securities.find((x) => x.id === l.securityId);
    if (!s || !s.eligible) fail(n + "select an approved security.");
    if (s.type !== SECURITY_TYPE[l.collateralType])
      fail(n + `${s.name} is not ${l.collateralType}.`);
    if (seen.has(s.id)) fail(n + `${s.name} is already listed.`);
    seen.add(s.id);
    const quantity = Number(l.quantity);
    const milli = quantity * 1000;
    if (
      !(quantity > 0) ||
      quantity > 1e9 ||
      Math.abs(milli - Math.round(milli)) > 1e-6
    )
      fail(n + "enter a quantity above zero (up to 3 decimals).");
    const value = paise(quantity * s.price);
    const blank = l.ltvPercent === undefined || l.ltvPercent === null || l.ltvPercent === "";
    const ltvPercent = blank ? null : Number(l.ltvPercent);
    if (!blank && !(ltvPercent >= 0 && ltvPercent <= 100))
      fail(n + "enter an LTV between 0 and 100%.");
    return {
      collateralType: l.collateralType,
      securityId: s.id,
      name: s.name,
      isin: s.isin,
      quantity,
      price: s.price,
      value,
      ltvPercent,
      maxLoanAmount: maxLoanAmount(value, ltvPercent),
    };
  });
  const withLtv = priced.filter((l) => l.ltvPercent != null).length;
  if (withLtv && withLtv < priced.length)
    fail("Enter an LTV on every collateral line.");
  return {
    lines: priced,
    total: paise(priced.reduce((t, l) => t + l.value, 0)),
    maxLoan: withLtv
      ? paise(priced.reduce((t, l) => t + l.maxLoanAmount, 0))
      : null,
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

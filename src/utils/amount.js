/*
 * Amounts as an operator types them ("10 lacs", "10L", "10T", "1 crore", "20,00,000")
 * turned into the plain number the API stores, and back into Indian grouping for
 * display. The API never sees commas, symbols or suffixes.
 *
 * H is hundreds; T and K are both thousands here (10T = 10,000). Anything this cannot read
 * unambiguously is an error, not a guess: "10M", "1,5", "10 L L".
 */
const UNITS = {
  h: 1e2,
  hundred: 1e2,
  k: 1e3,
  t: 1e3,
  thousand: 1e3,
  l: 1e5,
  lac: 1e5,
  lacs: 1e5,
  lakh: 1e5,
  lakhs: 1e5,
  cr: 1e7,
  crore: 1e7,
  crores: 1e7,
};
/* Commas are accepted only where a grouping puts them: Indian (1,01,00,000) or
   international (10,100,000). */
const GROUPED = /^(\d{1,2}(,\d{2})*,\d{3}|\d{1,3}(,\d{3})+)(\.\d+)?$/;

/* { value } for a readable amount, { error } otherwise. Empty input is { value: null }. */
export function parseAmount(input) {
  const raw = String(input ?? "")
    .trim()
    .toLowerCase()
    .replace(/^(₹|rs\.?|inr)\s*/, "");
  if (!raw) return { value: null };
  const m = /^([\d.,]+)\s*([a-z]*)$/.exec(raw);
  if (!m)
    return {
      error: "Enter an amount such as 2000000, 20,00,000, 10L or 1 crore.",
    };
  const [, digits, unit] = m;
  if (digits.includes(",") && !GROUPED.test(digits))
    return { error: "Check the comma grouping, e.g. 20,00,000." };
  if (!/^\d+(\.\d+)?$/.test(digits.replace(/,/g, "")))
    return { error: "Enter one number, e.g. 10.5L." };
  if (unit && !UNITS[unit])
    return {
      error: `"${unit}" is not a recognised unit. Use H, K/T, L/lakh or crore.`,
    };
  const value = Number(digits.replace(/,/g, "")) * (UNITS[unit] || 1);
  const paise = Math.round(value * 100);
  if (Math.abs(value * 100 - paise) > 1e-6)
    return { error: "Amounts can have at most two decimal places (paise)." };
  return { value: paise / 100 };
}

/* LTV and other percentages: "50", "50%" or "50 %" → 50. */
export function parsePercent(input) {
  const raw = String(input ?? "").trim();
  if (!raw) return { value: null };
  const m = /^(\d+(\.\d+)?)\s*%?$/.exec(raw);
  if (!m) return { error: "Enter a percentage such as 50 or 50%." };
  const value = Number(m[1]);
  if (value < 0 || value > 100) return { error: "Must be between 0 and 100." };
  return { value };
}

/* Max loan amount = collateral value × LTV / 100, to the paisa. The server applies the
   same rule and rejects a figure that disagrees. */
export const maxLoanAmount = (collateralValue, ltvPercent) =>
  collateralValue == null || ltvPercent == null
    ? null
    : Math.round(collateralValue * ltvPercent) / 100;

/* 1000000 → "10,00,000". Paise only when present. Never a "₹" (human, 2026-11-04: amounts show
   the value only); a second argument from older callers is ignored. */
export const indian = (n) =>
  n == null || n === ""
    ? ""
    : new Intl.NumberFormat("en-IN", {
        minimumFractionDigits: 0,
        maximumFractionDigits: 2,
      }).format(n);

/* A collateral line's total value = quantity × collateral value (per unit), to the
   paisa; its max loan is maxLoanAmount(lineValue, LTV). The server
   (server/services/loan-application.mjs) applies the same rule. */
export const lineValue = (quantity, collateralValue) =>
  quantity == null || collateralValue == null
    ? null
    : Math.round(quantity * collateralValue * 100) / 100;

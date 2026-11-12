/*
 * A drawdown's terms, key → value (human, 2026-10-08). The form sends the key (`value`
 * here, as a pick list option); LAS stores the value (`label`, e.g. "Monthly"); only the
 * call to SAP's LasDrawdown passes the key again. Mirrors INTEREST_CATEGORIES,
 * DRAWDOWN_FREQUENCIES, CALC_METHODS and MONTH_END in server/services/commands/loans.mjs.
 */
export const INTEREST_CATEGORIES = [
  { value: "1", label: "Fixed" },
  { value: "2", label: "Variable" },
];
export const FREQUENCIES = [
  { value: "01", label: "Monthly" },
  { value: "02", label: "Quarterly" },
  { value: "03", label: "Semi-Annually" },
  { value: "04", label: "Annually" },
  { value: "05", label: "End of Term" },
];
/* Every drawdown's interest is Monthly (human, 2026-11-12: "Make Interest Frequency as Monthly
   only (No Dropdown to be shown)"): the form shows it fixed and the server takes no other. The
   list above stays, to name the frequency of a drawdown SAP already holds. */
export const INTEREST_FREQUENCY = "01";
export const CALC_METHODS = [
  { value: "3", label: "ACT/365" },
  { value: "4", label: "ACT/366" },
  { value: "6", label: "ACT/ACTY" },
];
export const MONTH_END = { yes: "01", no: "02" };
/* Principal Repayment Type (human, 2026-11-06): required, no default. Mirrors REPAYMENT_TYPES
   in server/services/commands/loans.mjs. */
export const REPAYMENT_TYPES = [
  { value: "01", label: "Installment" },
  { value: "02", label: "Bullet" },
  { value: "03", label: "EMI" },
  { value: "04", label: "User Defined" },
];
/* What the screens call each type (human, 2026-11-11: the list is Bullet, EMI, Repayment and
   Maturity, a rename only): Installment shows as "Repayment", User Defined as "Maturity". The
   codes, the names LAS stores and compares (REPAYMENT in src/utils/repaymentSchedule.js) and
   what SAP gets are unchanged, so a saved drawdown shows its own type under the new name. */
const REPAYMENT_TYPE_NAMES = { Installment: "Repayment", "User Defined": "Maturity" };
export const repaymentTypeName = (stored) => REPAYMENT_TYPE_NAMES[stored] || stored || "";
const REPAYMENT_TYPE_ORDER = ["02", "03", "01", "04"];
/* User Defined ("Maturity") stays in the list (human, 2026-11-12: "keep the option Maturity now,
   will add the prepayment structure later"), but its rows were typed in the Principal Repayment
   Schedule tab, which was removed: until its structure comes, the form says so and does not send
   it (DrawdownModal.jsx). */
export const AWAITING_STRUCTURE = ["04"];
/* The pick list: Bullet, EMI, Repayment, Maturity; the value is still the code. */
export const REPAYMENT_TYPE_OPTIONS = REPAYMENT_TYPE_ORDER.map((code) => {
  const t = REPAYMENT_TYPES.find((o) => o.value === code);
  return { value: t.value, label: repaymentTypeName(t.label) };
});
/* Principal Repayment Frequency (human, 2026-11-06), for Installment and EMI only. Mirrors
   REPAYMENT_FREQUENCIES in server/services/commands/loans.mjs; the labels are the keys of
   REPAY_FREQUENCY_MONTHS in src/utils/repaymentSchedule.js. */
export const REPAYMENT_FREQUENCIES = [
  { value: "01", label: "Monthly" },
  { value: "02", label: "Quarterly" },
  { value: "03", label: "Semi-Annually" },
  { value: "04", label: "Annually" },
];

/* A key → its value; a stored value ("Monthly") is shown as it is. */
export const labelOf = (list, v) => list.find((o) => o.value === v)?.label || v;
export const monthEndLabel = (v) => (v === MONTH_END.yes ? "Yes" : v === MONTH_END.no ? "No" : v);

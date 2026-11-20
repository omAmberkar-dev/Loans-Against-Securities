/*
 * Confirm Account Number (human, 2026-10-29): the maker types the bank account number twice,
 * the second time masked, and the request cannot go until both match. The confirmation is
 * the screen's alone: it is checked here, never kept, and stripped before the request is
 * sent, so SAP's row (AcNo) and the server's rules (vendor-request-rules.mjs) are unchanged.
 * No message ever repeats either value.
 */
import { STEP_FIELDS, validateVendorRequest } from "../../../../server/services/vendor-request-rules.mjs";

export const CONFIRM_FIELD = "confirmAccountNumber";

/* The steps' fields as the screen checks them: the confirmation right after the account number. */
export const SCREEN_STEP_FIELDS = STEP_FIELDS.map((names) =>
  names.flatMap((n) => (n === "accountNumber" ? [n, CONFIRM_FIELD] : [n])),
);

/* The confirmation's problem, or "". */
export function confirmAccountProblem(values) {
  const account = String(values.accountNumber ?? "").trim(),
    confirm = String(values[CONFIRM_FIELD] ?? "").trim();
  if (!account && !confirm) return ""; // optional at onboarding (human, 2026-11-20): nothing entered, nothing to confirm
  if (!confirm) return "Re-enter the account number to confirm it";
  if (account !== confirm) return "The account numbers do not match. Re-enter it exactly as above";
  return "";
}

/* Every problem the screen shows: the shared rules, then the confirmation. */
export function validateOnScreen(values) {
  const errors = validateVendorRequest(values);
  const problem = confirmAccountProblem(values);
  if (problem) errors[CONFIRM_FIELD] = problem;
  return errors;
}

/* The values as the request sends them: without the confirmation. */
export function withoutConfirmation(values) {
  const { [CONFIRM_FIELD]: _confirmation, ...sent } = values;
  return sent;
}

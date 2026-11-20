/*
 * What a customer's record must hold before LAS goes on (human, 2026-11-20). Demat and Bank details are optional when a
 * customer is onboarded (portal or LAS), but the Demat details must be there before a sanction (loan application) is
 * created, and the Bank account details before a drawdown is requested. Shared by the server (the check in
 * integrations/sap/customer.mjs prepareCommand, the update in integrations/customer-readiness.mjs) and the screens (the
 * "fields to be entered" pop-up and the update form), so both name the same fields in the same words.
 *
 * `column` is the customer's T009 column (ZFS_LAS_WEB_T009, LasWebTP); `key` is how the screen and the API name it.
 */
import { DEPOSITORIES, dematText } from "./vendor-request-rules.mjs";

export const MISSING_CODE = "CUSTOMER_DETAILS_MISSING";

const DEMAT_PATTERNS = {
  demat_id: [/^[A-Z0-9]{8,16}$/, "Enter a valid Demat ID: 8–16 letters or digits"],
  dp_id: [/^[A-Z0-9]{8}$/, "Enter a valid DP ID: 8 letters or digits, e.g. IN300214 or 12081600"],
  bo_id: [/^[A-Z0-9]{16}$/, "Enter a valid BO ID: 16 letters or digits"],
};

export const READINESS = {
  demat: {
    title: "Demat details",
    before: "a sanction is created",
    fields: [
      { key: "demat_id", column: "demat_id", label: "Demat ID", mono: true, clean: dematText, check: (v) => (DEMAT_PATTERNS.demat_id[0].test(v) ? "" : DEMAT_PATTERNS.demat_id[1]) },
      { key: "dp_id", column: "dp_id", label: "DP ID", mono: true, clean: dematText, check: (v) => (DEMAT_PATTERNS.dp_id[0].test(v) ? "" : DEMAT_PATTERNS.dp_id[1]) },
      { key: "bo_id", column: "bo_id", label: "BO ID", mono: true, clean: dematText, check: (v) => (DEMAT_PATTERNS.bo_id[0].test(v) ? "" : DEMAT_PATTERNS.bo_id[1]) },
      { key: "depository", column: "depository", label: "Depository", options: DEPOSITORIES, clean: (v) => String(v ?? "").trim().toUpperCase(), check: (v) => (DEPOSITORIES.includes(v) ? "" : "Select CDSL or NSDL") },
    ],
  },
  bank: {
    title: "Bank account details",
    before: "a drawdown is requested",
    fields: [
      { key: "account_holder_name", column: "AcName", label: "Account Holder", clean: (v) => String(v ?? "").trim(), check: (v) => (v ? "" : "Enter the account holder's name") },
      { key: "bank_name", column: "BankName", label: "Bank", clean: (v) => String(v ?? "").trim(), check: (v) => (v ? "" : "Enter the bank's name") },
      { key: "branch_name", column: "Branch", label: "Branch", clean: (v) => String(v ?? "").trim(), check: (v) => (v ? "" : "Enter the branch") },
      { key: "bank_account_no", column: "AcNo", label: "Account No", mono: true, clean: (v) => String(v ?? "").replace(/\s/g, ""), check: (v) => (/^\d{6,17}$/.test(v) ? "" : "Enter a valid 6–17 digit account number") },
      { key: "ifsc_code", column: "Ifsc", label: "IFSC", mono: true, clean: (v) => String(v ?? "").replace(/\s/g, "").toUpperCase(), check: (v) => (/^[A-Z]{4}0[A-Z0-9]{6}$/.test(v) ? "" : "Enter a valid IFSC, e.g. HDFC0001234") },
    ],
  },
};

const held = (v) => String(v ?? "").trim() !== "";

/* The fields of `kind` ("demat" | "bank") a T009 row (or the same values by key) leaves empty: [{ key, label }]. */
export function missingFields(kind, row = {}) {
  return READINESS[kind].fields.filter((f) => !held(row[f.column]) && !held(row[f.key])).map(({ key, label }) => ({ key, label }));
}

/* "Demat ID, DP ID and BO ID" */
export const listOf = (fields) => {
  const names = fields.map((f) => f.label);
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] || "";
};

/* The refusal's message, for whoever reads only the text (the portal customer's screen, a log). */
export const missingMessage = (kind, missing) =>
  `${READINESS[kind].title} must be entered before ${READINESS[kind].before}: ${listOf(missing)} ${missing.length > 1 ? "are" : "is"} missing from the customer's record.`;

/*
 * The UTR No. of a receipt, by its UTR Type (human, 2026-11-11: "proper validation for the UTR
 * Number field ... based on valid banking UTR standards", at the screen and at the server).
 * Shared by the server (services/receipts.mjs, commands/collections.mjs) and Create Receipt
 * (pages/collections/CreateReceiptTab.jsx), so both refuse the same UTRs in the same words.
 *
 *   R  RTGS     22 characters: the remitting bank's 4-letter IFSC code, then 18 letters or
 *               digits (RBI's RTGS UTR, XXXXRCYYYYMMDDNNNNNNNN)
 *   N  NEFT     16 letters or digits (banks shape them differently: HDFC "N…", SBI "SBIN…")
 *   I  IMPS     12 digits (the RRN)
 *   C  Cheque   6 digits (the cheque number)
 *   others      6 to 22 letters or digits (fund transfer, ACH, other online, control bank)
 *
 * Letters and digits only, no spaces or symbols; typed in any case and kept in capitals. 22 is
 * also SAP's limit (ZFS_LAS_WEB_T007 UtrNo).
 */
export const UTR_RULES = {
  R: { pattern: /^[A-Z]{4}[A-Z0-9]{18}$/, rule: "22 letters or digits, starting with the bank's 4-letter code (e.g. HDFCR52026111100012345)" },
  N: { pattern: /^[A-Z0-9]{16}$/, rule: "16 letters or digits (e.g. N311261234567890)" },
  I: { pattern: /^\d{12}$/, rule: "12 digits, the IMPS reference number" },
  C: { pattern: /^\d{6}$/, rule: "6 digits, the cheque number" },
};
const OTHER = { pattern: /^[A-Z0-9]{6,22}$/, rule: "6 to 22 letters or digits" };
const NAMES = { R: "An RTGS", N: "A NEFT", I: "An IMPS", C: "A cheque" };

/* A UTR as it is kept: trimmed, in capitals. */
export const normalizeUtr = (v) => String(v ?? "").trim().toUpperCase();

/* Why a UTR No. is not one of its type, or "". `type` is the UTR Type code (R, N, C, ...). */
export function utrProblem(type, value) {
  const utr = normalizeUtr(value);
  if (!utr) return "UTR No. is required.";
  if (/[^A-Z0-9]/.test(utr)) return "UTR No. may have only letters and digits, no spaces or symbols.";
  const r = UTR_RULES[type] || OTHER;
  if (r.pattern.test(utr)) return "";
  return `${NAMES[type] || "This"} UTR No. must be ${r.rule}.`;
}

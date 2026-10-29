/*
 * The status codes of LAS's SAP tables (human, 2026-10-19: "this would be the status always"):
 * the sanction's ZFS_LAS_WEB_T001 and the drawdown's ZFS_LAS_WEB_T004 alike, data element
 * ZDE_LAS_STATUS. One list, for the server (what LAS writes and reads) and the screens (how a
 * code reads). Plain data, safe in both.
 */
export const LAS_STATUS = { pending: "01", approved: "02", rejected: "03", reversed: "04" };
export const LAS_STATUS_LABELS = { "01": "Pending", "02": "Approved", "03": "Rejected", "04": "Reversed" };
/* A code as it reads ("02" → "Approved"); an unknown code as it is. */
export const lasStatusLabel = (code) => LAS_STATUS_LABELS[String(code ?? "").trim()] || String(code ?? "");
/* How a status reads in a status pill or column (human, 2026-10-28): "Reversed" reads
   "Correction Required" there; the status itself, its tabs, filters and exports keep "Reversed". */
export const statusText = (status) => (status === "Reversed" ? "Correction Required" : status);

/* Presentation only: never use this value to build a SAP request or update a record. */
export function displayIdentifier(value) {
  if (typeof value !== "string") return value;
  return value.replace(/^0+(?=\d+(?:$|\s+[–—·-]\s|\s*\())/, "");
}

export function displayTitle(value) {
  if (typeof value !== "string") return value;
  return value.replace(
    /((?:Receipt|Facility|Transaction|Document|Application|Sanction|Drawdown|Allocation|Company)(?: Request ID| No\.?| Code)?\s+)(0+\d+)(?=$|[\s,·:])/gi,
    (_, label, code) => label + displayIdentifier(code),
  );
}

/*
 * An Application ID as the screens show it (human, 2026-11-04): only the application's own
 * number. The workspace keys an SAP application `${companyCode}/${SrNo}` ("9990/0000100078");
 * the company code has its own field, so it is dropped here, and the number shown without its
 * ALPHA zeros. Any other id ("P2026-001") is left as it is. Presentation only.
 */
export function applicationId(value) {
  if (value === null || value === undefined) return value;
  const s = String(value).trim();
  const m = /^[A-Z0-9]{4}\/(\d+)$/i.exec(s);
  return m ? m[1].replace(/^0+(?=\d)/, "") : s;
}

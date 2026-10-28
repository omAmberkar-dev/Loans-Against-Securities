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

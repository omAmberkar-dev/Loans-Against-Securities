/*
 * The tree's grouping (Table.jsx `tree`, tables/tree.jsx; human, 2026-11-12), without JSX so the
 * server-free tests can import it.
 */
import { alphaOut } from "../utils/sapNumber.js";

/* The rows in groups, in the order the list already has (its sort): a group sits where its first
   row falls, its rows in their own order. */
export function treeGroups(rows, of) {
  const byKey = new Map();
  for (const r of rows) {
    const key = String(of(r) ?? "");
    if (!byKey.has(key)) byKey.set(key, { key, rows: [] });
    byKey.get(key).rows.push(r);
  }
  return [...byKey.values()];
}

/* A drawdown's key (human, 2026-11-13: each Drawdown its own parent): its company code, its
   sanction and its disbursement (TRM deal) number, each without SAP's ALPHA zeros, so the lines of
   two drawdowns never share a parent, even one number under two sanctions or company codes. A
   line without a disbursement number is keyed by its sanction alone ("no drawdown" under it). */
export const drawdownKey = (companyCode, sanctionNo, disbursementNo) =>
  `${sanctionKey(companyCode, sanctionNo)}|${alphaOut(String(disbursementNo ?? "").trim())}`;

/* A sanction's key: its company code and number without SAP's ALPHA zeros; none is "". */
export const sanctionKey = (companyCode, sanctionNo) => {
  const no = alphaOut(String(sanctionNo ?? "").trim());
  return no ? `${String(companyCode ?? "").trim()}|${no}` : `${String(companyCode ?? "").trim()}|`;
};

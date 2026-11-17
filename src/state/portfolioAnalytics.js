/*
 * Overview analytics, worked out from the workspace LAS already holds (no extra SAP read):
 *
 *   borrowerConcentration   active loans' outstanding principal (T004 deal less the principal
 *                           T008 shows repaid) by the customer of the loan's sanction, largest first
 *   collateralConcentration the collateral lines of sanctioned facilities (T003) by security,
 *                           largest value first
 *   ageingByProduct         the DPD report's rows (T008 dues as of a key date) by the product of
 *                           their drawdown (T004 ProductType) and asset-classification bucket
 *
 * Pure functions: the screens (pages/overview/OverviewAnalytics.jsx) only draw what these return.
 */
const text = (v) => String(v ?? "").trim();
const unpadded = (v) => text(v).replace(/^0+(?=\d)/, "");
const rupees = (v) => Math.round((Number(v) || 0) * 100) / 100;

/* Group `entries` ({ key, name, value }) by key, add the values, largest first, `limit` of them,
   each with its share of the whole (not of the top `limit`: a concentration is of the book). */
function rank(entries, limit) {
  const by = new Map();
  for (const { key, name, value } of entries) {
    if (!(value > 0)) continue;
    const row = by.get(key) ?? { key, name, value: 0 };
    row.value += value;
    by.set(key, row);
  }
  const all = [...by.values()].sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
  const total = all.reduce((s, r) => s + r.value, 0);
  return {
    total: rupees(total),
    others: rupees(all.slice(limit).reduce((s, r) => s + r.value, 0)),
    rows: all.slice(0, limit).map((r) => ({ ...r, value: rupees(r.value), share: total ? r.value / total : 0 })),
  };
}

export function borrowerConcentration(loans, proposals, nameOf, limit = 10) {
  const customerOfLoan = new Map(proposals.map((p) => [p.id, p.customerId || p.partner]));
  return rank(
    loans
      .filter((l) => l.status === "Active")
      .map((l) => {
        const key = customerOfLoan.get(l.proposalId) || "";
        return { key, name: nameOf(key) || key || "Unknown", value: Number(l.principal) || 0 };
      }),
    limit,
  );
}

export function collateralConcentration(proposals, limit = 10) {
  return rank(
    proposals
      .filter((p) => p.agreement)
      .flatMap((p) => p.collateralLines || [])
      .map((l) => ({ key: l.securityClass || l.isin || l.name, name: l.name || l.securityClass, value: Number(l.value) || 0 })),
    limit,
  );
}

/*
 * `rows`: the DPD report's rows; `analysis.byClass` supplies the buckets in the policy's order.
 * `productOf(disbursementNo)` names the product of a disbursement ("" when LAS does not hold it).
 * Returns { columns, products: [{ name, cells: [outstanding per bucket], total }], totals }.
 */
export function ageingByProduct(rows, byClass, productOf) {
  const columns = byClass.map((b) => b.classification || "Unclassified");
  const index = new Map(byClass.map((b, i) => [b.classification, i]));
  const products = new Map();
  for (const r of rows) {
    const name = productOf(unpadded(r.disbursementNo)) || "Other";
    const row = products.get(name) ?? { name, cells: columns.map(() => 0), total: 0 };
    const i = index.get(r.classification ?? "") ?? columns.length - 1;
    const v = Number(r.principal) || 0;
    row.cells[i] = rupees(row.cells[i] + v);
    row.total = rupees(row.total + v);
    products.set(name, row);
  }
  const list = [...products.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { columns, products: list, totals: columns.map((_, i) => rupees(list.reduce((s, p) => s + p.cells[i], 0))) };
}

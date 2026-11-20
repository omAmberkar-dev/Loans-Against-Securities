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

/* Facilities whose collateral is held: sanctioned (SAP Status 02), and not yet Closed (stage 90). */
const holdsCollateral = (p) => p.agreement && p.stage !== 90;

/* The collateral value pledged with us: every collateral line of those facilities, at the value SAP
   holds on the line (quantity × unit value). `lines` counts the securities, `facilities` the facilities. */
export function pledgedCollateral(proposals) {
  const held = proposals.filter(holdsCollateral);
  const lines = held.flatMap((p) => p.collateralLines || []);
  return {
    value: rupees(lines.reduce((s, l) => s + (Number(l.value) || 0), 0)),
    lines: lines.length,
    facilities: held.filter((p) => (p.collateralLines || []).length).length,
  };
}

export function collateralConcentration(proposals, limit = 10) {
  return rank(
    proposals
      .filter(holdsCollateral)
      .flatMap((p) => p.collateralLines || [])
      .map((l) => ({ key: l.securityClass || l.isin || l.name, name: l.name || l.securityClass, value: Number(l.value) || 0 })),
    limit,
  );
}

/* The column the unapproved drawdowns go in: money asked for, not yet lent, so no days past due. */
export const PENDING_COLUMN = "Pending approval";

/* The drawdowns awaiting approval (LAS's Pending), as { name, value } by product, for ageingByProduct. */
export function pendingDrawdowns(requests, labelOfCode) {
  return requests
    .filter((q) => q.type === "Drawdown" && q.status === "Pending" && Number(q.amount) > 0)
    .map((q) => ({ name: labelOfCode(text(q.terms?.productType)), value: Number(q.amount) }));
}

/*
 * `rows`: the DPD report's rows; `analysis.byClass` supplies the buckets in the policy's order.
 * `productOf(disbursementNo, row)` names the product of a disbursement ("" when LAS cannot tell).
 * `pending`: [{ name, value }] unapproved drawdowns by product; when given, they are a last column of
 * their own (PENDING_COLUMN), never mixed into an ageing bucket, and count in the totals.
 * Returns { columns, products: [{ name, cells: [outstanding per column], total }], totals }.
 */
export function ageingByProduct(rows, byClass, productOf, pending = []) {
  const columns = byClass.map((b) => b.classification || "Unclassified");
  const index = new Map(byClass.map((b, i) => [b.classification, i]));
  const products = new Map();
  for (const r of rows) {
    const name = productOf(unpadded(r.disbursementNo), r) || "Unknown product";
    const row = products.get(name) ?? { name, cells: columns.map(() => 0), total: 0 };
    const i = index.get(r.classification ?? "") ?? columns.length - 1;
    const v = Number(r.principal) || 0;
    row.cells[i] = rupees(row.cells[i] + v);
    row.total = rupees(row.total + v);
    products.set(name, row);
  }
  if (pending.length) {
    columns.push(PENDING_COLUMN);
    for (const row of products.values()) row.cells.push(0);
    for (const { name, value } of pending) {
      const row = products.get(name) ?? { name, cells: columns.map(() => 0), total: 0 };
      const last = columns.length - 1;
      row.cells[last] = rupees(row.cells[last] + value);
      row.total = rupees(row.total + value);
      products.set(name, row);
    }
  }
  const list = [...products.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name));
  return { columns, products: list, totals: columns.map((_, i) => rupees(list.reduce((s, p) => s + p.cells[i], 0))) };
}

/*
 * Which product each disbursement is, from the drawdown requests: by its TRM deal number, and,
 * when no drawdown holds that deal, by the sanction's drawdowns when they all share one product.
 * `labelOfCode(productType)` names a TRM product type; the caller decides what a blank or an
 * unknown code reads as. Returns `productOf(dealNo, row)`, "" when it cannot tell.
 */
export function drawdownProducts(requests, labelOfCode) {
  const byDeal = new Map(),
    bySanction = new Map();
  for (const q of requests) {
    if (q.type !== "Drawdown" || !q.sapInstrument?.number) continue;
    const label = labelOfCode(text(q.terms?.productType));
    byDeal.set(unpadded(q.sapInstrument.number), label);
    const sanction = unpadded(q.sanctionNo);
    if (sanction) bySanction.set(sanction, bySanction.has(sanction) && bySanction.get(sanction) !== label ? "" : label);
  }
  return (deal, row) => byDeal.get(unpadded(deal)) || bySanction.get(unpadded(row?.sanctionNo)) || "";
}

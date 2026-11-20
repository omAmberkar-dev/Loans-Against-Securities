import test from "node:test";
import assert from "node:assert/strict";
import { ageingByProduct, borrowerConcentration, collateralConcentration, drawdownProducts, pendingDrawdowns, PENDING_COLUMN, pledgedCollateral } from "../src/state/portfolioAnalytics.js";

test("borrower concentration ranks active loans' principal by customer and keeps the top N", () => {
  const proposals = [
    { id: "P1", customerId: "C1" },
    { id: "P2", customerId: "C2" },
    { id: "P3", customerId: "C1" },
  ];
  const loans = [
    { proposalId: "P1", principal: 100, status: "Active" },
    { proposalId: "P2", principal: 250, status: "Active" },
    { proposalId: "P3", principal: 50, status: "Active" },
    { proposalId: "P2", principal: 999, status: "Closed" },
  ];
  const r = borrowerConcentration(loans, proposals, (id) => ({ C1: "Alpha", C2: "Beta" })[id], 1);
  assert.equal(r.total, 400);
  assert.deepEqual(r.rows.map((x) => [x.name, x.value]), [["Beta", 250]]);
  assert.equal(r.others, 150);
  assert.equal(r.rows[0].share, 250 / 400);
});

test("collateral concentration counts only sanctioned facilities and sums a security across them", () => {
  const line = (securityClass, name, value) => ({ securityClass, name, value });
  const proposals = [
    { agreement: true, collateralLines: [line("S1", "TCS", 100), line("S2", "ITC", 40)] },
    { agreement: true, collateralLines: [line("S1", "TCS", 60)] },
    { agreement: false, collateralLines: [line("S3", "Pending", 1e6)] },
  ];
  const r = collateralConcentration(proposals);
  assert.deepEqual(r.rows.map((x) => [x.name, x.value]), [["TCS", 160], ["ITC", 40]]);
  assert.equal(r.total, 200);
});

test("ageing by product puts each disbursement's outstanding principal in its bucket", () => {
  const byClass = [{ classification: "Standard" }, { classification: "SMA-1" }, { classification: "NPA" }];
  const rows = [
    { disbursementNo: "0000000011", classification: "Standard", principal: 100 },
    { disbursementNo: "12", classification: "NPA", principal: 30 },
    { disbursementNo: "13", classification: "Standard", principal: 5 },
  ];
  const r = ageingByProduct(rows, byClass, (no) => (no === "11" || no === "12" ? "Term Loan" : ""));
  assert.deepEqual(r.columns, ["Standard", "SMA-1", "NPA"]);
  assert.deepEqual(r.products[0], { name: "Term Loan", cells: [100, 0, 30], total: 130 });
  assert.equal(r.products[1].name, "Unknown product");
  assert.deepEqual(r.totals, [105, 0, 30]);
});

import { donutLayout } from "../src/state/donutLayout.js";

/* The skewed book from the Overview: two securities hold 99%, four tiny slices bunch at 12 o'clock. */
test("donut labels are balanced across both sides and never overlap, even for a skewed book", () => {
  const rows = [77, 22, 0.3, 0.2, 0.2, 0.3].map((v, i) => ({ key: "S" + i, name: "S" + i, value: v * 1e5 }));
  const total = rows.reduce((s, r) => s + r.value, 0);
  const cfg = { cy: 225, radius: 100, elbow: 22, height: 440, minGap: 36 };
  const slices = donutLayout(rows, total, cfg);
  const left = slices.filter((x) => x.side < 0),
    right = slices.filter((x) => x.side > 0);
  assert.ok(Math.abs(left.length - right.length) <= 1, `sides ${left.length}/${right.length}`);
  for (const side of [left, right]) {
    const ys = side.map((x) => x.y).sort((a, b) => a - b);
    for (let k = 1; k < ys.length; k++) assert.ok(ys[k] - ys[k - 1] >= cfg.minGap - 1e-6, "labels overlap");
    assert.ok(ys.every((y) => y >= 20 && y <= cfg.height - 20), "label outside the chart");
  }
});

test("donut layout keeps a lower-half slice on its own side", () => {
  const rows = [50, 50].map((v, i) => ({ key: "S" + i, name: "S" + i, value: v }));
  const [a, b] = donutLayout(rows, 100, { cy: 225, radius: 100, elbow: 22, height: 440, minGap: 36 });
  assert.equal(a.side, 1);
  assert.equal(b.side, -1);
});

test("pledged collateral sums the held facilities' lines, leaving out unsanctioned and closed ones", () => {
  const line = (value) => ({ value });
  const r = pledgedCollateral([
    { agreement: true, stage: 80, collateralLines: [line(100), line(50)] },
    { agreement: true, stage: 85, collateralLines: [line(25)] },
    { agreement: true, stage: 90, collateralLines: [line(1e6)] },
    { agreement: false, stage: 10, collateralLines: [line(1e6)] },
  ]);
  assert.deepEqual(r, { value: 175, lines: 3, facilities: 2 });
});

test("a disbursement's product comes from its drawdown, then from its sanction's drawdowns when they agree", () => {
  const label = (code) => ({ "23A": "Term Loan", "23E": "Credit Line" })[code] || `Product type ${code}`;
  const requests = [
    { type: "Drawdown", sapInstrument: { number: "0000000011" }, sanctionNo: "100", terms: { productType: "23E" } },
    { type: "Drawdown", sapInstrument: { number: "12" }, sanctionNo: "100", terms: { productType: "23E" } },
    { type: "Drawdown", sapInstrument: { number: "21" }, sanctionNo: "200", terms: { productType: "23A" } },
    { type: "Drawdown", sapInstrument: { number: "22" }, sanctionNo: "200", terms: { productType: "23Z" } },
    { type: "Drawdown", sanctionNo: "300", terms: { productType: "23A" } }, // no deal yet: not a disbursement
  ];
  const productOf = drawdownProducts(requests, label);
  assert.equal(productOf("11", {}), "Credit Line");
  assert.equal(productOf("99", { sanctionNo: "0000100" }), "Credit Line"); // the sanction's drawdowns agree
  assert.equal(productOf("98", { sanctionNo: "200" }), ""); // they differ: cannot tell
  assert.equal(productOf("22", {}), "Product type 23Z");
  assert.equal(productOf("97", { sanctionNo: "300" }), "");
});

test("unapproved drawdowns are a column of their own, counted in the totals, never in an ageing bucket", () => {
  const byClass = [{ classification: "Standard" }, { classification: "NPA" }];
  const rows = [{ disbursementNo: "11", classification: "Standard", principal: 100 }];
  const productOf = () => "Term Loan";
  const requests = [
    { type: "Drawdown", status: "Pending", amount: 40, terms: { productType: "23E" } },
    { type: "Drawdown", status: "Pending", amount: 10, terms: { productType: "23A" } },
    { type: "Drawdown", status: "Approved", amount: 999, terms: { productType: "23A" } },
    { type: "Drawdown", status: "Rejected", amount: 999, terms: { productType: "23A" } },
  ];
  const label = (code) => ({ "23A": "Term Loan", "23E": "Credit Line" })[code];
  const pending = pendingDrawdowns(requests, label);
  assert.deepEqual(pending, [{ name: "Credit Line", value: 40 }, { name: "Term Loan", value: 10 }]);
  const off = ageingByProduct(rows, byClass, productOf);
  assert.deepEqual(off.columns, ["Standard", "NPA"]);
  const on = ageingByProduct(rows, byClass, productOf, pending);
  assert.deepEqual(on.columns, ["Standard", "NPA", PENDING_COLUMN]);
  assert.deepEqual(on.products.map((p) => [p.name, p.cells, p.total]), [
    ["Term Loan", [100, 0, 10], 110],
    ["Credit Line", [0, 0, 40], 40],
  ]);
  assert.deepEqual(on.totals, [100, 0, 50]);
});

import test from "node:test";
import assert from "node:assert/strict";
import { coverPatch, coverQuantity, coverValue, priceOutdated } from "../src/forms/collateralCover.js";
import { lineValue, maxLoanAmount } from "../src/utils/amount.js";

/*
 * A shortfall's collateral line (Limit Monitoring's Add Collateral; human, 2026-11-12):
 * required value = shortfall ÷ (LTV ÷ 100), quantity = ceil(required value ÷ live price), and
 * the line's max loan never below the shortfall.
 */
const brings = (q, price, ltv) => maxLoanAmount(lineValue(Number(q), price), ltv);

test("the required value is the shortfall at the security's LTV, not 2 × it", () => {
  assert.equal(coverValue(1525, 50), 3050);
  assert.equal(coverValue(1525, 40), 3812.5);
  assert.equal(coverValue(1000, 30), 3333.34); // up to the paisa
  assert.equal(coverValue(1000, 0), null);
  assert.equal(coverValue(0, 50), null);
});

test("the quantity is the required value ÷ the live price, rounded up, and covers the shortfall", () => {
  // 1,525 at 50% needs 3,050; at 1,335.90 a share that is 2.28… → 3 shares.
  assert.equal(coverQuantity(1525, 1335.9, 50, "23C"), "3");
  assert.ok(brings(3, 1335.9, 50) >= 1525);
  // At 40% the same shortfall needs 3,812.50 → 2.85… → 3 shares.
  assert.equal(coverQuantity(1525, 1335.9, 40, "23C"), "3");
  // An exact fit is not raised: 1,000 at 50% at ₹100 → 20 shares, max loan exactly 1,000.
  assert.equal(coverQuantity(1000, 100, 50, "23C"), "20");
  assert.equal(brings(20, 100, 50), 1000);
  // A fund's units to 3 decimals, rounded up: 1,000 at 30% at ₹97.13 → 34.318… → 34.319 units.
  const q = coverQuantity(1000, 97.13, 30, "23B");
  assert.equal(q, "34.319");
  assert.ok(brings(q, 97.13, 30) >= 1000);
});

test("the quantity never falls short once the line's figures are rounded to the paisa", () => {
  for (const [s, p, ltv, type] of [
    [1525, 1335.9, 50, "23C"],
    [99999.99, 3.07, 65, "23C"],
    [12345.67, 12.34, 33.33, "23B"],
    [1, 0.01, 1, "23B"],
    [740325, 2915.45, 45, "23C"],
  ]) {
    const q = coverQuantity(s, p, ltv, type);
    assert.ok(q !== "" && brings(q, p, ltv) >= s, `${s} at ${ltv}% at ${p}: ${q}`);
  }
});

test("no quantity without a shortfall, a price above 0 or an LTV above 0", () => {
  assert.equal(coverQuantity(1525, 0, 50, "23C"), "");
  assert.equal(coverQuantity(1525, null, 50, "23C"), "");
  assert.equal(coverQuantity(1525, 100, null, "23C"), "");
  assert.equal(coverQuantity(1525, 100, 0, "23C"), "");
  assert.equal(coverQuantity(0, 100, 50, "23C"), "");
});

test("a price is outdated when a whole weekday passed after its trading day, or it is undated", () => {
  // Thursday 12-11-2026: Wednesday's or today's price is current, Tuesday's is not.
  assert.equal(priceOutdated({ valuationDate: "2026-11-12" }, "2026-11-12"), false);
  assert.equal(priceOutdated({ valuationDate: "2026-11-11" }, "2026-11-12"), false);
  assert.equal(priceOutdated({ valuationDate: "2026-11-10" }, "2026-11-12"), true);
  // Monday 16-11-2026: Friday's price is the latest trading day's over the weekend.
  assert.equal(priceOutdated({ valuationDate: "2026-11-13" }, "2026-11-16"), false);
  assert.equal(priceOutdated({ valuationDate: "2026-11-12" }, "2026-11-16"), true);
  // FSDB's IST time stands in for a missing valuation date; nothing at all is outdated.
  assert.equal(priceOutdated({ timeIst: "2026-11-11 15:25:00" }, "2026-11-12"), false);
  assert.equal(priceOutdated({}, "2026-11-12"), true);
});

test("a shortfall line's quantity follows its price, and a typed quantity is the maker's", () => {
  const today = "2026-11-12";
  const ok = { for: "S1", status: "ok", price: 1335.9, valuationDate: today };
  const line = { shortfall: 1525, productType: "23C", securityId: "S1", quantity: "", rate: ok };
  assert.deepEqual(coverPatch(line, 50, today), { quantity: "3", autoQuantity: "3" });
  // Already worked out: nothing to change.
  assert.equal(coverPatch({ ...line, quantity: "3", autoQuantity: "3" }, 50, today), null);
  // A refreshed price works it out again; a price still being refreshed keeps it.
  assert.deepEqual(coverPatch({ ...line, quantity: "3", autoQuantity: "3", rate: { ...ok, price: 500 } }, 50, today), { quantity: "7", autoQuantity: "7" });
  assert.equal(coverPatch({ ...line, quantity: "3", autoQuantity: "3", rate: { ...ok, status: "loading" } }, 50, today), null);
  // Another security (its price not read yet), no LTV, no price, an outdated price: emptied.
  for (const changed of [
    { securityId: "S2" },
    { rate: { for: "S1", status: "error", error: "FSDB down" } },
    { rate: { ...ok, valuationDate: "2026-11-09" } },
  ])
    assert.deepEqual(coverPatch({ ...line, quantity: "3", autoQuantity: "3", ...changed }, 50, today), { quantity: "", autoQuantity: "" });
  assert.deepEqual(coverPatch({ ...line, quantity: "3", autoQuantity: "3" }, null, today), { quantity: "", autoQuantity: "" });
  // A quantity the maker typed is never replaced.
  assert.equal(coverPatch({ ...line, quantity: "10", autoQuantity: "3" }, 50, today), null);
  assert.equal(coverPatch({ ...line, quantity: "10" }, 50, today), null);
  // Not a shortfall line: left alone.
  assert.equal(coverPatch({ ...line, shortfall: 0 }, 50, today), null);
});

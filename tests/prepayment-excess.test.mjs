import test from "node:test";
import assert from "node:assert/strict";
import { receiptsOf, todayIndia } from "../server/integrations/sap/prepayment.mjs";

/*
 * A receipt's Balance Amount on the Prepayment screen (human, 2026-11-05): approved receipts
 * only; what SAP's allocation would take first for the dues on or before the Prepayment Date is
 * kept; only the excess can prepay. Amounts: receipts in rupees as LAS holds them, results in
 * paise as the prepayment rules take them.
 */
const AS_OF = "2026-11-05";
const receipt = (srNo, amount, over = {}) => ({
  id: `1000/${srNo}`,
  srNo,
  companyCode: "1000",
  customerCode: "700000606",
  sanctionNo: "100438",
  disbursementNo: "",
  date: "2026-10-20",
  amount,
  balance: 0, // T007 ZbAmt: initial while never allocated
  status: "Approved",
  ...over,
});
const due = (id, payDate, remaining, over = {}) => ({
  id,
  companyCode: "1000",
  sanctionNo: "100438",
  customer: "700000606",
  disbursementNo: "160496",
  disbursementDate: "2026-09-01",
  payDate,
  priority: 2,
  sequence: id,
  remaining,
  advance: 0,
  ...over,
});
const DUES = [due("1", "2026-11-01", 1000), due("2", "2026-12-01", 5000)];
const of = (receipts, dues = DUES, asOf = AS_OF) =>
  receiptsOf({ receipts }, "1000", dues, asOf).map((r) => [r.srNo, r.held / 100, r.dues / 100, r.remaining / 100]);

test("partial payment: a receipt smaller than the dues due is all kept for them, nothing to prepay", () => {
  assert.deepEqual(of([receipt("1", 600)]), [["1", 600, 600, 0]]);
});

test("exact payment: a receipt equal to the dues due leaves nothing to prepay", () => {
  assert.deepEqual(of([receipt("1", 1000)]), [["1", 1000, 1000, 0]]);
});

test("excess receipt: what is left after the dues due is the Balance Amount; later dues are not kept for", () => {
  assert.deepEqual(of([receipt("1", 1500)]), [["1", 1500, 1000, 500]]);
  // The 01-12 due is after the Prepayment Date: not kept for. As of 01-12 it is.
  assert.deepEqual(of([receipt("1", 7000)], DUES, "2026-12-01"), [["1", 7000, 6000, 1000]]);
});

test("no double counting: two receipts share a due, the older pays first, the second only what is left", () => {
  assert.deepEqual(of([receipt("2", 1500, { date: "2026-10-21" }), receipt("1", 600)]), [
    ["1", 600, 600, 0],
    ["2", 1500, 400, 1100],
  ]);
});

test("already allocated: an Allocated receipt (ZaFull) is not listed; one SAP part-allocated offers its ZbAmt less the dues", () => {
  assert.deepEqual(of([receipt("1", 5000, { status: "Allocated", balance: 0 })]), []);
  // Allocated earlier, 1,200 left on it (ZbAmt); the 01-11 due fell due since: 1,000 kept for it.
  assert.deepEqual(of([receipt("1", 5000, { balance: 1200 })]), [["1", 1200, 1000, 200]]);
});

test("only approved receipts: pending, rejected and reversed ones are never offered", () => {
  assert.deepEqual(
    of(["Pending", "Rejected", "Reversed"].map((status, i) => receipt(String(i + 1), 9000, { status }))),
    [],
  );
});

test("an advance already held on a paid due pays the open due first, so less of the receipt is kept", () => {
  const dues = [due("0", "2026-10-01", 0, { advance: 300 }), ...DUES];
  assert.deepEqual(of([receipt("1", 1500)], dues), [["1", 1500, 700, 800]]);
});

test("another company code's or customer's dues are not kept for", () => {
  const dues = [due("9", "2026-11-01", 1000, { customer: "700000999", sanctionNo: "999999" }), due("8", "2026-11-01", 1000, { companyCode: "2000" })];
  assert.deepEqual(of([receipt("1", 1500)], dues), [["1", 1500, 0, 1500]]);
});

test("today in India is the default Prepayment Date", () => {
  // 20:00 UTC on 4 Nov is 01:30 on 5 Nov in India.
  assert.equal(todayIndia(Date.parse("2026-11-04T20:00:00Z")), "2026-11-05");
});

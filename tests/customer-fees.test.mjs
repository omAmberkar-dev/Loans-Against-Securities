import assert from "node:assert/strict";
import test from "node:test";
import "../server/integrations/customer-journey.mjs"; // loads the SAP modules in the order the app does (a lone import of sap/allocation.mjs trips a circular import)
import { feeOf, readCustomerFees, taxOfFee } from "../server/integrations/customer-fees.mjs";

const types = new Map([["ZF01", { name: "Processing Fee", category: "FEE" }]]);
const row = (over = {}) => ({ BelongsTo: "SANCTION", SrNo: "0000000007", FlowType: "ZF01", Amount: "5000.00", Currency: "INR", FeesDate: "2026-11-01", TransactionNo: "", ...over });
const loans = { proposals: [{ sapSrNo: "7" }], requests: [{ sapSrNo: "0000000009" }], invoices: [] };

test("a pending fee is named by SAP's flow type, carries its amount and says tax is not yet known", () => {
  const f = feeOf(row(), { types });
  assert.equal(f.description, "Processing Fee");
  assert.equal(f.amount, 5000);
  assert.equal(f.status, "pending");
  assert.equal(f.tax, null);
  assert.equal(f.total, null);
});

test("a posted fee takes the GST SAP charged on its deal and flow type, and totals it", () => {
  const groups = [{ rows: [{ kind: "Fee", flowType: "ZF01", disbursementNo: "55", cgst: 450, sgst: 450, igst: 0 }, { kind: "Fee", flowType: "ZF02", disbursementNo: "55", cgst: 9, sgst: 9, igst: 0 }] }];
  const f = feeOf(row({ BelongsTo: "DRAWDOWN", TransactionNo: "0000000055" }), { types, groups });
  assert.equal(f.status, "posted");
  assert.deepEqual(f.tax, { cgst: 450, sgst: 450, igst: 0, total: 900 });
  assert.equal(f.total, 5900);
});

test("only the customer's own sanction and drawdown numbers, of the matching kind, are returned", async () => {
  const rows = [row(), row({ SrNo: "8" }), row({ BelongsTo: "DRAWDOWN", SrNo: "9" }), row({ BelongsTo: "DRAWDOWN", SrNo: "7" })];
  const fees = await readCustomerFees(loans, { readFees: async () => rows, readTypes: async () => types });
  assert.equal(fees.available, true);
  assert.equal(fees.of("sanction", "7").length, 1);
  assert.equal(fees.of("drawdown", "9").length, 1);
  assert.equal(fees.of("drawdown", "7").length, 0);
  assert.equal(fees.of("sanction", "8").length, 0);
});

test("a failed read marks fees unavailable instead of inventing a list", async () => {
  const fees = await readCustomerFees(loans, { readFees: async () => { throw new Error("SAP down"); } });
  assert.equal(fees.available, false);
  assert.deepEqual(fees.of("sanction", "7"), []);
});

test("taxOfFee is null for a fee that is not posted", () => {
  assert.equal(taxOfFee({ posted: false, dealNo: "" }, []), null);
});

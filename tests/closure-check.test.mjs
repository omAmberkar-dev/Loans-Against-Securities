import test from "node:test";
import assert from "node:assert/strict";
import { closureCheck } from "../server/services/closure-check.mjs";

/*
 * The dues check behind Loan Closure (human, 2026-11-17): what is unpaid and due, what is still
 * ahead, and the excess the customer holds, from T008 flows and T007 receipts as the workspace maps them.
 */
const P = { id: "9990/42", companyCode: "9990", sanctionNo: "0000100440" };
const flow = (over) => ({ companyCode: "9990", sanctionNo: "100440", disbursementNo: "70000014", flowType: "1200", flowAmount: 1000, remaining: 0, dueDate: "2026-10-01", payDate: "2026-10-01", ...over });
const receipt = (over) => ({ companyCode: "9990", srNo: "1", remaining: 0, sanctionNo: "", disbursementNo: "", ...over });
const run = (over) => closureCheck({ proposal: P, deals: ["0070000014"], today: "2026-11-17", categoryOf: (t) => (t === "1000" ? "10" : ""), ...over });

test("a paid-up facility has no dues, no excess and nothing ahead", () => {
  const c = run({ dues: [flow({ remaining: 0 }), flow({ flowType: "1110", remaining: 0 })], receipts: [] });
  assert.deepEqual(c, { dues: 0, principal: 0, excess: 0, futureFlows: false, futureAmount: 0, openFlows: 0, asOf: "2026-11-17" });
});

test("unpaid flows due today or before are dues, of every type; those ahead are only flagged", () => {
  const c = run({
    dues: [
      flow({ flowType: "1110", remaining: 500.5 }),
      flow({ flowType: "1200", remaining: 20.25, dueDate: "2026-11-17" }),
      flow({ flowType: "1901", remaining: 10, dueDate: "2026-12-01", payDate: "2026-12-01" }),
    ],
  });
  assert.equal(c.dues, 520.75);
  assert.equal(c.futureFlows, true);
  assert.equal(c.futureAmount, 10);
  assert.equal(c.openFlows, 3);
});

test("a disbursement flow (category 10) is never a due, and another facility's flows are ignored", () => {
  const c = run({
    dues: [
      flow({ flowType: "1000", remaining: 99999 }),
      flow({ sanctionNo: "555", disbursementNo: "70000099", remaining: 300 }),
      flow({ companyCode: "1000", remaining: 300 }),
    ],
  });
  assert.equal(c.dues, 0);
  assert.equal(c.openFlows, 0);
});

test("a flow is the facility's by its sanction or by one of its TRM deals; a flow with no date is due", () => {
  const byDeal = run({ dues: [flow({ sanctionNo: "", disbursementNo: "70000014", remaining: 40 })] });
  assert.equal(byDeal.dues, 40);
  const undated = run({ dues: [flow({ remaining: 5, dueDate: "", payDate: "" })] });
  assert.equal(undated.dues, 5);
});

test("the excess is the receipts held on the facility's deals or sanction, never a customer-level receipt", () => {
  const c = run({
    dues: [],
    receipts: [
      receipt({ srNo: "1", disbursementNo: "70000014", remaining: 100 }),
      receipt({ srNo: "2", sanctionNo: "0000100440", remaining: 50.5 }),
      receipt({ srNo: "3", remaining: 999 }),
      receipt({ srNo: "4", sanctionNo: "777", remaining: 999 }),
      receipt({ srNo: "5", disbursementNo: "70000099", remaining: 999 }),
      receipt({ srNo: "6", companyCode: "1000", disbursementNo: "70000014", remaining: 999 }),
      receipt({ srNo: "7", disbursementNo: "70000014", remaining: 0 }),
    ],
  });
  assert.equal(c.excess, 150.5);
});

test("money is summed in paise: no floating-point drift", () => {
  const c = run({ dues: [flow({ remaining: 0.1 }), flow({ remaining: 0.2 })] });
  assert.equal(c.dues, 0.3);
});

test("principal still owed is reported even when SAP holds no flows for the deals (no flows is not paid)", () => {
  const c = run({ dues: [], loans: [{ principal: 100000 }, { principal: 40000 }, { principal: 5000 }] });
  assert.equal(c.principal, 145000);
  assert.equal(c.dues, 0);
  assert.equal(c.openFlows, 0);
  assert.equal(run({ dues: [], loans: [{ principal: 0 }] }).principal, 0);
});

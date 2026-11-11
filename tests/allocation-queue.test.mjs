import test from "node:test";
import assert from "node:assert/strict";
import { basisOf, blockReason, eligibleDues, previewAllocation, queueFor } from "../server/services/allocation-queue.mjs";

/* The workbook "D3 _ LAS Collection Allocation.xlsx" (human, 2026-10-15), Flows sheet F001–F018,
   in rupees. SAP's action pays in this order (ZBP_FS_LAS_WEB_T007 lcl_allocation_queue, the
   same five examples in its ABAP Unit); LAS only shows it. */
const F = (id, disbursementNo, flowType, payDate, amount, customer, sanctionNo, disbursementDate, priority) => ({
  id, companyCode: "9990", disbursementNo, flowType, flowName: flowType, payDate, dueDate: payDate,
  amount, allocated: 0, remaining: amount, customer, sanctionNo, disbursementDate, priority, sequence: id.slice(1),
});
const FLOWS = [
  F("F001", "70000021", "1200", "2026-07-15", 20000, "700000012", "10000010", "2026-04-01", 2),
  F("F002", "70000021", "1120", "2026-07-15", 40000, "700000012", "10000010", "2026-04-01", 4),
  F("F003", "70000021", "1200", "2026-08-15", 20000, "700000012", "10000010", "2026-04-01", 2),
  F("F004", "70000022", "1200", "2026-07-14", 25000, "700000012", "10000010", "2026-05-15", 2),
  F("F005", "70000022", "1200", "2026-08-14", 25000, "700000012", "10000010", "2026-05-15", 2),
  F("F006", "70000022", "1120", "2026-08-14", 30000, "700000012", "10000010", "2026-05-15", 4),
  F("F007", "70000026", "1200", "2026-09-10", 8000, "700000012", "10000011", "2026-06-10", 2),
  F("F008", "70000026", "1120", "2026-09-10", 15000, "700000012", "10000011", "2026-06-10", 4),
  F("F009", "70000023", "1200", "2026-09-01", 60000, "700000013", "10000012", "2026-03-01", 2),
  F("F010", "70000023", "1120", "2026-09-01", 50000, "700000013", "10000012", "2026-03-01", 4),
  F("F011", "70000024", "1200", "2026-08-20", 70000, "700000013", "10000013", "2026-04-20", 2),
  F("F012", "70000024", "1901", "2026-08-25", 2360, "700000013", "10000013", "2026-04-20", 1),
  F("F013", "70000027", "1200", "2026-09-05", 25000, "700000013", "10000013", "2026-07-05", 2),
  F("F014", "70000025", "1200", "2026-08-01", 45000, "700000014", "10000014", "2026-02-01", 2),
  F("F015", "70000025", "1901", "2026-08-05", 1180, "700000014", "10000014", "2026-02-01", 1),
  F("F016", "70000025", "1200", "2026-09-01", 45000, "700000014", "10000014", "2026-02-01", 2),
  F("F017", "70000028", "1200", "2026-09-01", 10000, "700000014", "10000014", "2026-06-01", 2),
  F("F018", "70000028", "1120", "2026-09-01", 20000, "700000014", "10000014", "2026-06-01", 4),
];
const receipt = (o) => ({ companyCode: "9990", date: "2026-10-15", sanctionNo: "", customer: "", ...o });
const order = (r, flows = FLOWS) => queueFor(r, flows).map((f) => f.id);

test("sanction-wise: due date, then priority, then disbursement (workbook 1A, 1B, calculator)", () => {
  assert.deepEqual(order(receipt({ sanctionNo: "10000010" })), ["F004", "F001", "F002", "F005", "F006", "F003"]);
  assert.deepEqual(order(receipt({ sanctionNo: "10000014" })), ["F014", "F015", "F016", "F017", "F018"]);
  assert.deepEqual(order(receipt({ sanctionNo: "10000013" })), ["F011", "F012", "F013"]);
});

test("customer-wise: oldest disbursement first, then due date and priority within it (workbook 2A, 2B)", () => {
  assert.deepEqual(order(receipt({ customer: "700000012" })), ["F001", "F002", "F003", "F004", "F005", "F006", "F007", "F008"]);
  assert.deepEqual(order(receipt({ customer: "700000013" })), ["F009", "F010", "F011", "F012", "F013"]);
});

test("eligible: a T012 priority, due on or before the receipt date, something open, same company code", () => {
  const flows = [
    F("D1", "70000011", "1106", "2026-10-01", 1000, "700000461", "100049", "2026-10-01", 0), // paid out: no priority
    F("D2", "70000011", "1200", "2026-10-31", 50, "700000461", "100049", "2026-10-01", 2), // after the receipt date
    { ...F("D3", "70000011", "1200", "2026-10-01", 50, "700000461", "100049", "2026-10-01", 2), remaining: 0 }, // paid
    { ...F("D4", "70000011", "1200", "2026-10-01", 50, "700000461", "100049", "2026-10-01", 2), companyCode: "1000" },
    F("D5", "70000011", "1901", "2026-10-14", 1000, "700000461", "100049", "2026-10-01", 1),
  ];
  assert.deepEqual(order(receipt({ sanctionNo: "100049", date: "2026-10-14" }), flows), ["D5"]);
  // Leading zeros are SAP's padding, not a different sanction.
  assert.deepEqual(order(receipt({ sanctionNo: "0000000100049", date: "2026-10-14" }), flows), ["D5"]);
  // Customer-wise takes every sanction of the customer; the receipt's disbursement is ignored.
  assert.deepEqual(order(receipt({ customer: "0700000461", disbursementNo: "70000099", date: "2026-10-14" }), flows), ["D5"]);
});

test("basis and block reason", () => {
  assert.equal(basisOf({ sanctionNo: "100049" }), "sanction");
  assert.equal(basisOf({ sanctionNo: "" }), "customer");
  assert.equal(blockReason(receipt({ sanctionNo: "10000010", date: "2026-07-13" }), FLOWS), "No open dues on or before the allocation date");
  assert.equal(blockReason(receipt({ sanctionNo: "10000010" }), FLOWS), "");
});

/* The workbook's results, cell for cell: Receipt Amt → Eligible Dues, Allocated, Remaining, Status;
   each flow's Dues Ahead, Allocated, Outstanding After, Flow Status; the disbursement-wise result. */
const preview = (r) => previewAllocation([receipt(r)], FLOWS)[0];
const flowRows = (p) => p.dues.map((d) => [d.id, d.ahead, d.allocated, d.after, d.status]);
const disbRows = (p) => p.disbursements.map((d) => [d.disbursementNo, d.dues, d.allocated, d.after, d.status]);
const summary = (p) => [p.eligible, p.allocated, p.advance, p.remaining, p.status];

test("preview, sanction-wise: workbook 1A (fully allocated) and 1B (partially allocated)", () => {
  const a = preview({ sanctionNo: "10000010", amount: 100000 });
  assert.equal(a.basis, "sanction");
  assert.deepEqual(summary(a), [160000, 100000, 0, 0, "Fully Allocated"]);
  assert.deepEqual(flowRows(a), [
    ["F004", 0, 25000, 0, "Fully Paid"],
    ["F001", 25000, 20000, 0, "Fully Paid"],
    ["F002", 45000, 40000, 0, "Fully Paid"],
    ["F005", 85000, 15000, 10000, "Partially Paid"],
    ["F006", 110000, 0, 30000, "Not Paid"],
    ["F003", 140000, 0, 20000, "Not Paid"],
  ]);
  assert.deepEqual(disbRows(a), [
    ["70000021", 80000, 60000, 20000, "Partially Cleared"],
    ["70000022", 80000, 40000, 40000, "Partially Cleared"],
  ]);
  // 1B: only the dues are allocated; the 28,820 beyond them stays on the receipt as its remaining amount.
  const b = preview({ sanctionNo: "10000014", amount: 150000 });
  assert.deepEqual(summary(b), [121180, 121180, 0, 28820, "Partially Allocated"]);
  assert.deepEqual(b.dues.filter((d) => d.advance).map((d) => [d.id, d.advance]), []);
  assert.deepEqual(disbRows(b), [
    ["70000025", 91180, 91180, 0, "Dues Cleared"],
    ["70000028", 30000, 30000, 0, "Dues Cleared"],
  ]);
  // The calculator: sanction 10000013, ₹1,00,000.
  assert.deepEqual(summary(preview({ sanctionNo: "10000013", amount: 100000 })), [97360, 97360, 0, 2640, "Partially Allocated"]);
});

test("preview, customer-wise: workbook 2A (fully allocated) and 2B (partially allocated)", () => {
  const a = preview({ customer: "700000012", amount: 150000 });
  assert.equal(a.basis, "customer");
  assert.deepEqual(summary(a), [183000, 150000, 0, 0, "Fully Allocated"]);
  assert.deepEqual(flowRows(a).slice(4), [
    ["F005", 105000, 25000, 0, "Fully Paid"],
    ["F006", 130000, 20000, 10000, "Partially Paid"],
    ["F007", 160000, 0, 8000, "Not Paid"],
    ["F008", 168000, 0, 15000, "Not Paid"],
  ]);
  assert.deepEqual(disbRows(a), [
    ["70000021", 80000, 80000, 0, "Dues Cleared"],
    ["70000022", 80000, 70000, 10000, "Partially Cleared"],
    ["70000026", 23000, 0, 23000, "Not Allocated"],
  ]);
  assert.deepEqual(summary(preview({ customer: "700000013", amount: 250000 })), [207360, 207360, 0, 42640, "Partially Allocated"]);
});

test("preview, several receipts: each pays what the ones before it left open; nothing due, nothing allocated", () => {
  const [first, second] = previewAllocation([receipt({ sanctionNo: "10000013", amount: 80000 }), receipt({ sanctionNo: "10000013", amount: 50000 })], FLOWS);
  assert.deepEqual(summary(first), [97360, 80000, 0, 0, "Fully Allocated"]);
  // F011 70,000 paid by the first; F012 2,360 too and 7,640 of F013; the second sees 17,360 open.
  assert.deepEqual(flowRows(second), [["F013", 0, 17360, 0, "Fully Paid"]]);
  assert.deepEqual(summary(second), [17360, 17360, 0, 32640, "Partially Allocated"]);
  // The input flows are not changed.
  assert.equal(FLOWS.find((f) => f.id === "F013").remaining, 25000);
  const none = preview({ sanctionNo: "10000010", amount: 500, date: "2026-07-13" });
  assert.deepEqual([summary(none), none.dues.length], [[0, 0, 0, 500, "Unallocated"], 0]);
  // Paise are exact.
  assert.deepEqual(summary(preview({ sanctionNo: "10000014", amount: 0.3 })), [121180, 0.3, 0, 0, "Fully Allocated"]);
});

test("allocation date (L-782): dues on or before it, not the receipt's date; a receipt dated after it is blocked", () => {
  const flows = [
    F("A1", "70000011", "1901", "2026-10-14", 300, "700000461", "100049", "2026-10-01", 1),
    F("A2", "70000011", "1200", "2026-10-16", 100, "700000461", "100049", "2026-10-01", 2),
  ];
  const r = receipt({ sanctionNo: "100049", date: "2026-10-15" });
  assert.deepEqual(queueFor(r, flows, "2026-10-15").map((f) => f.id), ["A1"]);
  // A later run: the 16-10 due has fallen due, and the receipt's balance may pay it.
  assert.deepEqual(queueFor(r, flows, "2026-10-16").map((f) => f.id), ["A1", "A2"]);
  assert.equal(blockReason(r, flows, "2026-10-14"), "Receipt dated after the allocation date");
  assert.equal(blockReason(receipt({ sanctionNo: "100049", date: "2026-10-13" }), flows, "2026-10-13"), "No open dues on or before the allocation date");
  // The excess stays on the receipt: 500 against 300 due as of 15-10 leaves 200 remaining.
  const [p] = previewAllocation([{ ...r, amount: 500 }], flows, "2026-10-15");
  assert.deepEqual([p.eligible, p.allocated, p.advance, p.remaining, p.status], [300, 300, 0, 200, "Partially Allocated"]);
  assert.deepEqual(p.dues.map((d) => [d.id, d.allocated, d.advance]), [["A1", 300, 0]]);
  // A later run: that remaining 200 pays the 16-10 due, and 100 is still left.
  const [q] = previewAllocation([{ ...r, amount: 200 }], [{ ...flows[0], remaining: 0 }, flows[1]], "2026-10-16");
  assert.deepEqual([q.allocated, q.advance, q.remaining, q.dues.map((d) => d.id)], [100, 0, 100, ["A2"]]);
});

test("eligible dues of several receipts: a shared due counted once (L-785)", () => {
  const flows = [F("E1", "70000011", "1901", "2026-10-14", 700, "700000461", "100049", "2026-10-01", 1)];
  const plans = previewAllocation(
    [receipt({ sanctionNo: "100049", amount: 200 }), receipt({ sanctionNo: "100049", amount: 100 })],
    flows,
    "2026-10-15",
  );
  assert.deepEqual(plans.map((p) => p.eligible), [700, 500]);
  assert.equal(eligibleDues(plans), 700);
});

test("carry: a due's advance pays its sanction's open dues first, oldest advance first, before the receipt", () => {
  const flows = [
    { ...F("C1", "70000011", "1200", "2026-10-01", 300, "700000461", "100049", "2026-10-01", 2), remaining: 0, advance: 150 },
    F("C2", "70000011", "1200", "2026-10-15", 100, "700000461", "100049", "2026-10-01", 2),
    F("C3", "70000011", "1120", "2026-10-15", 200, "700000461", "100049", "2026-10-01", 4),
    F("C4", "70000011", "1200", "2026-11-15", 100, "700000461", "100049", "2026-10-01", 2), // after the allocation date
    F("C5", "70000099", "1200", "2026-10-15", 100, "700000461", "100050", "2026-10-01", 2), // another sanction
  ];
  const r = receipt({ sanctionNo: "100049", date: "2026-10-15" });
  const [p] = previewAllocation([{ ...r, amount: 500 }], flows, "2026-10-15");
  // 150 carried: 100 to C2 (priority 2), 50 to C3; the receipt pays C3's other 150 and keeps 350.
  assert.deepEqual(p.carried.map((m) => [m.from, m.to, m.amount]), [["C1", "C2", 100], ["C1", "C3", 50]]);
  assert.deepEqual(p.dues.map((d) => [d.id, d.due, d.allocated, d.advance]), [["C3", 150, 150, 0]]);
  assert.deepEqual([p.allocated, p.advance, p.remaining], [150, 0, 350]);
  // A customer-wise receipt carries each advance within its own sanction only: C5 stays open for the receipt.
  const [q] = previewAllocation([{ ...receipt({ customer: "700000461", date: "2026-10-15" }), amount: 10 }], flows, "2026-10-15");
  assert.ok(!q.carried.some((m) => m.to === "C5"));
  // A receipt parks nothing: the first pays all 400 due and keeps 100; the second finds nothing open.
  const two = previewAllocation([{ ...r, amount: 500 }, { ...r, amount: 40 }], [flows[1], flows[2], { ...flows[3], payDate: "2026-10-15" }], "2026-10-15");
  assert.deepEqual([two[0].allocated, two[0].advance, two[0].remaining, two[1].carried.length, two[1].dues.length, two[1].remaining], [400, 0, 100, 0, 0, 40]);
});

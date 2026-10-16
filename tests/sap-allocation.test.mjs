import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { flowPath, flowRemaining, readBook } from "../server/integrations/sap/allocation.mjs";
import { receiptFromSap, receiptPath } from "../server/integrations/sap/receipt.mjs";
import { blockReason, groupsFor, runWaterfall } from "../server/services/allocation-waterfall.mjs";
import { workspaceFromSap } from "../server/workspace/sap-workspace.mjs";
import { loadServices } from "../server/integrations/sap/client.mjs";

/*
 * Receipt allocation, after the SAP prototype ZFS_LMSDEMO_R007 (human, 2026-10-14): the
 * waterfall (services/allocation-waterfall.mjs) and its posting to T008 (AllocationItem:
 * ZaAmt everything allocated so far, Zamt − ZaAmt what remains) and T007 (the receipt's
 * ZbAmt / ZaFull), due by due.
 */
const checker = { username: "checker", role: "checker" },
  maker = { username: "maker", role: "maker" };
const GST = { cgst: "1916", sgst: "1917", igst: "1915" };

/* ---------- the waterfall, pure (paise) ---------- */
const due = (o) => ({ companyCode: "1000", sanctionNo: "100352", disbursementNo: "70000008", customer: "700000121", flowType: "1200", flowName: "Interest", dueDate: "2026-11-30", amount: 100000, allocated: 0, priority: 99, ...o });
const rec = (o) => ({ companyCode: "1000", sanctionNo: "100352", disbursementNo: "", customer: "700000121", date: "2026-10-14", ...o });
const run = (groups, flows, receipts, keyDate = "2026-12-31") => runWaterfall({ groups, keyDate, flows, receipts, gst: GST });
const S = { companyCode: "1000", sanctionNo: "100352", disbursementNo: "" };
const pieces = (rows) => rows.map((r) => [r.flowId, r.allocation, r.pieces.map((p) => `${p.receiptId}:${p.amount}`).join(",")]);

test("waterfall: oldest due first, 1200 before 1120 on one date, oldest receipt first, nothing after the key date", () => {
  const flows = [
    due({ id: "final", flowType: "1120", dueDate: "2026-11-30", amount: 500000, priority: 2 }),
    due({ id: "int-nov", flowType: "1200", dueDate: "2026-11-30", amount: 10000, priority: 1 }),
    due({ id: "int-oct", flowType: "1200", dueDate: "2026-10-31", amount: 10000, priority: 1 }),
    due({ id: "int-jan", flowType: "1200", dueDate: "2027-01-31", amount: 10000, priority: 1 }),
  ];
  const receipts = [rec({ id: "B", srNo: "10000002", date: "2026-10-20", remaining: 30000 }), rec({ id: "A", srNo: "10000001", date: "2026-10-10", remaining: 5000 }), rec({ id: "late", srNo: "10000003", date: "2027-01-05", remaining: 99999 })];
  const [r] = run([S], flows, receipts);
  assert.deepEqual(pieces(r.rows), [
    ["int-oct", 10000, "A:5000,B:5000"],
    ["int-nov", 10000, "B:10000"],
    ["final", 15000, "B:15000"],
  ]);
  assert.deepEqual([r.received, r.allocated, r.unallocated], [35000, 35000, 0]);
  assert.equal(r.rows[2].balance, 485000);
});

test("waterfall: a receipt pays only its own sanction, and its own disbursement when it names one", () => {
  const flows = [due({ id: "d8", disbursementNo: "70000008" }), due({ id: "d9", disbursementNo: "70000009", dueDate: "2026-12-01" }), due({ id: "other", sanctionNo: "100999" })];
  const receipts = [rec({ id: "tagged9", srNo: "1", disbursementNo: "70000009", remaining: 100000 }), rec({ id: "free", srNo: "2", date: "2026-10-15", remaining: 50000 })];
  // The whole sanction: the tagged receipt skips 70000008's due, the untagged one pays it.
  assert.deepEqual(pieces(run([S], flows, receipts)[0].rows), [
    ["d8", 50000, "free:50000"],
    ["d9", 100000, "tagged9:100000"],
  ]);
  // One disbursement: only its own dues, only receipts tagged to it.
  assert.deepEqual(pieces(run([{ ...S, disbursementNo: "70000008" }], flows, receipts)[0].rows), []);
  assert.deepEqual(pieces(run([{ ...S, disbursementNo: "70000009" }], flows, receipts)[0].rows), [["d9", 100000, "tagged9:100000"]]);
});

test("waterfall: a customer run pays its sanctions' dues from their receipts first, then customer-level ones", () => {
  const flows = [due({ id: "a", sanctionNo: "100352", amount: 30000 }), due({ id: "b", sanctionNo: "100353", amount: 30000, dueDate: "2026-12-01" })];
  const receipts = [rec({ id: "cust", srNo: "1", sanctionNo: "", date: "2026-10-01", remaining: 50000 }), rec({ id: "s352", srNo: "2", sanctionNo: "100352", remaining: 10000 })];
  const C = { companyCode: "1000", customer: "700000121", sanctions: ["100352", "100353"] };
  assert.deepEqual(pieces(run([C], flows, receipts)[0].rows), [
    ["a", 30000, "s352:10000,cust:20000"],
    ["b", 30000, "cust:30000"],
  ]);
  // A sanction run never uses customer-level money.
  assert.deepEqual(pieces(run([S], flows, receipts)[0].rows), [["a", 10000, "s352:10000"]]);
});

test("waterfall: a charge and its GST are drawn together, 9% to each GST row when paid in part", () => {
  const fee = (o) => due({ dueDate: "2026-11-30", ...o });
  const flows = [fee({ id: "fee", flowType: "1929", amount: 10000 }), fee({ id: "cgst", flowType: "1916", amount: 900 }), fee({ id: "sgst", flowType: "1917", amount: 900 })];
  // The prototype's own example: 10 against 100 + 9 + 9 → CGST 0.90, SGST 0.90, charge 8.20.
  const [part] = run([S], flows, [rec({ id: "R", srNo: "1", remaining: 1000 })]);
  assert.deepEqual(part.rows.map((r) => [r.flowId, r.allocation]), [["fee", 820], ["cgst", 90], ["sgst", 90]]);
  // Paid in full, each gets its own balance.
  const [full] = run([S], flows, [rec({ id: "R", srNo: "1", remaining: 50000 })]);
  assert.deepEqual(full.rows.map((r) => [r.flowId, r.allocation, r.balance]), [["fee", 10000, 0], ["cgst", 900, 0], ["sgst", 900, 0]]);
  // The charge's share above what remains of it goes back to the receipts, for the next due.
  const later = [fee({ id: "fee", flowType: "1929", amount: 10000, allocated: 9500 }), fee({ id: "cgst", flowType: "1916", amount: 900 }), fee({ id: "sgst", flowType: "1917", amount: 900 }), due({ id: "int", dueDate: "2026-12-15", amount: 5000 })];
  const [back] = run([S], later, [rec({ id: "R", srNo: "1", remaining: 1000 })]);
  assert.deepEqual(back.rows.map((r) => [r.flowId, r.allocation]), [["fee", 500], ["cgst", 90], ["sgst", 90], ["int", 320]]);
  // Every row's pieces add up to it exactly.
  for (const r of [...part.rows, ...full.rows, ...back.rows]) assert.equal(r.pieces.reduce((a, p) => a + p.amount, 0), r.allocation);
});

test("waterfall: runs share balances, so money one run used is not offered to the next", () => {
  const flows = [due({ id: "d8", disbursementNo: "70000008" }), due({ id: "d9", disbursementNo: "70000009" })];
  const receipts = [rec({ id: "R", srNo: "1", remaining: 120000 })];
  const [first, second] = run([{ ...S, disbursementNo: "" }, S], flows, receipts);
  assert.equal(first.allocated, 120000);
  assert.deepEqual(second.rows, []);
});

test("which receipts can be picked, and the runs a selection makes (sanction runs first)", () => {
  const flows = [due({ id: "x", dueDate: "2026-11-30" })];
  assert.equal(blockReason(rec({ date: "2026-12-01" }), "2026-11-30", flows), "Received after Key Date");
  assert.equal(blockReason(rec({}), "2026-11-29", flows), "No dues till Key Date");
  assert.equal(blockReason(rec({ disbursementNo: "70000009" }), "2026-11-30", flows), "No dues till Key Date");
  assert.equal(blockReason(rec({}), "2026-11-30", flows), "");
  assert.equal(blockReason(rec({ sanctionNo: "" }), "2026-11-30", flows, ["100352"]), "");
  const groups = groupsFor(
    [rec({ sanctionNo: "", customer: "700000121" }), rec({ disbursementNo: "70000008" }), rec({ disbursementNo: "70000008" }), rec({})],
    () => ["100352"],
  );
  assert.deepEqual(groups, [
    { companyCode: "1000", sanctionNo: "100352", disbursementNo: "70000008" },
    { companyCode: "1000", sanctionNo: "100352", disbursementNo: "" },
    { companyCode: "1000", customer: "700000121", sanctions: ["100352"] },
  ]);
});

/* ---------- posting, against a fake SAP ---------- */
const flowRow = (over = {}) => ({
  Zbukrs: "1000",
  Zcustomer: "0700000121",
  Zranl: "",
  ZdisburseRfha: "70000008",
  ZpayDate: "2026-11-30",
  Zsno: "0",
  ZcDate: "2026-10-14",
  ZcTime: "09:00:00",
  ZtransFlow: "2",
  Zflow: "1200",
  ZsanctionNo: "",
  ZflowDesc: "Interest",
  ZdueDate: "2026-11-30",
  Zamt: 1000,
  ZaAmt: 0,
  ZbAmt: 0,
  ZaFull: false,
  Zcurr: "",
  ZrecNo: "0",
  ZrecDate: null,
  ZallocDate: null,
  ...over,
});
const receiptRow = (over = {}) => ({
  CompanyCode: "1000",
  CustomerNo: "700000121",
  ProductType: "LAS",
  SanctionNo: "100352",
  CollateralID: "",
  DisbursementNo: "70000008",
  ZrecDate: "2026-10-14",
  SrNo: "10000001",
  UtrType: "N",
  UtrNo: "UTR-1",
  Zpurpose: "08",
  // Edm.Decimal since 2026-10-15; ZbAmt 0 while initial.
  Amount: 2500.5,
  Currency: "INR",
  Zstatus: "02",
  ZbAmt: 0,
  ZaFull: false,
  ZcancFlag: false,
  ZcancApp: "",
  ZwriteOff: "",
  CreatedBy: "MAKER",
  ChangedBy: "CHECKER",
  ...over,
});
const FLOW_TYPES = [
  { FlowType: "1106", FlowTypeName: "Disbursement", FlowCategory: "10" },
  { FlowType: "1200", FlowTypeName: "Interest Due", FlowCategory: "20" },
  { FlowType: "1120", FlowTypeName: "Final Repayment", FlowCategory: "12" },
];

/* SAP's $filter as the fake understands it: clauses joined by " and ", each `col op v`
   (eq, gt, ge, le), `contains(col,'v')`, or a parenthesised group joined by " or ". */
function clause(row, c) {
  c = c.trim();
  if (c.startsWith("(") && c.endsWith(")")) return c.slice(1, -1).split(" or ").some((x) => clause(row, x));
  const value = (v) => v.replace(/^'|'$/g, "").replace(/''/g, "'");
  const contains = c.match(/^contains\((\w+),'(.*)'\)$/);
  if (contains) return String(row[contains[1]] ?? "").includes(value(contains[2]));
  const m = c.match(/^(\w+) (eq|gt|ge|le) (.*)$/);
  if (!m) return false;
  const have = String(row[m[1]] ?? ""),
    want = value(m[3]);
  return { eq: have === want, gt: have > want, ge: have >= want, le: have <= want }[m[2]];
}
const matches = (row, filter) => filter.split(" and ").filter(Boolean).every((c) => clause(row, c));

/* A fake SAP holding T008 flows and T007 receipts, changed by the PATCHes it is sent.
   `onFlowRead(db, n)` runs before the n-th read of one flow by key ($filter), to change
   SAP's data under LAS; `failFlowPatch` / `failReceiptPatch(n)` answer a PATCH with an error. */
async function live({ flows, receipts, onFlowRead, failFlowPatch, failReceiptPatch, slow }, fn) {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "secret";
  const db = { flows: flows.map((f) => ({ ...f })), receipts: receipts.map((r) => ({ ...r })) };
  let keyReads = 0,
    receiptPatches = 0;
  const sets = {
    AllocationItem: (url) => {
      const filter = url.searchParams.get("$filter") || "";
      if (/ZtransFlow eq/.test(filter)) onFlowRead?.(db, ++keyReads);
      return { status: 200, body: { value: db.flows.filter((f) => matches(f, filter)).map((f) => ({ ...f, "@odata.etag": 'W/"flow"' })) } };
    },
    FlowType: () => ({ status: 200, body: { value: FLOW_TYPES } }),
    LasWebReceipt: () => ({ status: 200, body: { value: db.receipts.map((r) => ({ ...r })) } }),
  };
  for (const r of receipts) sets[receiptPath(r)] = () => ({ status: 200, body: { ...db.receipts.find((x) => x.SrNo === r.SrNo), "@odata.etag": 'W/"rcpt"' } });
  const respond = async (payload, url) => {
    if (slow) await new Promise((r) => setTimeout(r, 60));
    const where = decodeURIComponent(url.pathname);
    if (where.includes("AllocationItem(")) {
      const f = db.flows.find((x) => where.endsWith(flowPath(x)));
      if (failFlowPatch && payload.ZaAmt > (f?.ZaAmt ?? 0)) return failFlowPatch;
      if (!f) return { status: 404, body: { error: { message: "Resource not found" } } };
      Object.assign(f, payload);
      return { status: 200, body: f };
    }
    receiptPatches++;
    const fail = failReceiptPatch?.(receiptPatches);
    if (fail) return fail;
    const r = db.receipts.find((x) => where.includes(`SrNo='${x.SrNo}'`));
    Object.assign(r, payload);
    return { status: 200, body: r };
  };
  const fake = await startFakeSap({ sets, respond });
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-alloc-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 2000, base: fake.base };
  writeFileSync(
    file,
    JSON.stringify({
      auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
      services: {
        lasAllocation: { ...svc, defaults: { Currency: "INR", FlowPriority: { 1200: 1, 1120: 2 }, GstFlowTypes: GST } },
        lasReceipt: { ...svc, defaults: { ProductType: "LAS" } },
        trmMaster: svc,
      },
    }),
  );
  try {
    await fn({ db, cfg: file, writes: () => (fake.state.requests || []).filter((r) => r.method === "PATCH") });
  } finally {
    await fake.close();
  }
}
/* The workspace: facility 100352 with drawdown 70000008, and the receipts as SAP holds them. */
function workspace(db) {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme Infra Limited", sanctionNo: "100352", currency: "INR" });
  s.requests.push({ id: "1000/10000035", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1, createdBy: "maker", sapSrNo: "10000035", sapInstrument: { number: "70000008", companyCode: "1000" } });
  s.receipts = db.receipts.map((r) => receiptFromSap(r, s));
  return s;
}
const post = (s, u, groups, cfg, keyDate = "2026-12-31") => prepareCommand(s, u, "allocationPost", { companyCode: "1000", keyDate, groups }, cfg);
const SANCTION = [{ sanctionNo: "100352", disbursementNo: "" }];

test("the book: open dues of the company code up to the key date, money paid out and fully allocated left out", async () => {
  const flows = [
    flowRow({ ZtransFlow: "1", Zflow: "1106", ZdueDate: "2026-10-14", Zamt: 100000 }),
    flowRow(),
    flowRow({ ZtransFlow: "3", Zflow: "1120", Zamt: 5000, ZaAmt: 1000 }),
    flowRow({ ZtransFlow: "4", ZaFull: true, ZaAmt: 1000 }),
    flowRow({ ZtransFlow: "5", ZdueDate: "2027-01-31", ZpayDate: "2027-01-31" }),
  ];
  await live({ flows, receipts: [receiptRow()] }, async ({ db, cfg }) => {
    const svc = loadServices(cfg);
    const book = await readBook(workspace(db), { companyCode: "1000", keyDate: "2026-12-31" }, { allocation: svc.get("lasAllocation"), master: svc.get("trmMaster") });
    assert.deepEqual(book.map((f) => [f.flowType, f.sanctionNo, f.amount, f.allocated, f.remaining, f.priority]), [
      ["1200", "100352", 1000, 0, 1000, 1],
      ["1120", "100352", 5000, 1000, 4000, 2],
    ]);
    // What remains is Zamt − ZaAmt: ZbAmt is never trusted.
    assert.equal(flowRemaining(flowRow({ Zamt: 1000, ZaAmt: 400, ZbAmt: 0 })), 60000);
  });
});

test("posting: ZaAmt grows by what each run allocates; the receipt keeps what is left; two receipts can pay one due", async () => {
  const receipts = [receiptRow({ Amount: "600.00" }), receiptRow({ SrNo: "10000002", UtrNo: "UTR-2", ZrecDate: "2026-10-15", Amount: "300.00" })];
  await live({ flows: [flowRow({ Zamt: 1000, ZaAmt: 100 })], receipts }, async ({ db, cfg, writes }) => {
    const { allocationRun } = await post(workspace(db), checker, SANCTION, cfg);
    assert.deepEqual(allocationRun.results.map((r) => [r.status, r.allocated, r.unallocated, r.posted, r.full]), [["S", 900, 0, 1, 1]]);
    const [flowPatch, r1, r2] = writes();
    assert.match(flowPatch.path, /AllocationItem\(.*ZsanctionNo=''\)$/);
    assert.deepEqual(
      [flowPatch.payload.ZaAmt, flowPatch.payload.ZbAmt, flowPatch.payload.ZaFull, flowPatch.payload.Zcurr, flowPatch.payload.ZrecNo, flowPatch.payload.ChangedBy],
      [1000, 0, true, "INR", "10000002", "checker"],
    );
    // The older receipt first, then the next: each left with what it has not paid.
    assert.deepEqual([r1.payload, r2.payload], [{ ZbAmt: 0, ZaFull: true }, { ZbAmt: 0, ZaFull: true }]);
    // Read back: both receipts allocated, the due's register line.
    const done = workspaceFromSap({ receipts: db.receipts, allocations: db.flows });
    assert.deepEqual(done.receipts.map((r) => r.status), ["Allocated", "Allocated"]);
    assert.deepEqual(done.receipts.find((r) => r.srNo === "10000002").allocations.map((a) => [a.amount, a.remaining]), [[1000, 0]]);
  });
  // A later run adds to ZaAmt; the receipt's remainder carries over.
  await live({ flows: [flowRow({ Zamt: 1000 })], receipts: [receiptRow({ Amount: "1500.00" })] }, async ({ db, cfg }) => {
    await post(workspace(db), checker, SANCTION, cfg, "2026-11-30");
    assert.deepEqual([db.flows[0].ZaAmt, db.flows[0].ZaFull, db.receipts[0].ZbAmt], [1000, true, 500]);
    db.flows.push(flowRow({ ZtransFlow: "3", Zamt: 800, ZpayDate: "2026-12-31", ZdueDate: "2026-12-31" }));
    await post(workspace(db), checker, SANCTION, cfg);
    assert.deepEqual([db.flows[1].ZaAmt, db.flows[1].ZbAmt, db.flows[1].ZaFull, db.receipts[0].ZbAmt, db.receipts[0].ZaFull], [500, 300, false, 0, true]);
  });
});

test("posting: a due SAP changed meanwhile is skipped and named; the run goes on with the rest", async () => {
  const flows = [flowRow({ ZtransFlow: "2" }), flowRow({ ZtransFlow: "3", ZpayDate: "2026-12-15", ZdueDate: "2026-12-15", Zamt: 500 })];
  // Another user allocates 100 to the first due between LAS's read and its post.
  const onFlowRead = (db, n) => n === 1 && Object.assign(db.flows[0], { ZaAmt: 100 });
  await live({ flows, receipts: [receiptRow({ Amount: "5000.00" })], onFlowRead }, async ({ db, cfg, writes }) => {
    const { allocationRun } = await post(workspace(db), checker, SANCTION, cfg);
    const [r] = allocationRun.results;
    assert.deepEqual([r.status, r.posted, r.dues, r.allocated], ["S", 1, 2, 500]);
    assert.match(r.message, /Due 2026-11-30 \(1200\) of disbursement 70000008 was changed by another user/);
    assert.deepEqual(writes().map((w) => w.payload.ZaAmt ?? w.payload.ZbAmt), [500, 4500]);
  });
});

test("posting: a receipt SAP refuses after the due was updated reverses the due; SAP refusing a due stops the run", async () => {
  const failReceiptPatch = (n) => n === 1 && { status: 400, body: { error: { message: "Receipt locked" } } };
  await live({ flows: [flowRow()], receipts: [receiptRow()], failReceiptPatch }, async ({ db, cfg, writes }) => {
    await assert.rejects(post(workspace(db), checker, SANCTION, cfg), /Nothing was allocated\. .*SAP did not update receipt 10000001: Receipt locked The due's other updates were reversed/);
    // The due was updated, then put back as it was.
    assert.deepEqual(writes().map((w) => w.payload.ZaAmt), [1000, undefined, 0]);
    assert.deepEqual([db.flows[0].ZaAmt, db.flows[0].ZaFull, db.receipts[0].ZbAmt], [0, false, 0]);
  });
  // SAP's own error (today's: the key not found) — nothing posted, said, and the run's other dues not tried.
  const failFlowPatch = { status: 404, body: { error: { code: "/IWBEP/CM_V4_RUNTIME/021", message: "Unspecified provider error" } } };
  const flows = [flowRow(), flowRow({ ZtransFlow: "3", ZpayDate: "2026-12-15", ZdueDate: "2026-12-15" })];
  await live({ flows, receipts: [receiptRow()], failFlowPatch }, async ({ db, cfg, writes }) => {
    await assert.rejects(post(workspace(db), checker, SANCTION, cfg), /Nothing was allocated\. Sanction 100352: Due 2026-11-30 \(1200\) .*SAP did not save the allocation: .*Unspecified provider error.* The run's other 1 due was not attempted\./);
    assert.equal(writes().length, 1);
    assert.equal(db.receipts[0].ZbAmt, 0);
  });
});

test("posting: checker only; a run with nothing to allocate is not posted; two runs at once are refused", async () => {
  await live({ flows: [flowRow()], receipts: [receiptRow()], slow: true }, async ({ db, cfg, writes }) => {
    const s = workspace(db);
    await assert.rejects(post(s, maker, SANCTION, cfg), /role cannot/);
    await assert.rejects(post(s, checker, [], cfg), /Select at least one receipt/);
    await assert.rejects(post(s, checker, SANCTION, cfg, "2026-11-29"), /nothing to allocate for the selected receipts as of the key date/);
    assert.equal(writes().length, 0);
    const first = post(s, checker, SANCTION, cfg);
    await assert.rejects(post(s, checker, SANCTION, cfg), (e) => /already being posted/.test(e.message) && e.status === 409);
    await first;
    assert.equal(writes().filter((w) => w.path.includes("AllocationItem(")).length, 1);
  });
});

test("posting: cancelled and written-off receipts are never used; a customer run uses customer-level receipts last", async () => {
  const receipts = [
    receiptRow({ SrNo: "10000001", ZcancFlag: true, Amount: "900.00" }),
    receiptRow({ SrNo: "10000002", ZwriteOff: "X", Amount: "900.00" }),
    receiptRow({ SrNo: "10000003", SanctionNo: "", DisbursementNo: "", ZrecDate: "2026-10-01", Amount: "700.00" }),
    receiptRow({ SrNo: "10000004", DisbursementNo: "", ZrecDate: "2026-10-20", Amount: "400.00" }),
  ];
  await live({ flows: [flowRow()], receipts }, async ({ db, cfg }) => {
    const s = workspace(db);
    assert.deepEqual(s.receipts.map((r) => [r.srNo, r.cancelled, r.writtenOff]), [["10000001", true, false], ["10000002", false, true], ["10000003", false, false], ["10000004", false, false]]);
    const { allocationRun } = await post(s, checker, [{ customer: "700000121" }], cfg);
    assert.deepEqual(allocationRun.results.map((r) => [r.customer, r.allocated, r.unallocated]), [["700000121", 1000, 100]]);
    // The sanction's own receipt first, though the customer-level one is older.
    assert.deepEqual(db.receipts.map((r) => r.ZbAmt), [0, 0, 100, 0]);
  });
});

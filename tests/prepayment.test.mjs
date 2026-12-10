import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { seed } from "./helpers/sample-workspace.mjs";
import { prepareCommand } from "../server/integrations/sap/customer.mjs";
import { receiptPath } from "../server/integrations/sap/receipt.mjs";
import { buildMainFlows, prepayKeyOf, prepayPath } from "../server/integrations/sap/prepayment.mjs";
import {
  allocateDues,
  availableExcess,
  eligible,
  FULL,
  PARTIAL,
  gstOn,
  outstandingPrincipal,
  parseAmount,
  prepaymentTypeOf,
  receiptView,
  settlement,
  workOut,
} from "../server/services/prepayment.mjs";

/*
 * Prepayment: the rules of the prototype "Term Loan Prepayment - Maker" (ZFS_LMSDEMO_R021)
 * on LAS's SAP data. Amounts are paise.
 */
const D = { companyCode: "1000", customer: "700000606", sanctionNo: "100438", disbursementNo: "160496", endDate: "2030-12-01", lastAllocated: "" };
const principal = (n, due, rupees, over = {}) => ({ id: `P${n}`, companyCode: "1000", disbursementNo: "160496", flowType: "1110", flowName: "Loan: Principal Repayment", dueDate: due, amount: rupees * 100, allocated: 0, balance: rupees * 100, ...over });
const twelve = Array.from({ length: 12 }, (_, i) => principal(i + 1, `2027-${String(i + 1).padStart(2, "0")}-01`, 100000));
const receipt = (srNo, date, rupees, over = {}) => ({ id: srNo, srNo, companyCode: "1000", customer: "700000606", sanctionNo: "", disbursementNo: "", date, amount: rupees * 100, remaining: rupees * 100, ...over });

test("amounts: shortcuts as the prototype reads them, GST 18 % on the charges", () => {
  assert.deepEqual([parseAmount("10L"), parseAmount("50k"), parseAmount("1.5Cr"), parseAmount("1,00,000.50"), parseAmount("")], [1e6, 50000, 15e6, 100000.5, 0]);
  assert.equal(gstOn(100000), 18000);
});

test("receipts: the disbursement's own first, then the sanction's, then the customer's, oldest first; others never", () => {
  const receipts = [
    receipt("C1", "2026-09-01", 1000),
    receipt("S1", "2026-09-10", 1000, { sanctionNo: "100438" }),
    receipt("D1", "2026-09-20", 1000, { sanctionNo: "100438", disbursementNo: "160496" }),
    receipt("X1", "2026-09-05", 5000, { sanctionNo: "999999" }),
    receipt("L1", "2026-10-20", 5000),
  ];
  assert.equal(availableExcess(receipts, D, "2026-10-15"), 300000, "another sanction's receipt and one after the Prepayment Date are not usable");
  const v = receiptView(receipts, D, "2026-10-15", 150000);
  assert.deepEqual(v.rows.map((r) => [r.srNo, r.level, r.allocating]), [["D1", 1, 100000], ["S1", 2, 50000], ["C1", 3, 0]]);
  // An earlier pending request of the customer takes its share first.
  const pending = [{ companyCode: "1000", customer: "700000606", sanctionNo: "100438", disbursementNo: "160496", prepaymentDate: "2026-10-15", total: 250000, status: "01", createdAt: "2026-10-14" }];
  assert.equal(availableExcess(receipts, D, "2026-10-15", pending), 50000);
});

test("Oldest (2) and Latest (1) Dues First pay whole dues from either end", () => {
  const oldest = allocateDues(twelve, 25000000, "2");
  assert.deepEqual(oldest.slice(0, 4).map((x) => x.allocating), [10000000, 10000000, 5000000, 0]);
  const latest = allocateDues(twelve, 1000000, "1");
  assert.deepEqual([latest[11].allocating, latest[0].allocating], [1000000, 0]);
});

test("Equal Repayment (4) is in proportion to each due's balance; the rounding goes to the last dues", () => {
  const dues = [principal(1, "2027-01-01", 100000), principal(2, "2027-02-01", 200000), principal(3, "2027-03-01", 100000)];
  assert.deepEqual(allocateDues(dues, 1000000, "4").map((x) => x.allocating), [250000, 500000, 250000]);
  const odd = allocateDues(dues, 100001, "4").map((x) => x.allocating);
  assert.equal(odd.reduce((a, b) => a + b, 0), 100001);
  assert.deepEqual(odd, [25000, 50000, 25001]);
});

test("Custom Allocation (3) keeps the maker's amounts; more than the Prepayment Amount starts again", () => {
  const custom = new Map([["2027-01-01|1110", 600000]]);
  assert.equal(allocateDues(twelve, 1000000, "3", custom)[0].allocating, 600000);
  assert.ok(allocateDues(twelve, 500000, "3", custom).every((x) => x.allocating === 0));
  const w = workOut({ prepaymentType: "03", method: "3", driver: "prepay", prepay: 1000000, charges: 0, custom }, { disbursement: D, flows: twelve, receipts: [receipt("C1", "2026-09-01", 50000)], keyDate: "2026-10-15" });
  assert.deepEqual(w.problems, ["Allocate the full Prepayment Amount: 4,000.00 still to be allocated (use the Allocate buttons)."]);
});

test("Full Early Repayment settles every principal due, interest due by the Revised End Date and the days of the running period", () => {
  const interest = (n, from, to, rupees) => ({ id: `I${n}`, companyCode: "1000", disbursementNo: "160496", flowType: "1200", flowName: "Interest", dueDate: to, amount: rupees * 100, allocated: 0, balance: rupees * 100, calcFrom: from, calcTo: to });
  const flows = [principal(1, "2027-01-01", 100000), interest(1, "2026-09-01", "2026-10-01", 3000), interest(2, "2026-10-01", "2026-10-31", 3000), interest(3, "2026-10-31", "2026-11-30", 3000)];
  const s = settlement(flows, D, "2026-10-16");
  // 15 of the 30 days of the running period; the next period is cancelled.
  assert.deepEqual([s.principal, s.interestDue, s.interestAccrued, s.total], [10000000, 300000, 150000, 10450000]);
  // The Prepayment Amount follows the settlement and must cover it.
  const w = workOut({ prepaymentType: "01", driver: "prepay", prepay: 0, charges: 0, revisedEnd: "2026-10-16" }, { disbursement: D, flows, receipts: [receipt("C1", "2026-09-01", 200000)], keyDate: "2026-10-15" });
  assert.deepEqual([w.prepay, w.total, w.problems], [10450000, 10450000, []]);
  assert.ok(w.dues.every((x) => x.allocating === x.balance));
});

test("the Prepayment Date cannot be before the last due receipts paid; Total drives the Prepayment Amount when typed", () => {
  const ctx = { disbursement: { ...D, lastAllocated: "2026-11-01" }, flows: twelve, receipts: [receipt("C1", "2026-09-01", 50000)], keyDate: "2026-10-15" };
  const w = workOut({ prepaymentType: "03", method: "2", driver: "total", total: 1018000, charges: 15254 }, ctx);
  assert.equal(w.prepay, 1018000 - 15254 - 2746);
  assert.match(w.warning, /already allocated to dues up to 01-11-2026/);
  assert.ok(w.problems.some((p) => /already allocated/.test(p)));
});

test("the Prepayment Type is the amount's (human, 2026-11-11): Full at the actual outstanding principal or more, Partial below", () => {
  // Two of the twelve dues already part paid: outstanding is what is left, not the amount drawn.
  const flows = twelve.map((f, i) => (i < 2 ? { ...f, allocated: 40000 * 100, balance: 60000 * 100 } : f));
  const out = outstandingPrincipal(flows, D);
  assert.equal(out, (12 * 100000 - 2 * 40000) * 100);
  assert.equal(prepaymentTypeOf(out, out), FULL);
  assert.equal(prepaymentTypeOf(out + 100, out), FULL);
  assert.equal(prepaymentTypeOf(out - 1, out), PARTIAL);
  // The original drawdown (12,00,000) is not the measure: 11,20,000 already clears it.
  assert.equal(prepaymentTypeOf(1120000 * 100, out), FULL);
  assert.equal(prepaymentTypeOf(0, out), "");
  assert.equal(prepaymentTypeOf(100, 0), "", "nothing outstanding");
});

test("a disbursement is offered only with principal ahead and excess to fund it", () => {
  const ctx = { flows: twelve, receipts: [receipt("C1", "2026-09-01", 1000)], keyDate: "2026-10-15" };
  assert.equal(eligible(D, ctx), true);
  assert.equal(eligible(D, { ...ctx, keyDate: "2027-12-31" }), false, "no principal after the date");
  assert.equal(eligible(D, { ...ctx, receipts: [] }), false, "no excess");
});

/* The server: disbursements from LasDrawdown, dues from T008, receipts from T007. */
const flowRow = (date, amount, over = {}) => ({
  Zbukrs: "1000",
  Zcustomer: "700000606",
  Zranl: "",
  ZdisburseRfha: "160496",
  ZpayDate: date,
  ZdueDate: date,
  Zsno: "0",
  ZcDate: "2026-09-01",
  ZcTime: "10:00:00",
  ZtransFlow: date.replace(/-/g, ""),
  Zflow: "1110",
  ZsanctionNo: "100438",
  Zamt: amount,
  ZaAmt: 0,
  ZaFull: false,
  // The flow type's allocation priority (T012): every due SAP's allocation pays has one.
  Zpriority: "4",
  ...over,
});
function config(fake) {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "las-pp-test-")), "sap-services.json");
  const svc = { kind: "odata", auth: "a", client: "100", tlsVerify: false, timeoutMs: 500, base: fake.base };
  writeFileSync(file, JSON.stringify({ auth: { a: { kind: "basic", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } }, services: { lasAllocation: svc, trmMaster: svc, lasReceipt: svc, lasPrepay: svc, trmFlowPost: svc, trmDealItem: { ...svc, defaults: { PrepaymentFlowType: "1108" } } } }));
  return file;
}
const RECEIPT_KEY = { CompanyCode: "1000", CustomerNo: "700000606", ProductType: "LAS", SanctionNo: "100438", CollateralID: "", DisbursementNo: "160496", ZrecDate: "2026-09-26", SrNo: "1000000125" };
function workspace() {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "1000", partner: "0700000606", partnerDesc: "Sterling National", sanctionNo: "100438" });
  s.requests.push({ id: "1000/10000035", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1000000, terms: { startDate: "2026-09-01", endDate: "2030-12-01", productType: "LAS" }, sapInstrument: { number: "160496", companyCode: "1000" } });
  s.receipts = [{ id: "1000/1000000125", srNo: "1000000125", sapKey: RECEIPT_KEY, companyCode: "1000", customerCode: "700000606", sanctionNo: "100438", disbursementNo: "160496", date: "2026-09-26", amount: 2000, remaining: 2000, balance: 2000, status: "Approved" },
    // Not approved yet: not listed, and not drawn on (an approved one never allocated is: see receiptsOf below).
    { id: "1000/1000000126", srNo: "1000000126", companyCode: "1000", customerCode: "700000606", sanctionNo: "100438", disbursementNo: "160496", date: "2026-09-27", amount: 90000, remaining: 90000, balance: 0, status: "Pending" },
  ];
  return s;
}
const order = {
  companyCode: "1000",
  customer: "700000606",
  sanctionNo: "100438",
  disbursementNo: "160496",
  prepaymentDate: "2026-10-15",
  prepaymentType: "03",
  method: "2",
  driver: "prepay",
  prepaymentAmount: 1000,
  charges: 0,
  total: 1000,
};

/*

/*
 * A fake gateway holding the dues (T008), the receipt (T007), the prepayment requests
 * (T014, LasPrePayTP) and the deal's main flows. `refusePost(n)` answers the n-th MainFlow
 * POST with an error instead; `refuseDecision(payload, method, path)` answers the T014 PATCH
 * (or DELETE) with an error.
 */
async function gateway({ refusePost = () => null, refuseDecision = () => null, receipt = {} } = {}) {
  const db = { receipt: { ...RECEIPT_KEY, ZbAmt: 2000, ZaFull: false, "@odata.etag": 'W/"r1"', ...receipt }, requests: [], mainFlows: [] };
  let posts = 0,
    keys = 0,
    numbers = 0;
  const row = (at) => db.requests.find((r) => at.includes(`ZprepaySnro='${r.ZprepaySnro}'`));
  const sets = {
    AllocationItem: () => ({
      status: 200,
      body: { value: [flowRow("2026-11-01", 1000), flowRow("2026-12-01", 1000), flowRow("2026-10-01", 5, { Zflow: "1200", ZaAmt: 5, ZaFull: true })] },
    }),
    // SAP's TRM flows (readDealFlows): none is invoiced, so an open due is a past due only on or before the Prepayment Date.
    TreasuryFlow: () => ({ status: 200, body: { value: [] } }),
    FlowType: () => ({ status: 200, body: { value: [{ FlowType: "1110", FlowTypeName: "Loan: Principal Repayment", FlowCategory: "20" }] } }),
    MainFlow: (url) => {
      db.mainFlowFilter = url.searchParams.get("$filter");
      return { status: 200, body: { value: db.mainFlows } };
    },
    LasPrePayTP: () => ({ status: 200, body: { value: db.requests } }),
    [receiptPath(RECEIPT_KEY)]: () => ({ status: 200, body: db.receipt }),
  };
  const fake = await startFakeSap({
    sets,
    respond: (payload, url, method) => {
      const at = decodeURIComponent(url.pathname);
      if (at.includes("LasWebReceipt(")) {
        Object.assign(db.receipt, payload);
        return { status: 200, body: db.receipt };
      }
      if (at.endsWith("/LasPrePayTP")) {
        const made = { ...payload, ZprepaySnro: String(1000000001 + numbers++), LocalLastChangedAt: "2026-10-15T10:00:00Z", "@odata.etag": 'W/"p1"' };
        db.requests.push(made);
        // The row can now be read by its key (the fake serves a GET by the path's last segment).
        sets[prepayPath(prepayKeyOf(made))] = () => ({ status: 200, body: made });
        return { status: 201, body: made };
      }
      if (at.includes("LasPrePayTP(")) {
        const refused = refuseDecision(payload, method, at);
        if (refused) return refused;
        if (method === "DELETE") {
          db.requests = db.requests.filter((r) => r !== row(at));
          return { status: 204, body: {} };
        }
        Object.assign(row(at), payload);
        return { status: 200, body: row(at) };
      }
      if (method === "DELETE") {
        db.mainFlows = db.mainFlows.filter((x) => !at.includes(`FlowKey='${x.FlowKey}'`));
        return { status: 204, body: {} };
      }
      const refused = refusePost(++posts);
      if (refused) return refused;
      const made = { ...payload, Side: "0", FlowKey: `2026101510000000010000${++keys}`, FlowSign: "+", PaymentCur: "INR" };
      db.mainFlows.push(made);
      return { status: 201, body: made };
    },
  });
  return { fake, db, cfg: config(fake) };
}
const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" };
const writesOf = (fake) => (fake.state.requests || []).map((r) => [r.method, r.path.split("/").pop().replace(/\(.*/, ""), r.payload]);

test("the maker's Confirm saves the request in T014 as pending: nothing is posted, no receipt changed; one at a time per disbursement", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway();
  try {
    const s = workspace();
    await assert.rejects(prepareCommand(s, checker, "prepaymentSubmit", order, cfg), /Your role cannot perform this action/);
    await assert.rejects(prepareCommand(s, maker, "prepaymentSubmit", { ...order, prepaymentAmount: 3000, total: 3000 }, cfg), /exceeds Available Excess Amount/);
    // Receipts paid the interest due of 01-10-2026: an earlier Prepayment Date is refused.
    await assert.rejects(prepareCommand(s, maker, "prepaymentSubmit", { ...order, prepaymentDate: "2026-09-30" }, cfg), /already allocated to dues up to 01-10-2026/);
    // Amounts the screen worked out differently are refused, not silently changed.
    await assert.rejects(prepareCommand(s, maker, "prepaymentSubmit", { ...order, total: 10001 }, cfg), (e) => e.status === 409);
    assert.equal(fake.state.writes, 0, "nothing written while the prepayment is wrong");

    const { prepayment } = await prepareCommand(s, maker, "prepaymentSubmit", { ...order, prepaymentAmount: 1500, total: 1500 }, cfg);
    assert.equal(prepayment.prepaymentNo, "1000000001");
    const [[method, set, body]] = writesOf(fake);
    assert.deepEqual([method, set], ["POST", "LasPrePayTP"]);
    assert.deepEqual(
      { ...body, ZeffDate: "x", CreatedDate: "x", CreatedTime: "x" },
      {
        Zbukrs: "1000",
        Zcustomer: "700000606",
        ZdisburseRfha: "160496",
        ZprepayType: "03",
        ZrecDate: "2026-10-15",
        ZeffDate: "x",
        Zcurrency: "INR",
        ZprepayMethod: "2",
        ZnewEndate: null,
        ZexcessAmt: 2000,
        ZallocAmt: 1500,
        ZprepayAmt: 1500,
        ZtotalPrepayAmt: 1500,
        ZprepayCharges: 0,
        ZgstApplied: 0,
        Zstatus: "01",
        ZapprRemarks: "",
        CreatedBy: "maker",
        CreatedDate: "x",
        CreatedTime: "x",
      },
    );
    assert.equal(fake.state.writes, 1, "only the request: no receipt, no flow");
    assert.equal(db.receipt.ZbAmt, 2000);
    // The disbursement now has a request awaiting approval: a second is refused.
    await assert.rejects(prepareCommand(s, maker, "prepaymentSubmit", order, cfg), /already has a prepayment awaiting approval/);
  } finally {
    await fake.close();
  }
});

test("the checker's Approve reduces the receipt, posts one 1108 flow on the Prepayment Date tied to the request, then sets it 02; never its own maker, never twice", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  let refuse = true;
  const { fake, db, cfg } = await gateway({ refuseDecision: () => refuse && { status: 400, body: { error: { message: "Entity is locked" } } } });
  try {
    const s = workspace();
    await prepareCommand(s, maker, "prepaymentSubmit", { ...order, prepaymentAmount: 1500, total: 1500 }, cfg);
    const id = "1000/1000000001";
    await assert.rejects(prepareCommand(s, maker, "prepaymentApprove", { id }, cfg), /Your role cannot perform this action/);
    // An admin who made it cannot approve it either.
    await assert.rejects(prepareCommand(s, { username: "maker", role: "admin" }, "prepaymentApprove", { id }, cfg), /Another user has to approve or reject it/);

    // The status update fails after posting: said plainly; the flows stay.
    const before = fake.state.requests.length;
    await assert.rejects(prepareCommand(s, checker, "prepaymentApprove", { id }, cfg), /flows posted on the deal, but SAP did not record the approval - .*Entity is locked.* Approve it again/);
    const writes = writesOf(fake).slice(before);
    assert.deepEqual(
      writes.map(([m, set]) => [m, set]),
      [
        ["PATCH", "LasWebReceipt"],
        ["POST", "MainFlow"],
        ["PATCH", "LasPrePayTP"],
      ],
      "only a 412 (changed meanwhile) is tried again; SAP's refusal is not",
    );
    assert.deepEqual(writes[0][2], { ZbAmt: 500, ZaFull: false });
    assert.deepEqual(
      // The principal falls on the Prepayment Date, not due by due (human, 2026-11-12): the
      // 1,000 of 01-11 and the 500 of 01-12 it reduces, as one flow of 1,500 on 15-10.
      writes.slice(1, 2).map(([, , b]) => [b.PaymentDate, b.PaymentAmount, b.FlowType, b.Assignment]),
      [["2026-10-15", 1500, "1108", "LASPP1000000001"]],
    );
    // SAP needs the flow's calculation date (human, 2026-11-13: "Correct the calculation date"
    // without it): the same day as its payment date.
    assert.equal(writes[1][2].CalcDate, "2026-10-15");
    assert.equal(db.requests[0].Zstatus, "01");

    // Approve again: the flows are recognised, only the status is saved.
    refuse = false;
    const again = fake.state.requests.length;
    const { prepayment } = await prepareCommand(s, checker, "prepaymentApprove", { id }, cfg);
    assert.equal(prepayment.reused, true);
    assert.deepEqual(
      writesOf(fake)
        .slice(again)
        .map(([m, set, b]) => [m, set, b.Zstatus, b.ChangedBy]),
      [["PATCH", "LasPrePayTP", "02", "checker"]],
    );
    assert.equal(db.mainFlowFilter, "CompanyCode eq '1000' and FinancialTransaction eq '160496' and FlowType eq '1108' and Assignment eq 'LASPP1000000001'");
    assert.equal(db.mainFlows.length, 1);
    // Decided: no second decision.
    await assert.rejects(prepareCommand(s, checker, "prepaymentApprove", { id }, cfg), /no longer pending/);
    await assert.rejects(prepareCommand(s, checker, "prepaymentReject", { id, reason: "Wrong amount entered" }, cfg), /no longer pending/);
  } finally {
    await fake.close();
  }
});

test("a flow SAP refuses at Approve undoes it: the receipt gets its balance back, the request stays pending", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway({ refusePost: (n) => n === 1 && { status: 400, body: { error: { message: "Payment date is in a closed period" } } } });
  try {
    const s = workspace();
    await prepareCommand(s, maker, "prepaymentSubmit", { ...order, prepaymentAmount: 1500, total: 1500 }, cfg);
    const before = fake.state.requests.length;
    await assert.rejects(
      prepareCommand(s, checker, "prepaymentApprove", { id: "1000/1000000001" }, cfg),
      /Prepayment not approved - SAP did not post the 1108 flow of 1500\.00 on 2026-10-15 on deal 160496: Payment date is in a closed period Everything already done was undone\./,
    );
    // The receipt reduced, the one flow refused, the receipt given its balance back.
    assert.deepEqual(
      fake.state.requests.slice(before).map((r) => r.method),
      ["PATCH", "POST", "PATCH"],
    );
    assert.deepEqual([db.mainFlows.length, db.receipt.ZbAmt, db.receipt.ZaFull, db.requests[0].Zstatus], [0, 2000, false, "01"]);
  } finally {
    await fake.close();
  }
});

test("the checker's Reject needs a reason and sets 03 with it; nothing is posted and no receipt changed", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway();
  try {
    const s = workspace();
    await prepareCommand(s, maker, "prepaymentSubmit", order, cfg);
    const id = "1000/1000000001";
    await assert.rejects(prepareCommand(s, checker, "prepaymentReject", { id, reason: "too short" }, cfg), /at least 10 characters/);
    const before = fake.state.requests.length;
    await prepareCommand(s, checker, "prepaymentReject", { id, reason: "The customer asked to hold the prepayment." }, cfg);
    assert.deepEqual(
      writesOf(fake)
        .slice(before)
        .map(([m, set, b]) => [m, set, b.Zstatus, b.ZapprRemarks]),
      [["PATCH", "LasPrePayTP", "03", "The customer asked to hold the prepayment."]],
    );
    assert.deepEqual([db.receipt.ZbAmt, db.mainFlows.length], [2000, 0]);
    // Rejected, the disbursement is free for a new request.
    await prepareCommand(s, maker, "prepaymentSubmit", order, cfg);
    assert.equal(db.requests.length, 2);
  } finally {
    await fake.close();
  }
});

test("a Custom Allocation is one T014 row per due (ZnewEndate the due, ZallocAmt its amount); the checker approves exactly those amounts, every row", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  let refuseSecond = true;
  const { fake, db, cfg } = await gateway({
    // The second row's status update fails once: the Approve stops part-way.
    refuseDecision: () => refuseSecond && db.requests[0].Zstatus === "02" && ((refuseSecond = false), { status: 400, body: { error: { message: "Entity is locked" } } }),
  });
  try {
    const s = workspace();
    const custom = {
      ...order,
      method: "3",
      prepaymentAmount: 1500,
      total: 1500,
      allocations: [
        { dueDate: "2026-11-01", flowType: "1110", amount: 500 },
        { dueDate: "2026-12-01", flowType: "1110", amount: 1000 },
      ],
    };
    const { prepayment } = await prepareCommand(s, maker, "prepaymentSubmit", custom, cfg);
    assert.deepEqual([prepayment.prepaymentNo, prepayment.lineNos], ["1000000001", ["1000000001", "1000000002"]]);
    assert.deepEqual(
      db.requests.map((r) => [r.ZprepaySnro, r.ZprepayMethod, r.ZnewEndate, r.ZallocAmt, r.ZprepayAmt, r.ZtotalPrepayAmt, r.Zstatus]),
      [
        ["1000000001", "3", "2026-11-01", 500, 1500, 1500, "01"],
        ["1000000002", "3", "2026-12-01", 1000, 1500, 1500, "01"],
      ],
    );
    assert.equal(db.receipt.ZbAmt, 2000, "nothing drawn before the approval");

    // The checker sees one request with its two lines.
    const id = "1000/1000000001";
    const before = fake.state.requests.length;
    await assert.rejects(prepareCommand(s, checker, "prepaymentApprove", { id }, cfg), /did not record the approval - .*Entity is locked/);
    const flows = writesOf(fake)
      .slice(before)
      .filter(([m, set]) => m === "POST" && set === "MainFlow")
      .map(([, , b]) => [b.PaymentDate, b.PaymentAmount, b.Assignment]);
    // One flow on the Prepayment Date for both lines' principal.
    assert.deepEqual(flows, [["2026-10-15", 1500, "LASPP1000000001"]]);
    assert.equal(db.receipt.ZbAmt, 500);
    assert.deepEqual(db.requests.map((r) => r.Zstatus), ["02", "01"], "part-way: the first row approved, the second not");

    // Approve again finishes it: only the second row's status, nothing posted twice.
    const again = fake.state.requests.length;
    const done = await prepareCommand(s, checker, "prepaymentApprove", { id }, cfg);
    assert.equal(done.prepayment.reused, true);
    assert.deepEqual(writesOf(fake).slice(again).map(([m, set]) => [m, set]), [["PATCH", "LasPrePayTP"]]);
    assert.deepEqual(db.requests.map((r) => r.Zstatus), ["02", "02"]);
    assert.equal(db.mainFlows.length, 1);
  } finally {
    await fake.close();
  }
});

test("a Custom Allocation's rows are removed again when SAP refuses one of them", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway();
  try {
    // SAP refuses the second row: the first is deleted again.
    const respond = fake.state.respond;
    let n = 0;
    fake.state.respond = (payload, url, method) => {
      if (method === "POST" && decodeURIComponent(url.pathname).endsWith("/LasPrePayTP") && ++n === 2) return { status: 400, body: { error: { message: "Duplicate key" } } };
      if (method === "DELETE" && decodeURIComponent(url.pathname).includes("LasPrePayTP(")) {
        db.requests = db.requests.filter((r) => !decodeURIComponent(url.pathname).includes(`ZprepaySnro='${r.ZprepaySnro}'`));
        return { status: 204, body: {} };
      }
      return respond(payload, url, method);
    };
    const custom = {
      ...order,
      method: "3",
      prepaymentAmount: 1500,
      total: 1500,
      allocations: [
        { dueDate: "2026-11-01", flowType: "1110", amount: 500 },
        { dueDate: "2026-12-01", flowType: "1110", amount: 1000 },
      ],
    };
    await assert.rejects(prepareCommand(workspace(), maker, "prepaymentSubmit", custom, cfg), /SAP refused the request: Duplicate key The 1 row SAP had already saved was removed again/);
    assert.equal(db.requests.length, 0);
  } finally {
    await fake.close();
  }
});

/* Push Back (04): the checker returns a request to the maker with remarks; the maker edits
   and resubmits the same request (same Prepayment No.), and it is decided again. */
test("the checker's Push Back needs remarks and sets 04 with them; the maker edits and resubmits the same request, which is decided again", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway();
  try {
    const s = workspace();
    await prepareCommand(s, maker, "prepaymentSubmit", order, cfg);
    const id = "1000/1000000001";
    const remarks = "Prepay 1,500 instead - the customer sent more.";

    // No remarks, or a maker: refused before SAP is written.
    const writes = fake.state.writes;
    await assert.rejects(prepareCommand(s, checker, "prepaymentPushBack", { id }, cfg), /push back remarks of at least 10 characters/);
    await assert.rejects(prepareCommand(s, checker, "prepaymentPushBack", { id, reason: "too short" }, cfg), /at least 10 characters/);
    await assert.rejects(prepareCommand(s, maker, "prepaymentPushBack", { id, reason: remarks }, cfg), /Your role cannot perform this action/);
    // Not pushed back yet: nothing to resubmit.
    await assert.rejects(prepareCommand(s, maker, "prepaymentResubmit", { ...order, id }, cfg), /is not pushed back to the maker/);
    assert.equal(fake.state.writes, writes, "nothing written");
    assert.equal(db.requests[0].Zstatus, "01");

    // Push Back: the status and the remarks in one PATCH, with the checker and the time.
    const before = fake.state.requests.length;
    const { prepayment } = await prepareCommand(s, checker, "prepaymentPushBack", { id, reason: remarks }, cfg);
    assert.equal(prepayment.status, "04");
    const [[m, set, body], ...more] = writesOf(fake).slice(before);
    assert.deepEqual([m, set, body.Zstatus, body.ZapprRemarks, body.ChangedBy, more.length], ["PATCH", "LasPrePayTP", "04", remarks, "checker", 0]);
    assert.match(body.ChangedDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.match(body.ChangedTime, /^\d{2}:\d{2}:\d{2}$/);
    assert.deepEqual([db.receipt.ZbAmt, db.mainFlows.length], [2000, 0], "nothing posted, no receipt changed");

    // With the maker now: no decision on it, and no second request on its disbursement.
    await assert.rejects(prepareCommand(s, checker, "prepaymentApprove", { id }, cfg), /no longer pending/);
    await assert.rejects(prepareCommand(s, checker, "prepaymentReject", { id, reason: "The customer asked to hold it." }, cfg), /no longer pending/);
    await assert.rejects(prepareCommand(s, maker, "prepaymentSubmit", order, cfg), /has prepayment 1000000001 pushed back to the maker/);
    await assert.rejects(prepareCommand(s, checker, "prepaymentResubmit", { ...order, id }, cfg), /Your role cannot perform this action/);
    // The edit is worked out again like a new request.
    await assert.rejects(prepareCommand(s, maker, "prepaymentResubmit", { ...order, id, prepaymentAmount: 3000, total: 3000 }, cfg), /exceeds Available Excess Amount/);

    // Resubmit, edited: the same row rewritten (still 04), then set 01; the remarks stay.
    const second = { username: "maker2", role: "admin" };
    const again = fake.state.requests.length;
    const done = await prepareCommand(s, second, "prepaymentResubmit", { ...order, id, prepaymentAmount: 1500, total: 1500 }, cfg);
    assert.deepEqual([done.prepayment.prepaymentNo, done.prepayment.resubmitted], ["1000000001", true]);
    const rewrite = writesOf(fake).slice(again);
    assert.deepEqual(
      rewrite.map(([m, set, b]) => [m, set, b.Zstatus, b.ZprepayAmt, "ZapprRemarks" in b, "Zbukrs" in b || "CreatedBy" in b]),
      [
        ["PATCH", "LasPrePayTP", "04", 1500, false, false],
        ["PATCH", "LasPrePayTP", "01", undefined, false, false],
      ],
    );
    assert.equal(db.requests.length, 1, "the same request, no new row");
    assert.deepEqual(
      [db.requests[0].Zstatus, db.requests[0].ZprepayAmt, db.requests[0].ZtotalPrepayAmt, db.requests[0].ZapprRemarks, db.requests[0].CreatedBy, db.requests[0].ChangedBy],
      ["01", 1500, 1500, remarks, "maker", "maker2"],
    );
    await assert.rejects(prepareCommand(s, maker, "prepaymentResubmit", { ...order, id, prepaymentAmount: 1500, total: 1500 }, cfg), /is not pushed back to the maker/);

    // Back with the checker: never the maker who resubmitted it.
    await assert.rejects(prepareCommand(s, second, "prepaymentApprove", { id }, cfg), /You resubmitted this request/);
    const approved = await prepareCommand(s, checker, "prepaymentApprove", { id }, cfg);
    assert.equal(approved.prepayment.postedAmount, 1500);
    assert.deepEqual([db.requests[0].Zstatus, db.receipt.ZbAmt], ["02", 500]);
  } finally {
    await fake.close();
  }
});

test("Reject is final: a rejected request is not resubmitted", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway();
  try {
    const s = workspace();
    await prepareCommand(s, maker, "prepaymentSubmit", order, cfg);
    const id = "1000/1000000001";
    await prepareCommand(s, checker, "prepaymentReject", { id, reason: "The customer asked to hold the prepayment." }, cfg);
    await assert.rejects(prepareCommand(s, maker, "prepaymentResubmit", { ...order, id }, cfg), /is not pushed back to the maker/);
    await assert.rejects(prepareCommand(s, checker, "prepaymentPushBack", { id, reason: "Change the amount please." }, cfg), /no longer pending/);
    assert.deepEqual([db.requests[0].Zstatus, db.requests.length], ["03", 1]);
  } finally {
    await fake.close();
  }
});

test("when SAP does not save the remarks, Push Back and Reject change nothing: the request stays pending, without remarks", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  let refuse = true;
  const { fake, db, cfg } = await gateway({ refuseDecision: () => refuse && { status: 400, body: { error: { message: "Field ZAPPR_REMARKS cannot be saved" } } } });
  try {
    const s = workspace();
    await prepareCommand(s, maker, "prepaymentSubmit", order, cfg);
    const id = "1000/1000000001";
    await assert.rejects(prepareCommand(s, checker, "prepaymentPushBack", { id, reason: "Change the amount please." }, cfg), /did not record the decision .*ZAPPR_REMARKS/);
    await assert.rejects(prepareCommand(s, checker, "prepaymentReject", { id, reason: "The customer asked to hold it." }, cfg), /did not record the decision .*ZAPPR_REMARKS/);
    assert.deepEqual([db.requests[0].Zstatus, db.requests[0].ZapprRemarks], ["01", ""]);
    // Still pending, so still decidable once SAP saves.
    refuse = false;
    await prepareCommand(s, checker, "prepaymentPushBack", { id, reason: "Change the amount please." }, cfg);
    assert.deepEqual([db.requests[0].Zstatus, db.requests[0].ZapprRemarks], ["04", "Change the amount please."]);
  } finally {
    await fake.close();
  }
});

test("a resubmitted Custom Allocation rewrites its rows in place: fewer dues delete rows, more dues add rows to the same request; one that stops part-way is resubmitted again", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  let refuseFlip = () => false;
  const { fake, db, cfg } = await gateway({
    refuseDecision: (payload, method, at) => refuseFlip(payload, method, at) && { status: 400, body: { error: { message: "Entity is locked" } } },
  });
  try {
    const s = workspace();
    const custom = (allocations) => ({ ...order, method: "3", prepaymentAmount: allocations.reduce((t, a) => t + a.amount, 0), total: allocations.reduce((t, a) => t + a.amount, 0), allocations });
    const two = custom([
      { dueDate: "2026-11-01", flowType: "1110", amount: 500 },
      { dueDate: "2026-12-01", flowType: "1110", amount: 1000 },
    ]);
    await prepareCommand(s, maker, "prepaymentSubmit", two, cfg);
    const id = "1000/1000000001";
    await prepareCommand(s, checker, "prepaymentPushBack", { id, reason: "Only the November due, please." }, cfg);
    assert.deepEqual(db.requests.map((r) => r.Zstatus), ["04", "04"]);

    // One due: the second row is deleted first, then the first rewritten and set 01.
    let at = fake.state.requests.length;
    await prepareCommand(s, maker, "prepaymentResubmit", { ...custom([{ dueDate: "2026-11-01", flowType: "1110", amount: 1000 }]), id }, cfg);
    assert.deepEqual(writesOf(fake).slice(at).map(([m, set, b]) => [m, set, b?.Zstatus]), [["DELETE", "LasPrePayTP", undefined], ["PATCH", "LasPrePayTP", "04"], ["PATCH", "LasPrePayTP", "01"]]);
    assert.deepEqual(db.requests.map((r) => [r.ZprepaySnro, r.ZnewEndate, r.ZallocAmt, r.Zstatus]), [["1000000001", "2026-11-01", 1000, "01"]]);

    // Two dues again: a row is added with the request's key and Created stamp; its status
    // update fails once, so the request reads pushed back until resubmitted again.
    await prepareCommand(s, checker, "prepaymentPushBack", { id, reason: "Both dues after all, please." }, cfg);
    let once = true;
    refuseFlip = (payload, method, path) => once && payload?.Zstatus === "01" && path.includes("ZprepaySnro='1000000003'") && !(once = false);
    at = fake.state.requests.length;
    await assert.rejects(prepareCommand(s, maker, "prepaymentResubmit", { ...two, id }, cfg), /not resubmitted - .*Entity is locked.* still pushed back: resubmit it again/);
    const [, , added] = writesOf(fake).slice(at).find(([m]) => m === "POST");
    const first = db.requests[0];
    assert.deepEqual(
      [added.Zbukrs, added.ZdisburseRfha, added.ZprepayType, added.ZrecDate, added.ZeffDate, added.CreatedBy, added.CreatedDate, added.CreatedTime, added.ZnewEndate, added.Zstatus, added.ZapprRemarks],
      ["1000", "160496", "03", "2026-10-15", first.ZeffDate, "maker", first.CreatedDate, first.CreatedTime, "2026-12-01", "04", "Both dues after all, please."],
    );
    assert.deepEqual(db.requests.map((r) => r.Zstatus), ["01", "04"]);
    await assert.rejects(prepareCommand(s, checker, "prepaymentApprove", { id }, cfg), /no longer pending/, "a part-way Resubmit is not decided");
    await assert.rejects(prepareCommand(s, maker, "prepaymentSubmit", order, cfg), /pushed back to the maker/);

    await prepareCommand(s, maker, "prepaymentResubmit", { ...two, id }, cfg);
    assert.deepEqual(db.requests.map((r) => [r.ZprepaySnro, r.ZnewEndate, r.ZallocAmt, r.Zstatus]), [
      ["1000000001", "2026-11-01", 500, "01"],
      ["1000000003", "2026-12-01", 1000, "01"],
    ]);
    // One request of two lines for the checker, approved exactly as edited.
    const done = await prepareCommand(s, checker, "prepaymentApprove", { id }, cfg);
    // Its two lines' principal as one flow on the Prepayment Date (human, 2026-11-12).
    assert.deepEqual(done.prepayment.mainFlows.map((f) => [f.date, f.amount]), [["2026-10-15", 1500]]);
    assert.deepEqual(db.requests.map((r) => r.Zstatus), ["02", "02"]);
  } finally {
    await fake.close();
  }
});

/* An approved receipt SAP never allocated (T007 ZbAmt initial): its excess after the dues on or
   before the Prepayment Date can prepay (human, 2026-11-05); Approve keeps the dues' part on it. */
const neverAllocated = () => {
  const s = workspace();
  s.receipts = [{ ...s.receipts[0], amount: 1500, balance: 0, remaining: 1500 }];
  return s;
};

test("an approved receipt never allocated prepays its excess; Approve leaves the dues' part on it in SAP", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway({ receipt: { ZbAmt: 0 } });
  try {
    const s = neverAllocated();
    // 02-11-2026: the principal due of 01-11-2026 is a past due and still open, so the drawdown is refused whatever the
    // amount (human, 2026-12-10: blocked while any past due is not cleared), before anything is written.
    const writesBefore = (fake.state.requests || []).length;
    await assert.rejects(
      prepareCommand(s, maker, "prepaymentSubmit", { ...order, prepaymentDate: "2026-11-02", prepaymentAmount: 500, total: 500 }, cfg),
      /past dues that are not cleared/,
    );
    assert.equal((fake.state.requests || []).length, writesBefore, "the refusal writes nothing");
    // 20-10-2026: that due is still ahead, so the receipt's whole never-allocated excess (1,500) can prepay.
    const dated = { ...order, prepaymentDate: "2026-10-20" };
    await prepareCommand(s, maker, "prepaymentSubmit", { ...dated, prepaymentAmount: 500, total: 500 }, cfg);
    const before = fake.state.requests.length;
    await prepareCommand(s, checker, "prepaymentApprove", { id: "1000/1000000001" }, cfg);
    const writes = writesOf(fake).slice(before);
    // ZbAmt: the 1,500 it held less the 500 taken; not fully used.
    assert.deepEqual(writes[0], ["PATCH", "LasWebReceipt", { ZbAmt: 1000, ZaFull: false }]);
    assert.deepEqual(
      writes.filter(([m, set]) => m === "POST" && set === "MainFlow").map(([, , b]) => [b.PaymentDate, b.CalcDate, b.PaymentAmount]),
      [["2026-10-20", "2026-10-20", 500]],
    );
    assert.equal(db.receipt.ZbAmt, 1000);
  } finally {
    await fake.close();
  }
});

test("a receipt allocated in SAP after the request was raised is not reduced: Approve stops, nothing posted", async () => {
  process.env.SAP_DS4_100_NIIF_PASSWORD = "test-sap-password";
  const { fake, db, cfg } = await gateway({ receipt: { ZbAmt: 0 } });
  try {
    const s = neverAllocated();
    await prepareCommand(s, maker, "prepaymentSubmit", { ...order, prepaymentAmount: 1000, total: 1000 }, cfg);
    // Meanwhile SAP allocated it (LAS reads the receipt again from SAP when it refreshes).
    db.receipt.ZbAmt = 300;
    const before = fake.state.requests.length;
    await assert.rejects(prepareCommand(s, checker, "prepaymentApprove", { id: "1000/1000000001" }, cfg), /balance changed in SAP since it was read/);
    assert.deepEqual(writesOf(fake).slice(before), []);
    assert.equal(db.mainFlows.length, 0);
    assert.equal(db.requests[0].Zstatus, "01");
  } finally {
    await fake.close();
  }
});

/* SAP refused the 1108 flow without its calculation date (human, 2026-11-13: "Correct the
   calculation date / BAPI processing was terminated"): every flow carries CalcDate, its own
   date, as SAP keeps it on the deal's 1106 flow. One flow for all the principal: on the Prepayment
   Date (partial) or, for a full repayment (human, 2026-11-27, as the partial), on its Revised End
   Date, else the Prepayment Date. */
test("each 1108 flow carries its calculation date: the Prepayment Date (partial) or the Revised End Date (full)", () => {
  const d = { companyCode: "9990", disbursementNo: "70000067" };
  const flows = [
    { dueDate: "2027-01-13", amount: 5000.25 },
    { dueDate: "2027-02-13", amount: 3292.34 },
  ];
  const partial = buildMainFlows(undefined, d, { prepaymentType: PARTIAL, prepaymentDate: "2026-12-13", flows }, "LASPP1");
  assert.deepEqual(partial, [
    { CompanyCode: "9990", FinancialTransaction: "70000067", FlowType: "1108", PaymentDate: "2026-12-13", CalcDate: "2026-12-13", PaymentAmount: 8292.59, Assignment: "LASPP1" },
  ]);
  const full = buildMainFlows(undefined, d, { prepaymentType: FULL, prepaymentDate: "2026-12-13", revisedEndDate: "2026-12-15", flows }, "LASPP2");
  assert.deepEqual(
    full.map((f) => [f.PaymentDate, f.CalcDate, f.PaymentAmount]),
    [["2026-12-15", "2026-12-15", 8292.59]],
  );
  const fullNoEnd = buildMainFlows(undefined, d, { prepaymentType: FULL, prepaymentDate: "2026-12-13", flows }, "LASPP3");
  assert.deepEqual(
    fullNoEnd.map((f) => [f.PaymentDate, f.CalcDate, f.PaymentAmount]),
    [["2026-12-13", "2026-12-13", 8292.59]],
  );
});

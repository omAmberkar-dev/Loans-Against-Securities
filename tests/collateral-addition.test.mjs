import test from "node:test";
import assert from "node:assert/strict";
import { startFakeSap } from "./helpers/fake-sap.mjs";
import { prepareCollateralAddition } from "../server/controllers/collateral-addition.controller.mjs";
import { command } from "../server/services/index.mjs";
import { applicationFromSap, workspaceFromSap } from "../server/workspace/sap-workspace.mjs";

/*
 * Collateral added to an approved sanction (server/controllers/collateral-addition.controller.mjs,
 * human 2026-11-04): the maker's lines go to SAP's T003 and to TPI for pledging; the checker
 * approves them once TPI has pledged them, which makes their purchase deals and updates the
 * sanction's header; a rejection removes them. A fake SAP and a fake TPI only.
 */
const SANCTION = "LasSanction(CompanyCode='9990',SrNo='201')";
const NEW_LINE = "LasSanctionCollateral(CompanyCode='9990',SrNo='201',Security='700000457')";
const MASTER = [
  { id: "Stock/700000456", entitySet: "Stock", securityClass: "700000456", productType: "23C", lendable: true, ltvPercent: 50, longName: "HDFC Bank", isin: "INE040A01034" },
  { id: "Stock/700000457", entitySet: "Stock", securityClass: "700000457", productType: "23C", lendable: true, ltvPercent: 50, longName: "Reliance", isin: "INE002A01018" },
];
const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" };
const held = { productType: "23C", entitySet: "Stock", securityClass: "700000456", securityId: "Stock/700000456", name: "HDFC Bank", isin: "INE040A01034", quantity: 1000, unitValue: 1500, value: 1500000, ltvPercent: 50, maxLoanAmount: 750000, transaction: "71000016" };
const added = { productType: "23C", entitySet: "Stock", securityClass: "700000457", securityId: "Stock/700000457", name: "Reliance", isin: "INE002A01018", quantity: 100, unitValue: 1400, value: 140000, ltvPercent: 50, maxLoanAmount: 70000, transaction: "" };

/* The workspace as LAS builds it from SAP: sanction 100084 (Request Id 201), approved, its HDFC line
   with its purchase deal; `pending` adds the Reliance line SAP holds without one. */
const workspace = (pending = []) => {
  const lines = [
    { Security: "700000456", Quantity: 1000, CollateralValue: 1500, LtvPct: 50, MaxLoanAmount: 750000, PurTransaction: "71000016" },
    ...pending.map((l) => ({ Security: l.securityClass, Quantity: l.quantity, CollateralValue: l.unitValue, LtvPct: l.ltvPercent, MaxLoanAmount: l.maxLoanAmount, PurTransaction: "" })),
  ];
  const s = workspaceFromSap({
    applications: [
      { CompanyCode: "9990", SrNo: "201", Status: "02", SanctionNo: "100084", CustomerCode: "700000709", CustomerName: "Silveroak Engineering", Currency: "INR", RequestedAmount: 600000, CollateralValue: 1500000, LtvPct: 50, MaxLoanAmount: 750000, _Collateral: lines },
    ],
    securities: MASTER,
  });
  s.sapRows = { securities: MASTER };
  return s;
};
const tpiList = (lines) => ({ records: [{ companyCode: "9990", sanctionNo: "201", lines }] });
const tpiLine = (security, status) => ({ security, quantity: 100, status, statusDesc: status === "02" ? "Pledged" : "Initiated" });
const newLines = [{ productType: "23C", entitySet: "Stock", securityClass: "700000457", quantity: 100, collateralValue: 1400, ltvPercent: 50 }];

async function withSap({ sets = {}, respond }, fn) {
  // SAP numbers a line it saves (LineNum), as the real service answers the POST.
  const sap = await startFakeSap({ sets, respond: respond || (() => ({ status: 201, body: { LineNum: "10000040" } })) });
  const service = { ...sap.service, defaults: { TransactionType: "100", SecuritiesAccount: "1000", ValuationClass: "3", ValuationClassBy: { Stock: "7" } } };
  try {
    await fn({ sap, service });
  } finally {
    await sap.close();
  }
}
const deps = (service, over = {}) => ({
  lasSanction: () => service,
  securityDeal: () => service,
  secClass: () => service,
  lasSanc: () => service,
  demat: async () => ({ dematId: "IN30012345678901" }),
  read: async () => tpiList([tpiLine("700000456", "02")]),
  post: async () => ({ status: 201, answer: {} }),
  ...over,
});

test("the maker's lines go to T003 with no purchase deal, then to TPI under the sanction's Request Id, the new lines only", async () => {
  await withSap({}, async ({ sap, service }) => {
    const sent = [];
    const pre = await prepareCollateralAddition(workspace(), maker, "collateralAddition", { id: "9990/201", collateralLines: newLines }, deps(service, { post: async (b) => (sent.push(b), { status: 201 }) }));
    const writes = sap.state.requests;
    assert.equal(writes.length, 1);
    assert.equal(writes[0].method, "POST");
    assert.match(writes[0].path, /LasSanction\(CompanyCode='9990',SrNo='201'\)\/_Collateral$/);
    assert.equal(writes[0].payload.Security, "700000457");
    assert.equal(writes[0].payload.PurTransaction, undefined, "no purchase deal before the checker");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].SanctionNo, "201");
    assert.deepEqual(sent[0].Collateral.map((l) => l.ISIN), ["INE002A01018"], "only the added line");
    assert.equal(sent[0].Collateral[0].DematNumber, "IN30012345678901");
    // TPI requires each line's LineNo: the LineNum SAP gave the line just saved.
    assert.equal(sent[0].Collateral[0].LineNo, "10000040");
    assert.deepEqual(pre.collateralAddition.lines, ["700000457"]);
    // The rules then hold it pending on the workspace.
    const s = workspace();
    command(s, maker, "collateralAddition", { id: "9990/201", collateralLines: newLines }, pre);
    assert.equal(s.proposals[0].pendingCollateralLines.length, 1);
    assert.equal(s.proposals[0].collateralLines.length, 1, "it counts nowhere yet");
  });
});

// A security already on the sanction may be pledged again (human, 2026-11-12; T003 keyed by LineNum).
test("refused before anything is written: a pledge of the same security TPI has not finished", async () => {
  await withSap({}, async ({ sap, service }) => {
    await assert.rejects(
      prepareCollateralAddition(workspace(), maker, "collateralAddition", { id: "9990/201", collateralLines: newLines }, deps(service, { read: async () => tpiList([tpiLine("700000457", "01")]) })),
      (e) => e.status === 409 && /TPI is still pledging 700000457/.test(e.message),
    );
    await assert.rejects(
      prepareCollateralAddition(workspace([added]), maker, "collateralAddition", { id: "9990/201", collateralLines: newLines }, deps(service)),
      /still waiting for the checker/,
    );
    assert.equal((sap.state.requests || []).length, 0, "SAP untouched");
  });
});

test("SAP saving a line without a line number: never sent to TPI with a blank LineNo, the line removed again", async () => {
  const sets = { [NEW_LINE]: () => ({ status: 200, body: { "@odata.etag": "W/\"1\"" } }) };
  await withSap({ sets, respond: (p, url, method) => ({ status: method === "DELETE" ? 204 : 201, body: {} }) }, async ({ sap, service }) => {
    const sent = [];
    await assert.rejects(
      prepareCollateralAddition(workspace(), maker, "collateralAddition", { id: "9990/201", collateralLines: newLines }, deps(service, { post: async (b) => (sent.push(b), { status: 201 }) })),
      (e) => e.status === 502 && /without a line number for 700000457, and TPI requires one.*removed from SAP again/.test(e.message),
    );
    assert.equal(sent.length, 0, "nothing sent to TPI");
    assert.deepEqual(sap.state.requests.map((r) => r.method), ["POST", "DELETE"]);
  });
});

test("TPI refusing the pledging removes the added lines from SAP again", async () => {
  // The line SAP numbered is removed by its LineNum (T003's key).
  const NUMBERED_LINE = "LasSanctionCollateral(CompanyCode='9990',SrNo='201',LineNum='10000040')";
  const sets = { [NUMBERED_LINE]: () => ({ status: 200, body: { "@odata.etag": "W/\"1\"" } }) };
  await withSap({ sets, respond: (p, url, method) => ({ status: method === "DELETE" ? 204 : 201, body: method === "DELETE" ? {} : { LineNum: "10000040" } }) }, async ({ sap, service }) => {
    const refuse = async () => {
      throw Object.assign(new Error("TPI refused the pledging request (HTTP 422): bad ISIN"), { status: 422 });
    };
    await assert.rejects(
      prepareCollateralAddition(workspace(), maker, "collateralAddition", { id: "9990/201", collateralLines: newLines }, deps(service, { post: refuse })),
      /TPI did not take the pledging .* removed from SAP again/,
    );
    assert.deepEqual(sap.state.requests.map((r) => r.method), ["POST", "DELETE"]);
    assert.match(sap.state.requests[1].path, /LineNum='10000040'/);
  });
});

test("the checker approves only once TPI has pledged every added line", async () => {
  await withSap({}, async ({ sap, service }) => {
    const initiated = deps(service, { read: async () => tpiList([tpiLine("700000456", "02"), tpiLine("700000457", "01")]) });
    await assert.rejects(
      prepareCollateralAddition(workspace([added]), checker, "collateralAdditionDecide", { id: "9990/201", decision: "Approve" }, initiated),
      (e) => e.status === 409 && /TPI has not pledged 700000457 yet/.test(e.message),
    );
    await assert.rejects(
      prepareCollateralAddition(workspace([added]), checker, "collateralAdditionDecide", { id: "9990/201", decision: "Approve" }, deps(service)),
      (e) => e.status === 409 && /TPI holds no pledging for 700000457/.test(e.message),
    );
    assert.equal((sap.state.requests || []).length, 0);
  });
});

test("Approve: the purchase deal made and recorded on the line, then the header's totals over every line", async () => {
  const sets = {
    [SANCTION]: () => ({ status: 200, body: { "@odata.etag": "W/\"h\"", _Collateral: [{ Security: "700000456", PurTransaction: "71000016" }, { Security: "700000457", PurTransaction: "" }] } }),
    [NEW_LINE]: () => ({ status: 200, body: { "@odata.etag": "W/\"1\"" } }),
  };
  const respond = (payload, url, method) =>
    /SecurityDeal$/.test(url.pathname)
      ? { status: 201, body: { FinancialTransaction: "0000071000099", CompanyCode: "9990", ProductType: "23C", NumberOfUnits: 100 } }
      : { status: 204, body: {} };
  await withSap({ sets, respond }, async ({ sap, service }) => {
    const pledged = deps(service, { read: async () => tpiList([tpiLine("700000456", "02"), tpiLine("700000457", "02")]) });
    const pre = await prepareCollateralAddition(workspace([added]), checker, "collateralAdditionDecide", { id: "9990/201", decision: "Approve" }, pledged);
    assert.deepEqual(pre.securityDeals, [{ securityClass: "700000457", number: "0000071000099" }]);
    const [deal, line, header] = sap.state.requests;
    assert.equal(deal.payload.SecurityClass, "700000457");
    assert.equal(deal.payload.Partner, "700000709");
    assert.equal(line.method, "PATCH");
    assert.match(line.path, /Security='700000457'/);
    assert.equal(line.payload.PurTransaction, "0000071000099");
    assert.equal(header.method, "PATCH");
    assert.match(header.path, /LasSanction\(CompanyCode='9990',SrNo='201'\)$/);
    assert.equal(header.payload.CollateralValue, 1640000, "both lines' value");
    assert.equal(header.payload.MaxLoanAmount, 820000);
    assert.equal(header.payload.Status, "02", "still approved");
    const s = workspace([added]);
    command(s, checker, "collateralAdditionDecide", { id: "9990/201", decision: "Approve" }, pre);
    assert.equal(s.proposals[0].collateralLines.length, 2);
    assert.equal(s.proposals[0].collateralLines[1].transaction, "0000071000099");
    assert.deepEqual(s.proposals[0].pendingCollateralLines, []);
  });
});

test("Reject needs a reason and removes the added lines from SAP", async () => {
  const sets = { [NEW_LINE]: () => ({ status: 200, body: { "@odata.etag": "W/\"1\"" } }) };
  await withSap({ sets, respond: () => ({ status: 204, body: {} }) }, async ({ sap, service }) => {
    await assert.rejects(
      prepareCollateralAddition(workspace([added]), checker, "collateralAdditionDecide", { id: "9990/201", decision: "Reject", remarks: "no" }, deps(service)),
      /at least 10 characters/,
    );
    const pre = await prepareCollateralAddition(workspace([added]), checker, "collateralAdditionDecide", { id: "9990/201", decision: "Reject", remarks: "Wrong security pledged" }, deps(service));
    assert.deepEqual(pre.removed, ["700000457"]);
    assert.equal(sap.state.requests.length, 1);
    assert.equal(sap.state.requests[0].method, "DELETE");
    // The maker may not decide it.
    await assert.rejects(
      prepareCollateralAddition(workspace([added]), maker, "collateralAdditionDecide", { id: "9990/201", decision: "Reject", remarks: "Wrong security pledged" }, deps(service)),
      /role cannot/i,
    );
  });
});

test("SAP's rows: a line with no purchase deal on an approved sanction is added collateral awaiting approval", () => {
  const row = (lines, Status = "02") => ({ CompanyCode: "9990", SrNo: "201", Status, CustomerCode: "700000709", _Collateral: lines });
  const dealt = { Security: "700000456", Quantity: 1000, CollateralValue: 1500, LtvPct: 50, MaxLoanAmount: 750000, PurTransaction: "71000016" };
  const fresh = { Security: "700000457", Quantity: 100, CollateralValue: 1400, LtvPct: 50, MaxLoanAmount: 70000, PurTransaction: "" };
  const p = applicationFromSap(row([dealt, fresh]));
  assert.deepEqual(p.collateralLines.map((l) => l.securityClass), ["700000456"]);
  assert.deepEqual(p.pendingCollateralLines.map((l) => l.securityClass), ["700000457"]);
  // Approved before purchase deals were recorded: none has one, every line counts.
  assert.equal(applicationFromSap(row([{ ...dealt, PurTransaction: "" }, fresh])).pendingCollateralLines.length, 0);
  // Pending (01): lines get their deals at the checker's approval; none is an addition.
  assert.equal(applicationFromSap(row([dealt, fresh], "01")).pendingCollateralLines.length, 0);
});

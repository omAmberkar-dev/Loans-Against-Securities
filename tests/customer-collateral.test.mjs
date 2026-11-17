import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startFakeSap } from "./helpers/fake-sap.mjs";

/*
 * The collateral the portal's journey carries (integrations/customer-collateral.mjs), through the
 * real request pipeline against a stand-in SAP gateway and a temporary collateral monitor store:
 * each sanction's T003 lines with their figures and pledge status, the summary, the monitor's
 * status, the additions awaiting the checker, another customer's collateral never shown, and a
 * T003, master or monitor failure leaving the journey a 200 with collateralAvailable false.
 */
const KEY = "test-collateral-key";
let expandFailure = null; // { status, body } LasSanction answers when asked for _Collateral
let masterFailure = false;

const line = (lineNo, security, quantity, unit, ltv, deal) => ({
  LineNum: lineNo,
  Security: security,
  Quantity: String(quantity),
  CollateralValue: String(unit),
  LtvPct: String(ltv),
  MaxLoanAmount: String(Math.round(quantity * unit * ltv) / 100),
  PurTransaction: deal,
  CreatedBy: "FS_DEV",
});
const sanction = (srNo, status, customer, collateral, extra = {}) => ({
  CompanyCode: "1000",
  SrNo: srNo,
  Status: status,
  CustomerCode: customer,
  CustomerName: customer === "100440" ? "Osprey Security Solutions" : "Kestrel Traders",
  CustomerType: "Corporate",
  LoanType: "LAS",
  RequestedAmount: "500000.00",
  Currency: "INR",
  StartDate: "2026-09-01",
  EndDate: "2027-08-31",
  ProposalDate: "2026-08-25",
  SanctionNo: status === "02" ? `1004${srNo}` : "",
  CreatedDate: "2026-08-25",
  CreatedTime: "10:00:00",
  CreatedBy: "FS_DEV",
  ChangedDate: "2026-08-28",
  ChangedTime: "11:00:00",
  ChangedBy: "FS_DEV",
  _Collateral: collateral,
  ...extra,
});
/* Osprey (portal 84): 11 approved, two held lines and one added awaiting the checker; 12 pending.
   Kestrel (portal 85): 21 approved, its own line. */
const SANCTIONS = [
  sanction("11", "02", "100440", [line("1", "300041", 100, 2000, 50, "23000285"), line("2", "300042", 10, 1500, 60, "23000286"), line("3", "300043", 5, 1000, 40, "")]),
  sanction("12", "01", "100440", [line("1", "300041", 20, 2000, 50, "")], { CreatedDate: "2026-10-20" }),
  sanction("21", "02", "100500", [line("1", "300099", 999, 777, 50, "23000999")]),
];
const v4 = (value) => ({ status: 200, body: { value } });
const sap = await startFakeSap({
  existing: [
    { BusinessPartner: "100440", BusinessPartnerIDByExtSystem: "PORTAL-84" },
    { BusinessPartner: "100500", BusinessPartnerIDByExtSystem: "PORTAL-85" },
  ],
  sets: {
    LasSanction: (url) => (expandFailure && url.searchParams.get("$expand") ? expandFailure : v4(url.searchParams.get("$expand") ? SANCTIONS : SANCTIONS.map(({ _Collateral, ...r }) => r))),
    LasDrawdown: () => v4([]),
    FlowType: () => v4([]),
    Bond: () => (masterFailure ? { status: 500, body: { error: { message: "T002 dump" } } } : v4([{ SecurityClass: "300041", LongName: "NIIF Infra Bond 2030", Isin: "INE000A01011", Ltv: "50", Status: "1" }])),
    InvestmentCertificate: () => v4([]),
    Stock: () => v4([]),
  },
});
const dir = mkdtempSync(path.join(tmpdir(), "las-collateral-"));
const store = path.join(dir, "collateral-monitoring.json");
process.env.COLLATERAL_MONITOR_STORE = store;
process.env.SAP_SERVICES_CONFIG = path.join(dir, "sap-services.json");
process.env.SAP_DS4_100_NIIF_PASSWORD = "FourthSignal@0508";
process.env.PORTAL_JOURNEY_KEY = KEY;
const service = (name) => ({ kind: "odata", auth: "sap-ds4", client: "100", tlsVerify: false, timeoutMs: 2000, base: `${sap.base}/${name}` });
writeFileSync(
  process.env.SAP_SERVICES_CONFIG,
  JSON.stringify({
    auth: { "sap-ds4": { kind: "basic", systemId: "TEST", user: "test", passwordEnv: "SAP_DS4_100_NIIF_PASSWORD" } },
    services: { bp: service("bp"), lasSanction: service("lasSanction"), lasDrawdown: service("lasDrawdown"), trmMaster: service("trmMaster"), trmSecClass: service("trmSecClass") },
  }),
);
const writeStore = (data) => writeFileSync(store, JSON.stringify({ version: 1, events: [], runs: [], audit: [], ...data }));
const run = (dateKey, results) => ({ runId: `CSR-${dateKey}`, dateKey, status: "Completed", results });
const { handleRequest } = await import("../server/app.mjs");
const las = createServer(handleRequest);
await new Promise((r) => las.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${las.address().port}/api/customer-portal`;
test.after(() => {
  las.close();
  sap.close();
});
test.beforeEach(() => writeStore({}));
const call = (portalId) => fetch(`${base}/journey?portalId=${portalId}`, { headers: { "X-Portal-Key": KEY } });
const journey = async (portalId) => {
  const r = await call(portalId);
  assert.equal(r.status, 200);
  return r.json();
};

test("each sanction carries its T003 lines, with the master's name and the line's own figures", async () => {
  const j = await journey(84);
  assert.equal(j.collateralAvailable, true);
  const s11 = j.sanctions.find((s) => s.id === "1000-11");
  assert.deepEqual(s11.collateral[0], {
    lineNo: "1",
    security: "NIIF Infra Bond 2030",
    securityClass: "300041",
    isin: "INE000A01011",
    quantity: 100,
    unitValue: 2000,
    value: 200000,
    ltvPct: 50,
    maxLoanAmount: 100000,
    currency: "INR",
    pledgeStatus: "Pledged",
    dealNo: "23000285",
  });
  // Not in the master: the class stands for its name.
  assert.equal(s11.collateral[1].security, "300042");
  assert.equal(s11.collateral[1].isin, "");
  assert.equal(s11.collateral[1].value, 15000);
  assert.equal(s11.collateral[1].maxLoanAmount, 9000);
});

test("pledge status: held lines Pledged, an addition or an undecided application Pending", async () => {
  const j = await journey(84);
  const s11 = j.sanctions.find((s) => s.id === "1000-11");
  assert.deepEqual(s11.collateral.map((l) => [l.lineNo, l.pledgeStatus, l.dealNo]), [["1", "Pledged", "23000285"], ["2", "Pledged", "23000286"], ["3", "Pending", ""]]);
  const s12 = j.sanctions.find((s) => s.id === "1000-12");
  assert.deepEqual(s12.collateral.map((l) => l.pledgeStatus), ["Pending"]);
  assert.deepEqual(j.collateralRequests, [
    { id: "1000-11-addition", type: "Addition", sanctionNo: "100411", status: "Pending", createdAt: "", lines: [s11.collateral[2]] },
  ]);
});

test("the summary adds the approved sanctions' held lines; no monitoring yet leaves its keys empty", async () => {
  const j = await journey(84);
  assert.deepEqual(j.collateralSummary, {
    currency: "INR",
    totalValue: 215000,
    eligibleLoanAmount: 109000,
    sanctionedAmount: 500000,
    outstanding: null,
    ltvPct: null,
    status: "",
    shortfallAmount: null,
    asOf: null,
  });
});

test("the collateral monitor's status, outstanding and shortfall reach the summary", async () => {
  writeStore({ runs: [run("2026-11-15", [{ loanKey: "1000/11", outcome: "Sufficient", outstanding: 80000, eligibleValue: 109000, shortfall: 0 }])] });
  let s = (await journey(84)).collateralSummary;
  assert.deepEqual([s.status, s.outstanding, s.shortfallAmount, s.asOf, s.ltvPct], ["OK", 80000, 0, "2026-11-15", null]);

  const event = { id: "CSF-1000-11-20261116", loanKey: "1000/11", resolvedAt: "", initialNotifiedAt: "", history: [{ complete: true }], outstanding: 120000, shortfall: 11000, currentValue: 200000, valuationDate: "2026-11-16" };
  writeStore({ events: [event], runs: [run("2026-11-16", [{ loanKey: "1000/11", outcome: "Shortfall", outstanding: 120000, eligibleValue: 109000, shortfall: 11000 }])] });
  s = (await journey(84)).collateralSummary;
  assert.deepEqual([s.status, s.outstanding, s.shortfallAmount, s.asOf, s.ltvPct], ["Shortfall", 120000, 11000, "2026-11-16", 60]);

  writeStore({ events: [{ ...event, initialNotifiedAt: "2026-11-16T13:00:00Z" }], runs: [run("2026-11-16", [])] });
  assert.equal((await journey(84)).collateralSummary.status, "Margin call");
  // Kestrel's journey never sees Osprey's monitoring.
  assert.equal((await journey(85)).collateralSummary.status, "");
});

test("a T003 read SAP refuses leaves the journey a 200, without collateral and saying so", async (t) => {
  expandFailure = { status: 500, body: { error: { message: "ZFS_LAS_WEB_T003 dump" } } };
  t.after(() => (expandFailure = null));
  t.mock.method(console, "error", () => {});
  const j = await journey(84);
  assert.equal(j.collateralAvailable, false);
  assert.equal(j.sanctions.length, 2);
  assert.ok(j.sanctions.every((s) => Array.isArray(s.collateral) && s.collateral.length === 0));
  assert.ok(!JSON.stringify(j).includes("ZFS_"));
});

test("an unreadable monitor store leaves the journey a 200, with the lines and collateralAvailable false", async (t) => {
  writeFileSync(store, "{ not json");
  t.mock.method(console, "error", () => {});
  const j = await journey(84);
  assert.equal(j.collateralAvailable, false);
  assert.equal(j.sanctions.find((s) => s.id === "1000-11").collateral.length, 3);
  assert.deepEqual([j.collateralSummary.status, j.collateralSummary.outstanding], ["", null]);
});

test("an unreadable collateral master leaves the class as the name", async (t) => {
  masterFailure = true;
  t.after(() => (masterFailure = false));
  t.mock.method(console, "error", () => {});
  const j = await journey(84);
  assert.equal(j.collateralAvailable, true);
  assert.equal(j.sanctions.find((s) => s.id === "1000-11").collateral[0].security, "300041");
});

test("another customer's collateral never appears", async () => {
  const osprey = JSON.stringify(await journey(84));
  for (const leak of ["300099", "23000999", "Kestrel"]) assert.ok(!osprey.includes(leak), `leaked ${leak}`);
  const k = await journey(85);
  assert.deepEqual(k.sanctions.map((s) => s.collateral.map((l) => l.securityClass)), [["300099"]]);
  assert.equal(k.collateralSummary.totalValue, 776223);
  assert.deepEqual(k.collateralRequests, []);
  for (const leak of ["300041", "23000285", "Osprey", "FS_DEV"]) assert.ok(!JSON.stringify(k).includes(leak), `leaked ${leak}`);
});

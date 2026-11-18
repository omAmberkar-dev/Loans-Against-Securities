import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";
import { STATUS, compareValuation, summarise } from "../src/pages/reports/limitMonitoring/model.js";
import { loadLimitMonitoring } from "../src/pages/reports/limitMonitoring/source.js";

/* What the Limit Monitoring Report sent besides its own run's same-day alerts (human, 2026-11-11:
   running the report triggers them, POST /api/limit-monitoring/report-run). */
const sentBesidesReport = (a) => a.asked.filter(([m, url]) => m !== "GET" && url !== "/api/limit-monitoring/report-run");

/*
 * Reports & audit (human, 2026-11-04), in an in-memory DOM with a fake server (no SAP): the five
 * tiles and where each leads (#reports/<id>), the breadcrumb back, the other pages' links (the
 * Collateral shortfall monitoring page removed, #risk now the Limit Monitoring Report); the list
 * reports on the DPD report's layout (criteria, KPI cards, totals), read-only; the Limit
 * Monitoring Report on the live valuation (GET /api/collateral-monitoring/live): the comparison's enabled and
 * disabled Action, the buttons in a column of their own, the three-option pop-up and where Do
 * Prepayment and Pledge Extra Collateral lead; search, sort and pages; no console errors.
 */
const bundle = build({
  entryPoints: ["src/main.jsx"],
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

/* ── Fixtures, as the server shapes them ───────────────────────────────────────────────── */

const line = (Security, Quantity, CollateralValue, over = {}) => ({ Security, Transaction: "", Quantity, CollateralValue, LtvPct: 50, MaxLoanAmount: (Quantity * CollateralValue) / 2, ...over });
const sanction = (SrNo, Status, SanctionNumber, CollateralLines, over = {}) => ({
  id: `${over.CompanyCode || "1000"}/${SrNo}`,
  CompanyCode: "1000",
  SrNo,
  SanctionNumber,
  Status,
  ApplicationId: "",
  BusinessPartner: "0700001001",
  BusinessPartnerDescription: `Partner ${SrNo}`,
  SanctionName: `Sanction ${SrNo}`,
  ProductCategory: "Equity Shares",
  LoanType: "LAS",
  LimitAmount: 500000,
  UtilizedAmount: 100000,
  AvailableAmount: 400000,
  LtvPct: 50,
  StartDate: "2026-09-01",
  EndDate: "2027-08-31",
  CreatedOn: "2026-09-01",
  CollateralLines,
  ...over,
});
/* GET /api/sanctions for the list reports: two approved (two company codes, two customers), one
   rejected, one pending. */
const LIST_SANCTIONS = [
  sanction("101", "02", "100500", [line("TEST-CLASS-1", 100, 2500), line("TEST-CLASS-2", 40, 3000)]),
  sanction("102", "03", "", [line("TEST-CLASS-3", 10, 500)]),
  sanction("103", "01", "", [line("TEST-CLASS-4", 10, 500)]),
  sanction("104", "02", "100510", [line("TEST-CLASS-1", 20, 2500)], {
    CompanyCode: "2000",
    BusinessPartner: "0700001002",
    BusinessPartnerDescription: "Partner 104",
    LimitAmount: 300000,
    LtvPct: 40,
    CreatedOn: "2026-10-15",
  }),
];
/* GET /api/sap/collateral-master, the collateral master (ZFS_LAS_WEB_T002) as the server shapes
   it (security-class.mjs readCollateralMaster): two issuers, three classes with an LTV, one without. */
const cls = (securityClass, entitySet, entityLabel, issuer, issuerName, ltvPercent, issueStart, over = {}) => ({
  id: `${entitySet}/${securityClass}`, entitySet, entityLabel, securityClass, productCategory: "", productType: "23C",
  shortName: `Short ${securityClass}`, longName: `Security ${securityClass}`, issuer, issuerName, issueStart, nominalValue: 1000,
  currency: "INR", status: "", isin: `INE${securityClass}01`, ltvPercent, lendable: ltvPercent != null, ...over,
});
const T002 = [
  cls("400117", "Stock", "Stock", "0700003001", "Issuer A", 50, "2026-01-10"),
  cls("400118", "Stock", "Stock", "0700003001", "Issuer A", 40, "2026-03-01"),
  cls("200300", "Bond", "Bond", "0700003002", "Issuer B", 60, "2025-06-01", { productType: "23D" }),
  cls("200301", "Bond", "Bond", "0700003002", "Issuer B", null, "2026-05-01", { productType: "23D" }),
];
/* GET /api/sap/drawdowns: pending and approved, two customers and two value dates. */
const drawdown = (srNo, over) => ({
  id: `1000/${srNo}`,
  srNo,
  requestId: "",
  transactionNo: "",
  sanctionNo: "100500",
  companyCode: "1000",
  businessPartner: "0700001001",
  bpName: "Partner 101",
  productType: "",
  startDate: "2026-10-01",
  endDate: "2027-08-31",
  amount: 75000,
  currency: "INR",
  interestCategory: "1",
  status: "Pending",
  facility: {},
  ...over,
});
const DRAWDOWNS = [
  drawdown("00000042", { requestId: "R-TEST-1" }),
  drawdown("00000043", { status: "Approved", amount: 25000, transactionNo: "1000000123", startDate: "2026-10-20", businessPartner: "0700001002", bpName: "Partner 104" }),
];

/* The Limit Monitoring Report's twelve approved facilities, valued live: [previous, updated]
   eligible values; null: none. The first three's previous value is a stored run's, the others'
   SAP's value at sanction. */
const VALUES = [
  [100000, 90000], // 1 fell (its application P2026-001 was returned to the maker)
  [50000, 60000], // 2 rose
  [70000, 70000], // 3 held
  [80000, null], // 4 FSDB has no price now
  [null, 40000], // 5 no value at sanction
  [120000, 100000], // 6 fell (P2026-002, approved)
  [30000, 25000], // 7 fell
  [20000, 21000],
  [90000, 85000], // 9 fell
  [10000, 12000],
  [15000, 15500],
  [60000, 60000],
];
// Their T003 lines: CollateralValue such that quantity × it × 50% is the value at sanction (VALUES[i][0]).
const MONITORED = VALUES.map(([was], i) =>
  sanction(String(201 + i), "02", String(100601 + i), [line(`TEST-CLASS-${i + 1}`, 10 * (i + 1), was == null ? null : (was * 2) / (10 * (i + 1)))], {
    BusinessPartner: `07000020${String(i + 1).padStart(2, "0")}`,
    BusinessPartnerDescription: `Customer ${i + 1}`,
    CreatedOn: `2026-10-${String(11 + i).padStart(2, "0")}`,
    ApplicationId: i === 0 ? "P2026-001" : i === 5 ? "P2026-002" : "",
    // The sanctioned amount (T001 RequestedAmount): the max loan at sanction; 0 (none in SAP) for 5.
    LimitAmount: was ?? 0,
  }),
);
const LIVE = {
  date: "2026-11-04",
  valuedAt: "2026-11-04T10:00:00.000Z",
  errors: [],
  loans: VALUES.map(([was, now], i) => ({
    loanKey: `1000/${201 + i}`,
    companyCode: "1000",
    srNo: String(201 + i),
    sanctionNo: String(100601 + i),
    customerNo: `7000020${String(i + 1).padStart(2, "0")}`,
    customerName: `Customer ${i + 1}`,
    applicationId: i === 0 ? "P2026-001" : i === 5 ? "P2026-002" : `P-OTHER-${i + 1}`,
    lines: [
      {
        security: `TEST-CLASS-${i + 1}`,
        name: i === 0 ? "Test Security One" : `Security ${i + 1}`,
        isin: `INE000TEST${i + 1}`,
        quantity: 10 * (i + 1),
        ltvPercent: 50,
        price: now == null ? null : (now * 2) / (10 * (i + 1)),
        priceTimeIst: now == null ? "" : "2026-11-04 15:25:00",
        creationPrice: was == null ? null : (was * 2) / (10 * (i + 1)),
        creationQuantity: 10 * (i + 1),
        creationLtv: 50,
        // As SAP stores them on the T003 line.
        creationTotal: was == null ? null : was * 2,
        creationMaxLoan: was,
      },
    ],
    previous: i < 3 ? { value: was, basis: "run", date: "2026-11-03", runId: "CSR-20261103-BBBBBB" } : { value: was, basis: "sanction", date: `2026-10-${String(11 + i).padStart(2, "0")}`, runId: "" },
    updated:
      now == null
        ? { value: null, basis: "pledged", valuedAt: "", failure: `Valuation unavailable for INE000TEST${i + 1}.` }
        : { value: now, basis: i % 2 ? "sanction" : "pledged", valuedAt: "2026-11-04 15:25:00", failure: "" },
  })),
};

const EMPTY_PREPAYMENT_BOOK = { disbursements: [], flows: [], receipts: [], requests: [], pending: [] };
async function openApp(hash = "reports", role = "checker", { sanctions = LIST_SANCTIONS, live = () => LIVE, book = EMPTY_PREPAYMENT_BOOK, receipts = [] } = {}) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => errors.push(String(e?.message || e)));
  virtualConsole.on("error", (...a) => errors.push(a.map(String).join(" ")));
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: `http://localhost/#${hash}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole,
  });
  const asked = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    asked.push([init?.method || "GET", url]);
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") {
      const s = snapshot(seed());
      // P2026-001 is back with the maker for correction, with one collateral line.
      Object.assign(s.proposals.find((p) => p.id === "P2026-001"), {
        returned: true,
        stage: 10,
        approvedBy: null,
        sanctionNo: "",
        companyCode: "1000",
        collateralLines: [{ productType: "23C", entitySet: "EQ", securityClass: "TEST-CLASS-1", quantity: 10, unitValue: 1000, ltvPercent: 50 }],
      });
      return ok({ ...s, receipts: [...(s.receipts || []), ...receipts], sanctions: { records: sanctions } });
    }
    if (url === "/api/sap/drawdowns") return ok({ records: DRAWDOWNS });
    if (url === "/api/sap/collateral-master") return ok({ records: T002 });
    if (url.startsWith("/api/collateral-monitoring/live")) {
      const answer = await live(url);
      return answer?.status ? answer : ok(answer);
    }
    if (url.startsWith("/api/sap/prepayment-book")) return ok(book);
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "1000", name: "Test Co" }] });
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const pause = (ms = 20) => new Promise((r) => setTimeout(r, ms));
  async function until(fn, what = "") {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  }
  const tile = (id) => doc.querySelector(`.report-tile[data-report="${id}"]`);
  const table = (name) => doc.querySelector(`table[aria-label="${name}"]`);
  const rows = (name) => [...(table(name)?.querySelectorAll("tbody tr") || [])];
  const cells = (name) => rows(name).map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
  const heads = (name) => [...(table(name)?.querySelectorAll("thead th") || [])].map((th) => th.textContent);
  const totals = (name) => [...(table(name)?.querySelectorAll("tfoot td") || [])].map((td) => td.textContent);
  const button = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const dialog = () => doc.querySelector('[role="dialog"]');
  const crumb = () => doc.querySelector('.report-crumb [aria-current="page"]')?.textContent;
  const facts = () => Object.fromEntries([...doc.querySelectorAll(".dpd-facts > div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]));
  const setValue = (el, value) => {
    const proto = el.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  };
  const field = (label) => doc.querySelector(`[aria-label="${label}"]`);
  const type = (label, value) => setValue(field(label), value);
  const close = () => dom.window.close();
  return { dom, doc, errors, asked, until, pause, tile, table, rows, cells, heads, totals, button, dialog, crumb, facts, field, type, setValue, close };
}

const TILES = [
  ["dpd", "DPD Report", "Monitor overdue instalments and days past due."],
  ["collateral-list", "Collateral List", "View and track pledged collateral details."],
  ["sanction-list", "Sanction List", "View approved loan sanctions and facility details."],
  ["drawdown-list", "Drawdown List", "View loan disbursement transactions."],
  ["receipt-list", "Receipt List", "View every receipt recorded and its approval status."],
  ["collection-list", "Collection List", "View the money collected and what is left to allocate."],
  ["allocation-list", "Allocation List", "View which receipt paid which due, line by line."],
];

/* Three receipts of customer 0700001001 (amounts in rupees, as the workspace holds them): one
   pending, one approved and partly allocated, one fully allocated over two dues (T013 lines). */
const RECEIPTS = [
  { id: "1000/10000001", srNo: "10000001", companyCode: "1000", customerCode: "0700001001", customerName: "Partner 101", sanctionNo: "100501", disbursementNo: "", purpose: "08", utrType: "R", utrNo: "UTR-PENDING", date: "2026-11-01", amount: 5000, balance: 0, remaining: 5000, status: "Pending", createdBy: "maker", allocations: [], allocationHistory: [] },
  { id: "1000/10000002", srNo: "10000002", companyCode: "1000", customerCode: "0700001001", customerName: "Partner 101", sanctionNo: "100501", disbursementNo: "", purpose: "08", utrType: "N", utrNo: "UTR-PART", date: "2026-11-02", amount: 10000, balance: 4000, remaining: 4000, unallocated: 4000, status: "Approved", createdBy: "maker", approvedBy: "checker", allocations: [], allocationHistory: [{ allocationNo: "5001", date: "2026-11-03", sanctionNo: "100501", disbursementNo: "70000034", flowType: "1200", flowName: "Interest", payDate: "2026-10-31", amount: 6000, dueAmount: 6000, dueBalance: 0, by: "checker" }] },
  { id: "1000/10000003", srNo: "10000003", companyCode: "1000", customerCode: "0700001001", customerName: "Partner 101", sanctionNo: "100501", disbursementNo: "", purpose: "06", utrType: "R", utrNo: "UTR-FULL", date: "2026-11-03", amount: 2500, balance: 0, remaining: 0, unallocated: 0, status: "Allocated", createdBy: "maker", approvedBy: "checker", allocatedOn: "2026-11-03", allocations: [], allocationHistory: [
    { allocationNo: "5002", date: "2026-11-03", sanctionNo: "100501", disbursementNo: "70000035", flowType: "1200", flowName: "Interest", payDate: "2026-11-30", amount: 500, dueAmount: 500, dueBalance: 0, by: "checker" },
    { allocationNo: "5002", date: "2026-11-03", sanctionNo: "100501", disbursementNo: "70000035", flowType: "1110", flowName: "Principal", payDate: "2026-11-30", amount: 2000, dueAmount: 5000, dueBalance: 3000, by: "checker" },
  ] },
];

/* ── The rule and the data layer, on their own ─────────────────────────────────────────── */

test("compareValuation: lower → action, equal or higher → none, a value missing → unknown", () => {
  assert.deepEqual(compareValuation(1000, 900), { status: STATUS.action, difference: -100 });
  assert.deepEqual(compareValuation(1000, 1000), { status: STATUS.none, difference: 0 });
  assert.deepEqual(compareValuation(1000, 1200.5), { status: STATUS.none, difference: 200.5 });
  assert.deepEqual(compareValuation("1,000", "999.99"), { status: STATUS.action, difference: -0.01 });
  assert.equal(compareValuation(0.3, 0.1 + 0.2).status, STATUS.none, "floating-point noise is not a fall");
  for (const [a, b] of [[null, 900], [1000, null], [undefined, 1], [1, ""], ["n/a", 5]])
    assert.deepEqual(compareValuation(a, b), { status: STATUS.unknown, difference: null }, `${a} → ${b}`);
  assert.deepEqual(
    summarise([
      { previousCollateralValue: 10, updatedCollateralValue: 5 },
      { previousCollateralValue: 10, updatedCollateralValue: 10 },
      { previousCollateralValue: 10, updatedCollateralValue: null },
    ]),
    { total: 3, decreased: 1, action: 1, none: 1 },
  );
});

test("the Limit Monitoring source: the live valuation, with SAP's sanction for the LTV and date; the sample data is gone", async (t) => {
  assert.ok(!existsSync("src/pages/reports/limitMonitoring/sample.js"));
  const real = globalThis.fetch;
  t.after(() => (globalThis.fetch = real));
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(url);
    return { ok: true, status: 200, json: async () => (url.startsWith("/api/collateral-monitoring/live") ? LIVE : { records: [] }) };
  };
  const r = await loadLimitMonitoring({ sanctions: { records: MONITORED } });
  assert.deepEqual(asked, ["/api/collateral-monitoring/live"], "the sanctions come with the workspace; nothing else is read");
  await loadLimitMonitoring({ sanctions: { records: MONITORED } }, { fresh: true });
  assert.equal(asked[1], "/api/collateral-monitoring/live?fresh=1", "Refresh values again");
  assert.equal(r.source, "sap");
  assert.equal(r.valuedAt, "2026-11-04 15:25:00");
  assert.deepEqual(r.previousBases, { run: 3, sanction: 9 });
  // One record per collateral line (one each here), its prices at creation and now (human, 2026-11-04).
  assert.equal(r.records.length, 12);
  const [first, , , notValued, noBefore] = r.records;
  assert.deepEqual(
    {
      id: first.id,
      classId: first.classId,
      facilityId: first.facilityId,
      previous: first.previousCollateralValue,
      updated: first.updatedCollateralValue,
      quantity: first.quantity,
      ltv: first.ltv,
      createdOn: first.createdOn,
      securityName: first.securityName,
      applicationId: first.applicationId,
      companyCode: first.companyCode,
      actualPrice: first.actualPrice,
      updatedPrice: first.updatedPrice,
      totalAtCreation: first.totalAtCreation,
      totalNow: first.totalNow,
      facilityDifference: first.facilityDifference,
      facilityPrevious: first.facilityPrevious,
      facilityUpdated: first.facilityUpdated,
      previousBasis: first.previousBasis,
    },
    {
      id: "1000/201|TEST-CLASS-1",
      classId: "TEST-CLASS-1",
      facilityId: "100601",
      previous: 100000,
      updated: 90000,
      quantity: 10,
      ltv: 50,
      createdOn: "2026-10-11",
      securityName: "Test Security One",
      applicationId: "P2026-001",
      companyCode: "1000",
      actualPrice: 20000,
      updatedPrice: 18000,
      totalAtCreation: 200000,
      totalNow: 180000,
      facilityDifference: -10000,
      facilityPrevious: 100000,
      facilityUpdated: 90000,
      previousBasis: "run",
    },
  );
  // The mapping (human, 2026-11-04): from the sanction's T003 line in the sanctions feed: Actual
  // Price = CollateralValue, Actual Total = quantity × it, Max Loan = that × LTV%; Updated Total =
  // quantity × FSDB's price. Even when the valuation sends no price of creation.
  const bare = structuredClone(LIVE);
  for (const l of bare.loans[0].lines) for (const k of ["creationPrice", "creationQuantity", "creationLtv", "creationTotal", "creationMaxLoan"]) delete l[k];
  const feed = structuredClone(MONITORED);
  feed[0].CollateralLines = [{ Security: "TEST-CLASS-1", Quantity: 10, CollateralValue: 20000.5, LtvPct: 40, MaxLoanAmount: 1 }];
  globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => (url.startsWith("/api/collateral-monitoring/live") ? bare : { records: [] }) });
  const fromT003 = (await loadLimitMonitoring({ sanctions: { records: feed } }, { fresh: true })).records[0];
  assert.equal(fromT003.actualPrice, 20000.5);
  assert.equal(fromT003.quantity, 10);
  assert.equal(fromT003.ltv, 40);
  assert.equal(fromT003.totalAtCreation, 200005);
  assert.equal(fromT003.maxLoanAtCreation, 80002);
  assert.equal(fromT003.updatedPrice, 18000);
  assert.equal(fromT003.totalNow, 180000);
  assert.equal(fromT003.maxLoanNow, 72000);
  assert.equal(notValued.updatedCollateralValue, null);
  assert.match(notValued.note, /Valuation unavailable for INE000TEST4/);
  assert.equal(noBefore.previousCollateralValue, null);
  assert.match(noBefore.note, /no collateral value at creation/);
});

/* ── The landing ───────────────────────────────────────────────────────────────────────── */

for (const role of ["maker", "checker"]) {
  test(`Reports & audit (${role}): seven tiles (Limit monitoring is a sidebar page), each with its icon, name and description, each opening its report and back`, async (t) => {
    const a = await openApp("reports", role);
    t.after(a.close);
    await a.until(() => a.tile("dpd"), "the tiles");
    assert.deepEqual(
      [...a.doc.querySelectorAll(".report-tile")].map((x) => [x.dataset.report, x.querySelector("strong").textContent, x.querySelector("small").textContent]),
      TILES,
    );
    for (const x of a.doc.querySelectorAll(".report-tile")) assert.ok(x.querySelector(".report-tile-icon svg"), "an icon");
    assert.equal(a.tile("limit-monitoring"), null, "Limit monitoring is in the sidebar, not here");
    assert.equal(a.doc.querySelector(".report-crumb"), null, "no breadcrumb on the landing");
    const opens = {
      dpd: () => a.doc.querySelector('input[aria-label="Key Date"]'),
      "collateral-list": () => a.table("Collateral List"),
      "sanction-list": () => a.table("Sanction List"),
      "drawdown-list": () => a.table("Drawdown List"),
      // No receipt in this workspace: the report says so under its criteria.
      "receipt-list": () => /Receipt List/.test(a.doc.querySelector(".list-report")?.textContent || ""),
      "collection-list": () => /Collection List/.test(a.doc.querySelector(".list-report")?.textContent || ""),
      "allocation-list": () => /Allocation List/.test(a.doc.querySelector(".list-report")?.textContent || ""),
    };
    for (const [id, title] of TILES) {
      a.tile(id).click();
      await a.until(opens[id], `${id} screen`);
      await a.until(() => a.dom.window.location.hash === `#reports/${id}`, `${id} link`);
      assert.equal(a.crumb(), title);
      assert.equal(a.doc.querySelector(".report-tiles"), null, "the tiles give way to the report");
      a.doc.querySelector(".report-crumb button").click();
      await a.until(() => a.tile("dpd") && !opens[id](), `back from ${id}`);
      assert.equal(a.dom.window.location.hash, "#reports");
    }
    assert.deepEqual(a.errors, []);
  });
}

test("Reports & audit: each report's link opens it directly; an unknown one shows the tiles", async (t) => {
  const a = await openApp("reports/sanction-list");
  t.after(a.close);
  await a.until(() => a.table("Sanction List"), "Sanction List by its link");
  assert.equal(a.crumb(), "Sanction List");
  a.dom.window.location.hash = "reports";
  await a.until(() => a.tile("dpd"), "the tiles again");
  a.dom.window.location.hash = "reports/no-such-report";
  await a.pause();
  await a.until(() => a.tile("dpd"), "an unknown report is the tiles");
});

test("navigation: the sidebar has no Collateral shortfall monitoring; Limit monitoring is its own page, #risk opens it; other pages unchanged", async (t) => {
  const a = await openApp("reports/sanction-list");
  t.after(a.close);
  await a.until(() => a.table("Sanction List"), "Sanction List");
  const navs = () => [...a.doc.querySelectorAll('nav[aria-label="Workspace"] button')];
  const nav = (label) => navs().find((b) => b.textContent.trim() === label);
  assert.equal(navs().some((b) => /Collateral shortfall/.test(b.textContent)), false, "the page is gone from the sidebar");
  assert.equal(nav("Reports & audit").getAttribute("aria-current"), "page", "a report is still Reports & audit");
  nav("Loans & drawdowns").click();
  await a.until(() => a.dom.window.location.hash === "#loans" && nav("Loans & drawdowns").getAttribute("aria-current") === "page", "Loans");
  assert.equal(a.doc.querySelector(".report-crumb"), null);
  a.dom.window.location.hash = "proposals";
  await a.until(() => nav("Applications & sanctions").getAttribute("aria-current") === "page", "a #page link");
  // Limit monitoring: its own page in the sidebar (human, 2026-11-04); #risk and the old report link open it.
  for (const hash of ["risk", "reports/limit-monitoring"]) {
    a.dom.window.location.hash = "proposals";
    await a.until(() => nav("Applications & sanctions").getAttribute("aria-current") === "page", "away");
    a.dom.window.location.hash = hash;
    await a.until(() => a.table("Limit monitoring") && nav("Limit monitoring").getAttribute("aria-current") === "page", `#${hash} → Limit monitoring`);
  }
  assert.equal(a.doc.querySelector(".lm-head h2"), null, "the page's heading is the shell's");
  nav("Reports & audit").click();
  await a.until(() => a.tile("dpd") && !a.table("Limit monitoring"), "the tiles from the sidebar");
  assert.deepEqual(a.errors, []);
});

/* ── The list reports ──────────────────────────────────────────────────────────────────── */

test("Receipt, Collection and Allocation Lists: every receipt, the money collected, every allocation line; read-only", async (t) => {
  const a = await openApp("reports/receipt-list", "checker", { receipts: RECEIPTS });
  t.after(a.close);
  await a.until(() => a.table("Receipt List")?.querySelectorAll("tbody tr").length === 3, "every receipt");
  assert.deepEqual(a.facts(), { Receipts: "3", "Total Received": "17,500.00", Pending: "1", Approved: "2", "Rejected / Reversed": "0", "Unallocated Balance": "4,000.00" });
  // A row opens the receipt read-only: no Approve from a report, even for the checker.
  [...a.table("Receipt List").querySelectorAll("tbody tr")].find((tr) => /UTR-PENDING/.test(tr.textContent)).querySelector(".table-link").click();
  await a.until(() => a.dialog(), "the receipt");
  assert.equal(a.button("Approve", a.dialog()), undefined, "no decision from a report");
  a.doc.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await a.until(() => !a.dialog(), "closed");

  a.dom.window.location.hash = "reports/collection-list";
  await a.until(() => a.table("Collection List")?.querySelectorAll("tbody tr").length === 2, "the approved receipts only");
  assert.deepEqual(a.facts(), { Collections: "2", "Total Collected": "12,500.00", "Allocated to Dues": "8,500.00", Unallocated: "4,000.00", Customers: "1" });
  assert.ok(!/UTR-PENDING/.test(a.table("Collection List").textContent), "a pending receipt is not collected");

  a.dom.window.location.hash = "reports/allocation-list";
  // One row per allocation line, under its Sanction (human, 2026-11-12): the three lines are all
  // on sanction 100501, so one parent row holds them.
  await a.until(() => a.table("Allocation List")?.querySelectorAll("tbody tr.lm-line").length === 3, "one row per allocation line");
  assert.equal(a.table("Allocation List").querySelectorAll("tbody tr.table-tree-parent").length, 1);
  assert.match(a.table("Allocation List").querySelector("tr.table-tree-parent").textContent, /100501 · 3 allocations/);
  assert.deepEqual(a.facts(), { "Allocation Lines": "3", "Total Allocated": "8,500.00", Receipts: "2", Disbursements: "2" });
  assert.match(a.table("Allocation List").textContent, /1110 - Principal/);
  assert.equal(a.asked.filter(([m]) => m !== "GET").length, 0, "nothing sent");
  assert.deepEqual(a.errors, []);
});

/* Each list report: the DPD layout's panels in order, an As of stamp, Apply and Reset. */
function assertReportLayout(a, title, criteria = ["Company Code", "Customer"]) {
  assert.deepEqual(
    [...a.doc.querySelectorAll(".list-report > div > .panel > .panel-head h3")].map((h) => h.textContent),
    [title, "Report Summary", "Generated Report"],
  );
  assert.match(a.doc.querySelector(".list-asof").textContent, /^As of \d{2}-\d{2}-\d{4} \d{2}:\d{2}$/);
  assert.ok(a.button("Apply") && a.button("Reset"));
  for (const label of criteria) assert.ok(a.field(label), label);
  for (const b of a.doc.querySelectorAll(".list-report button")) assert.doesNotMatch(b.textContent, /^(Approve|Reject|Edit|Resubmit|New application)/);
}

test("Sanction List: Approved by default; criteria by company code, customer, date and status; KPIs and totals; a row opens its read-only detail", async (t) => {
  const a = await openApp("reports/sanction-list");
  t.after(a.close);
  await a.until(() => a.rows("Sanction List").length, "rows");
  assertReportLayout(a, "Sanction List");
  assert.ok(a.field("Sanction date from") && a.field("Status"));
  assert.equal(a.field("Status").value, "Approved");
  assert.equal(a.rows("Sanction List").length, 2, "the two approved");
  assert.deepEqual(a.facts(), {
    Sanctions: "2",
    "Total Sanctioned Amount": "8.00 L",
    "Total Utilised": "2.00 L",
    Customers: "2",
    "Average LTV": "45.00%",
  });
  assert.ok(a.totals("Sanction List").some((c) => /8,00,000/.test(c)), "the limit column totalled");
  // Company code 2000: one sanction.
  a.type("Company Code", "2000");
  a.button("Apply").click();
  await a.until(() => a.rows("Sanction List").length === 1, "company code");
  assert.match(a.cells("Sanction List")[0].join("|"), /104\|100510/);
  assert.equal(a.facts().Sanctions, "1");
  // Every status, then a sanction-date range that keeps only October.
  a.button("Reset").click();
  await a.until(() => a.rows("Sanction List").length === 2, "reset");
  a.type("Status", "");
  a.type("Sanction date from", "2026-10-01");
  a.button("Apply").click();
  await a.until(() => a.rows("Sanction List").length === 1, "date range");
  assert.match(a.doc.querySelector(".list-report .dpd-results .panel-head p").textContent, /Sanction date 01-10-2026 to …/);
  // A from after the to is refused.
  a.type("Sanction date to", "2026-09-01");
  a.button("Apply").click();
  await a.until(() => a.doc.querySelector(".dpd-problems"), "date check");
  // A row opens its detail, with no decision.
  a.table("Sanction List").querySelector("tbody .table-link").click();
  await a.until(() => a.dialog(), "the sanction's detail");
  assert.equal(a.button("Approve", a.dialog()), undefined);
  a.button("Close", a.dialog()).click();
  await a.until(() => !a.dialog(), "closed");
  assert.deepEqual(a.errors, []);
});

test("Collateral List: the collateral master from T002, one row per security class; KPIs; no company code; filter by issuer and lendable", async (t) => {
  const a = await openApp("reports/collateral-list");
  t.after(a.close);
  await a.until(() => a.rows("Collateral List").length, "rows");
  assert.ok(a.asked.some(([m, u]) => m === "GET" && u === "/api/sap/collateral-master"), "read from T002");
  // T002 has no company code; its partner is the issuer.
  assertReportLayout(a, "Collateral List", ["Issuer"]);
  const heads = a.heads("Collateral List");
  for (const h of ["Security class", "Security type", "Product type", "Long name", "Issuer", "Issuer code", "Issue start", "Nominal value (₹)", "ISIN", "LTV (%)"])
    assert.ok(heads.some((x) => x.startsWith(h)), h);
  for (const h of ["Request Id", "Quantity", "Total value (₹)", "Max loan (₹)"]) assert.ok(!heads.some((x) => x.startsWith(h)), `no ${h}: T002 has none`);
  assert.equal(a.rows("Collateral List").length, 4, "every class T002 holds");
  assert.deepEqual(a.facts(), {
    "Security Classes": "4",
    "Lendable (with LTV)": "3",
    "Without LTV": "1",
    Issuers: "2",
    "Average LTV": "50.00%",
  });
  assert.equal(a.doc.querySelector('select[aria-label="Company Code"]'), null, "T002 has no company code");
  a.type("Issuer", "700003002");
  a.button("Apply").click();
  await a.until(() => a.rows("Collateral List").length === 2, "by issuer");
  assert.equal(a.facts()["Lendable (with LTV)"], "1");
  a.button("Reset").click();
  a.type("Lendable", "No (no LTV)");
  a.button("Apply").click();
  await a.until(() => a.rows("Collateral List").length === 1, "the class without an LTV");
  assert.ok(a.rows("Collateral List")[0].textContent.includes("200301"));
  assert.deepEqual(a.errors, []);
});

test("Drawdown List: SAP's drawdowns; KPIs by status, the amount totalled; filter by customer and value date; opened read-only", async (t) => {
  const a = await openApp("reports/drawdown-list", "checker");
  t.after(a.close);
  await a.until(() => a.rows("Drawdown List").length, "rows");
  assertReportLayout(a, "Drawdown List");
  assert.equal(a.rows("Drawdown List").length, 2, "every status, not a tab");
  assert.deepEqual(a.facts(), { Drawdowns: "2", "Total Drawdown Amount": "1.00 L", Pending: "1", Approved: "1", Reversed: "0", Rejected: "0" });
  assert.ok(a.totals("Drawdown List").some((c) => /1,00,000/.test(c)));
  a.type("Customer", "700001002");
  a.button("Apply").click();
  await a.until(() => a.rows("Drawdown List").length === 1, "by customer");
  assert.equal(a.facts().Approved, "1");
  a.button("Reset").click();
  a.type("Value date to", "2026-10-10");
  a.button("Apply").click();
  await a.until(() => a.rows("Drawdown List").length === 1 && a.facts().Pending === "1", "by value date");
  a.doc.querySelector('button[aria-label="Open drawdown 00000042"]').click();
  await a.until(() => a.dialog(), "the drawdown's detail");
  assert.equal(a.dialog().getAttribute("aria-label"), "Drawdown", "not the Drawdown Approval");
  assert.equal(a.button("Approve", a.dialog()), undefined);
  assert.equal(a.button("Reject", a.dialog()), undefined);
  assert.equal(a.dialog().querySelector("textarea"), null, "no remarks box");
  assert.ok(!a.asked.some(([m]) => m === "POST"), "nothing sent");
});

/* ── Limit Monitoring Report ──────────────────────────────────────────────────────────── */

const LM = "Limit monitoring";
const HEADS = [
  "",
  "Facility ID",
  "Class ID",
  "Quantity",
  "Actual Price (₹)",
  "Updated Price (₹)",
  "Total Amount (₹)",
  "Updated Total Amount (₹)",
  "LTV (%)",
  "Max Loan Amount (₹)",
  "Updated Max Loan Amount (₹)",
  "Sanctioned Amount (₹)",
  "Os Amt (₹)",
  "Status",
  "Action",
];
const facilityRows = (a) => [...(a.table(LM)?.querySelectorAll("tr.lm-facility") || [])];
const openLm = async (t, role = "checker", { book, receipts } = {}) => {
  const a = await openApp("limits", role, { sanctions: MONITORED, book, receipts });
  t.after(a.close);
  await a.until(() => facilityRows(a).length === 12, "every facility");
  await a.pause();
  return a;
};
/* By Facility ID: the facility row's cells, its Action, and its collateral rows' cells. */
const allRows = (a) =>
  Object.fromEntries(
    facilityRows(a).map((tr) => {
      const td = [...tr.querySelectorAll("td")];
      const lines = [];
      for (let n = tr.nextElementSibling; n && n.classList.contains("lm-line"); n = n.nextElementSibling) lines.push([...n.querySelectorAll("td")]);
      return [td[1].querySelector("b .table-link").textContent, { tr, td, button: td[14].querySelector("button"), lines }];
    }),
  );

test("Limit Monitoring Report: heading, the cards, the columns in the business's order; a facility row with its totals over its collaterals", async (t) => {
  const a = await openLm(t);
  // The tree starts collapsed: open every facility to read its collaterals.
  a.button("Expand all").click();
  await a.until(() => allRows(a)["100601"].lines.length === 1, "opened");
  // Its own sidebar page: the shell's heading and description, not the report's.
  assert.equal(a.doc.querySelector(".lm-head h2"), null);
  // The explanatory paragraph under the heading was removed (human, 2026-11-19).
  assert.equal(a.doc.querySelector(".lm-meta"), null);
  assert.deepEqual(
    [...a.doc.querySelectorAll(".lm-stats .stat")].map((s) => [s.querySelector("span").textContent, s.querySelector("strong").textContent]),
    [
      ["Total Facilities Monitored", "12"],
      ["Collateral Value Decreased", "4"],
      ["Action Required", "4"],
      ["No Action Required", "6"],
    ],
  );
  assert.deepEqual(a.heads(LM), HEADS);
  assert.match(a.doc.querySelector(".lm-unvalued-note").textContent, /2 facilities have no comparison/);
  const r = allRows(a);
  // The root: facility 100601 and its customer; no class and no price (a price belongs to a collateral).
  const f = r["100601"].td.map((td) => td.textContent);
  assert.equal(f[1], "100601 · 1 collateralCustomer 1");
  assert.equal(f[2], "", "the root is the facility only");
  assert.equal(f[4], "", "no creation date: the price is the collateral's");
  assert.equal(f[5], "");
  // Each old figure sits right beside its updated one: total, then LTV, then the max loan.
  assert.equal(f[6], "2,00,000.00");
  assert.equal(f[7], "1,80,000.00−20,000.00");
  assert.equal(f[8], "50%");
  // T003's sum, and the updated max loan below the sanctioned amount (SAP's T001): Action Required, by how much.
  assert.equal(f[9], "1,00,000.00");
  assert.equal(f[10], "90,000.00−10,000.00");
  assert.equal(f[11], "1,00,000.00");
  assert.equal(f[13], "Action RequiredShort by 10,000.00");
  // The text groups: at creation grayed (Actual Price … Sanctioned Amount), now bolder; no column colouring.
  assert.deepEqual(
    [...a.table(LM).querySelectorAll("thead th")].map((th) => (th.classList.contains("lm-then") ? "then" : th.classList.contains("lm-now") ? "now" : "")),
    ["", "", "", "", "then", "now", "then", "now", "then", "then", "now", "then", "", "", ""],
  );
  // Its collateral: the class and ISIN, quantity, the price at creation and now, totals and max loans.
  const [line] = r["100601"].lines;
  const l = line.map((td) => td.textContent);
  assert.equal(r["100601"].lines.length, 1);
  // The leaf: the collateral, its security and class, quantity, prices, totals and max loans.
  assert.equal(l[1], "Collateral 1Test Security One");
  assert.equal(l[2], "TEST-CLASS-1INE000TEST1");
  assert.equal(l[3], "10");
  assert.equal(l[4], "20,000.00");
  // The valuation's date and time are the updated price's tooltip, not text under it (human, 2026-11-19).
  assert.equal(l[5], "18,000.00−2,000.00");
  assert.match(line[5].querySelector(".lm-value").title, /04-11-2026 15:25/);
  assert.equal(l[6], "2,00,000.00");
  assert.equal(l[8], "50%");
  assert.equal(l[9], "1,00,000.00");
  assert.equal(l[11], "", "the sanctioned amount is the facility's");
  assert.equal(l[13], "", "the status is the facility's");
  assert.equal(line[14].querySelector("button"), null, "the Action is the facility's");
  // The numbers are links, as in the other tables: the class, the facility and its customer.
  assert.ok(line[2].querySelector("button.table-link"), "Class ID link");
  assert.equal(r["100601"].td[1].querySelectorAll("button.table-link").length, 2, "Facility ID and customer links");
  // Every Action cell holds its button alone, so the buttons line up down the column.
  for (const { td } of Object.values(r)) {
    assert.equal(td[14].querySelectorAll("button").length, 1);
    assert.equal(td[14].textContent, "Action");
  }
  // The tree: a facility closes and opens; Collapse all and Expand all.
  r["100601"].td[0].querySelector("button").click();
  await a.until(() => !allRows(a)["100601"].lines.length, "closed");
  a.button("Expand all").click();
  await a.until(() => allRows(a)["100601"].lines.length === 1, "opened");
  a.button("Collapse all").click();
  await a.until(() => Object.values(allRows(a)).every((x) => !x.lines.length), "all closed");
  assert.deepEqual(a.errors, []);
});

test("Limit Monitoring Report: updated max loan below the sanctioned amount → enabled, Action Required; equal or above → disabled; not valued or no sanctioned amount → disabled, —", async (t) => {
  const a = await openLm(t);
  // The tree starts collapsed: open every facility to read its collaterals.
  a.button("Expand all").click();
  await a.until(() => allRows(a)["100601"].lines.length === 1, "opened");
  const r = allRows(a);
  const fell = r["100601"];
  assert.equal(fell.button.disabled, false);
  assert.match(fell.td[13].textContent, /^Action Required/);
  assert.equal(fell.td[10].querySelector(".lm-change.down").textContent, "−10,000.00");
  for (const [id, change] of [["100602", "+10,000.00"], ["100603", "No change"]]) {
    assert.equal(r[id].button.disabled, true, id);
    assert.equal(r[id].td[13].textContent, "No Action Required", id);
    assert.equal(r[id].td[10].querySelector(".lm-change").textContent, change, id);
  }
  for (const id of ["100604", "100605"]) {
    assert.equal(r[id].button.disabled, true, id);
    assert.equal(r[id].td[13].textContent, "—", id);
  }
  assert.match(r["100604"].lines[0][5].textContent, /Not valued/);
  assert.match(r["100604"].lines[0][5].querySelector("[title]").title, /Valuation unavailable for INE000TEST4/);
  assert.match(r["100605"].td[13].querySelector("[title]").title, /SAP holds no sanctioned amount/);
  assert.match(r["100605"].lines[0][4].querySelector("[title]").title, /SAP holds no collateral value at creation/);
  // A disabled Action cannot be triggered.
  r["100602"].button.click();
  r["100604"].button.click();
  await a.pause();
  assert.equal(a.dialog(), null);
  assert.equal(Object.values(r).filter((x) => !x.button.disabled).length, 4);
});

const action = (a, facility) => a.doc.querySelector(`button[aria-label="Action for facility ${facility}"]`);
const choose = async (a, facility, title) => {
  action(a, facility).click();
  await a.until(() => a.dialog(), "the pop-up");
  [...a.dialog().querySelectorAll(".lm-option")].find((o) => o.querySelector("strong").textContent === title).click();
  await a.pause();
  a.button("Continue", a.dialog()).click();
};

test("Limit Monitoring Report: the pop-up's three options; Cancel, the close button and Esc close it; Authority to Sell is disabled", async (t) => {
  const a = await openLm(t, "maker");
  action(a, "100609").click();
  await a.until(() => a.dialog(), "the pop-up");
  const d = a.dialog();
  assert.equal(d.getAttribute("aria-label"), "Choose an action");
  assert.match(d.textContent, /Facility 100609 · Customer 9/);
  const options = [...d.querySelectorAll(".lm-option")];
  assert.deepEqual(options.map((o) => o.querySelector("strong").textContent), ["Do Prepayment", "Pledge Extra Collateral", "Authority to Sell the Collateral"]);
  for (const o of options) {
    assert.ok(o.querySelector(".lm-option-icon svg"), "an icon");
    assert.equal(o.getAttribute("aria-pressed"), "false");
  }
  // No LAS application behind 100609: its collateral cannot be edited in LAS.
  assert.equal(options[1].disabled, true);
  assert.match(options[1].textContent, /no LAS application/);
  assert.equal(a.button("Continue", d).disabled, true, "nothing chosen yet");
  // Authority to Sell is kept off for now (human, 2026-11-04).
  assert.equal(options[2].disabled, true);
  assert.match(options[2].textContent, /Not available yet/);
  options[0].click();
  await a.pause();
  options[2].click();
  await a.pause();
  assert.deepEqual(options.map((o) => o.getAttribute("aria-pressed")), ["true", "false", "false"], "a disabled option cannot be chosen");
  a.button("Cancel", d).click();
  await a.until(() => !a.dialog(), "Cancel closes");
  action(a, "100609").click();
  await a.until(() => a.dialog(), "again");
  a.dialog().querySelector('button[aria-label="Close dialog"]').click();
  await a.until(() => !a.dialog(), "the close button closes");
  action(a, "100609").click();
  await a.until(() => a.dialog(), "again");
  a.doc.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await a.until(() => !a.dialog(), "Esc closes");
  assert.equal(sentBesidesReport(a).length, 0, "nothing sent");
  assert.deepEqual(a.errors, []);
});

/* An approved receipt of facility 100607's customer with ₹3,000 of balance: what a prepayment is paid from. */
const RECEIPT_100607 = {
  id: "1000/10000001",
  srNo: "10000001",
  companyCode: "1000",
  customerCode: "0700002007",
  customerName: "Customer 7",
  sanctionNo: "100607",
  disbursementNo: "",
  date: "2026-01-01",
  amount: 3000,
  balance: 3000,
  remaining: 3000,
  unallocated: 3000,
  status: "Approved",
  allocations: [],
};

test("Limit Monitoring Report: Do Prepayment with no receipt to pay from opens Create Receipt filled in", async (t) => {
  // 100606 fell by ₹20,000; its customer has no approved receipt with a balance.
  const a = await openLm(t, "maker");
  action(a, "100606").click();
  await a.until(() => a.dialog(), "the pop-up");
  assert.match(a.dialog().textContent, /No approved receipt with a balance can fund it yet: opens Create Receipt/);
  a.button("Cancel", a.dialog()).click();
  await a.until(() => !a.dialog(), "closed");
  await choose(a, "100606", "Do Prepayment");
  await a.until(() => a.dom.window.location.hash === "#collections" && a.doc.querySelector(".rc-handoff"), "Create Receipt");
  assert.match(a.doc.querySelector(".rc-handoff").textContent, /Facility 100606 \(Customer 6\): no approved receipt with a balance/);
  await a.until(() => a.field("Receipt Amount, row 1")?.value === "20,000.00", "the suggested amount");
  assert.equal(a.field("UTR No., row 1").value, "", "the UTR is the maker's");
  assert.equal(sentBesidesReport(a).length, 0, "nothing sent");
});

test("Limit Monitoring Report: Do Prepayment opens Prepayment with the facility's company code and a note", async (t) => {
  const a = await openLm(t, "maker", { receipts: [RECEIPT_100607] });
  await choose(a, "100607", "Do Prepayment");
  await a.until(() => a.dom.window.location.hash === "#prepayment" && a.doc.querySelector(".pp-handoff"), "Prepayment");
  assert.match(a.doc.querySelector(".pp-handoff").textContent, /Limit shortfall on Facility 100607 \(Customer 7\): its updated max loan amount is short of the sanctioned amount by 5,000\.00/);
  // On the Limit Shortfall tab (human, 2026-11-12); Outstanding Requests keeps the facility's company code.
  assert.match(a.doc.querySelector(".pp-page [role=tab][aria-selected=true]")?.textContent || "", /^Limit Shortfall/);
  a.doc.querySelector(".pp-page [role=tab]").click();
  await a.until(() => a.field("Co. Code")?.value === "1000", "the company code selected");
  // Read as of the Prepayment Date (today by default): the receipts' excess after their dues.
  assert.ok(a.asked.some(([, url]) => /^\/api\/sap\/prepayment-book\?companyCode=1000&asOf=\d{4}-\d{2}-\d{2}$/.test(url)));
  assert.equal(sentBesidesReport(a).length, 0, "nothing sent");
});

/* Facility 100607 (customer 0700002007, its value down ₹5,000): one disbursement with ₹2,00,000 of
   principal ahead and one receipt with 3,000 of balance for its sanction. Amounts in paise. */
const BOOK_100607 = {
  disbursements: [{ companyCode: "1000", customer: "0700002007", customerName: "Customer 7", sanctionNo: "100607", disbursementNo: "7000001" }],
  flows: [{ companyCode: "1000", disbursementNo: "7000001", flowType: "1110", dueDate: "2099-12-31", balance: 20000000, amount: 20000000, posted: false }],
  receipts: [{ id: "R-1", srNo: "10000001", companyCode: "1000", customer: "0700002007", customerName: "Customer 7", sanctionNo: "100607", disbursementNo: "", date: "2026-01-01", amount: 300000, remaining: 300000 }],
  requests: [],
  pending: [],
};

test("Limit Monitoring Report: Do Prepayment opens Create Prepayment filled in: the facility's disbursement, Partial, the fall within the receipt's balance", async (t) => {
  const a = await openLm(t, "maker", { book: BOOK_100607, receipts: [RECEIPT_100607] });
  await choose(a, "100607", "Do Prepayment");
  await a.until(() => a.field("Prepayment Amount"), "Create Prepayment opened");
  // Set by the amount (human, 2026-11-11): 3,000 against 2,00,000 outstanding is Partial.
  assert.equal(a.field("Prepayment Type").value, "Partial Prepayment");
  // The fall is ₹5,000, the receipt holds ₹3,000: the suggestion is the smaller.
  assert.equal(a.field("Prepayment Amount").value, "3,000.00");
  assert.match(a.doc.querySelector(".pp-handoff").textContent, /suggested amount/);
  assert.equal(sentBesidesReport(a).length, 0, "nothing sent");
});

test("Limit Monitoring Report: Pledge Extra Collateral opens Edit & Resubmit with an empty line to add; an approved sanction opens Add collateral", async (t) => {
  const a = await openLm(t, "maker");
  // 100601's application P2026-001 was returned to the maker: Edit & Resubmit, its line and a new one.
  action(a, "100601").click();
  await a.until(() => a.dialog(), "the pop-up");
  assert.match(a.dialog().textContent, /Opens Edit & Resubmit of application P2026-001 with a new collateral line/);
  a.button("Cancel", a.dialog()).click();
  await a.until(() => !a.dialog(), "closed");
  await choose(a, "100601", "Pledge Extra Collateral");
  await a.until(() => a.dom.window.location.hash === "#proposals" && a.dialog()?.getAttribute("aria-label") === "Edit & resubmit application", "the form");
  const quantities = [...a.dialog().querySelectorAll('input[aria-label^="Quantity, line"]')].map((i) => i.value);
  assert.deepEqual(quantities, ["10", ""], "the saved line and an empty one");
  assert.equal(sentBesidesReport(a).length, 0, "nothing sent until the maker saves");
  // 100606's sanction is approved: its application opens, as the pop-up says.
  a.dom.window.location.hash = "limits";
  a.doc.dispatchEvent(new a.dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await a.until(() => !a.dialog() && a.rows(LM).length, "back");
  await a.pause();
  action(a, "100606").click();
  await a.until(() => a.dialog(), "the pop-up");
  // An approved sanction: Add collateral, saved in SAP and pledged in TPI, then the checker (human, 2026-11-04).
  assert.match(a.dialog().textContent, /Opens Add collateral for sanction 100606: saved in SAP and sent to TPI for pledging, then approved by the checker/);
  a.button("Cancel", a.dialog()).click();
  await a.until(() => !a.dialog(), "closed");
  await choose(a, "100606", "Pledge Extra Collateral");
  // Over Applications' Extra collateral tab, not the sanctions (human, 2026-11-12).
  await a.until(() => a.dom.window.location.hash === "#proposals/extra" && a.dialog(), "the application");
  assert.match(a.dialog().getAttribute("aria-label"), /^Add collateral · Sanction No\. /);
  // The whole sanction, read only; only the collateral to add can change (human, 2026-11-04).
  for (const heading of ["Customer and application details", "Collateral pledged on the sanction", "Loan application details", "Collateral to add"])
    assert.match(a.dialog().textContent, new RegExp(heading), heading);
});

test("Limit Monitoring Report: a checker can only note an action; no Run now; Refresh values again now", async (t) => {
  const a = await openLm(t, "checker");
  action(a, "100601").click();
  await a.until(() => a.dialog(), "the pop-up");
  const [prepay, pledge] = a.dialog().querySelectorAll(".lm-option");
  assert.equal(prepay.disabled, true);
  assert.match(prepay.textContent, /A maker raises prepayments/);
  assert.equal(pledge.disabled, true);
  a.button("Cancel", a.dialog()).click();
  await a.until(() => !a.dialog(), "closed");
  assert.equal(a.button("Run valuation now"), undefined, "no Run now");
  assert.ok(a.asked.some(([, url]) => url === "/api/collateral-monitoring/live"), "valued on opening");
  a.doc.querySelector('button[aria-label="Refresh"]').click();
  await a.until(() => a.asked.some(([, url]) => url === "/api/collateral-monitoring/live?fresh=1"), "valued again");
  assert.ok(!a.asked.some(([m]) => m === "POST"), "nothing run or written");
});

test("Limit Monitoring Report: a loading state while valuing, a clear error when SAP / FSDB cannot be reached, and no facility said so", async (t) => {
  let release;
  const a = await openApp("limits", "maker", {
    sanctions: MONITORED,
    live: () => new Promise((r) => (release = () => r({ ok: false, status: 502, json: async () => ({ error: "SAP could not be reached for the collateral valuation: VPN down." }) }))),
  });
  t.after(a.close);
  await a.until(() => typeof release === "function" && /Valuing each approved facility's collateral/.test(a.doc.body.textContent), "loading");
  assert.equal(a.table(LM), null, "no rows while valuing");
  release();
  await a.until(() => a.doc.querySelector(".lm .error"), "the error");
  assert.match(a.doc.querySelector(".lm .error").textContent, /^SAP \/ FSDB could not be reached, so the collateral could not be valued: SAP could not be reached for the collateral valuation: VPN down\.$/);
  assert.equal(a.table(LM), null, "no empty rows, no sample data");
  const b = await openApp("limits", "maker", { sanctions: [], live: () => ({ date: "2026-11-04", valuedAt: "", errors: [], loans: [] }) });
  t.after(b.close);
  await b.until(() => /No facility to monitor/.test(b.doc.body.textContent), "empty");
});

test("Limit Monitoring Report: facilities to act on first; search by facility, customer, class or ISIN", async (t) => {
  const a = await openLm(t, "checker");
  const facilities = () => facilityRows(a).map((tr) => tr.querySelectorAll("td")[1].querySelector("b .table-link").textContent);
  assert.deepEqual(facilities().slice(0, 4), ["100601", "100606", "100607", "100609"], "Action Required first");
  const search = (v) => a.setValue(a.doc.querySelector('input[aria-label="Search the limit monitoring report"]'), v);
  search("100604");
  await a.until(() => facilities().length === 1 && facilities()[0] === "100604", "by facility");
  search("INE000TEST7");
  await a.until(() => facilities().length === 1 && facilities()[0] === "100607", "by ISIN");
  search("customer 1");
  await a.until(() => facilities().length === 4, "by customer: 1, 10, 11, 12");
  search("nothing like it");
  await a.until(() => /No facility matches the search/.test(a.table(LM).textContent), "none");
  search("");
  await a.until(() => facilities().length === 12, "all again");
  assert.deepEqual(a.errors, []);
});

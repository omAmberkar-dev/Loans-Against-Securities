import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";
import { STATUS, compareValuation, summarise } from "../src/pages/reports/limitMonitoring/model.js";
import { loadLimitMonitoring } from "../src/pages/reports/limitMonitoring/source.js";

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
  loader: { ".png": "dataurl" },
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
const MONITORED = VALUES.map((_, i) =>
  sanction(String(201 + i), "02", String(100601 + i), [line(`TEST-CLASS-${i + 1}`, 10 * (i + 1), 1000)], {
    BusinessPartner: `07000020${String(i + 1).padStart(2, "0")}`,
    BusinessPartnerDescription: `Customer ${i + 1}`,
    CreatedOn: `2026-10-${String(11 + i).padStart(2, "0")}`,
    ApplicationId: i === 0 ? "P2026-001" : i === 5 ? "P2026-002" : "",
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
    lines: [{ security: `TEST-CLASS-${i + 1}`, name: i === 0 ? "Test Security One" : `Security ${i + 1}`, isin: `INE000TEST${i + 1}`, quantity: 10 * (i + 1), ltvPercent: 50 }],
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
  ["limit-monitoring", "Limit Monitoring Report", "Monitor collateral valuation changes against loan exposure."],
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
      previousBasis: first.previousBasis,
    },
    {
      id: "1000/201",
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
      previousBasis: "run",
    },
  );
  assert.equal(notValued.updatedCollateralValue, null);
  assert.match(notValued.note, /Valuation unavailable for INE000TEST4/);
  assert.equal(noBefore.previousCollateralValue, null);
  assert.match(noBefore.note, /no value at sanction/);
});

/* ── The landing ───────────────────────────────────────────────────────────────────────── */

for (const role of ["maker", "checker"]) {
  test(`Reports & audit (${role}): five tiles, each with its icon, name and description, each opening its report and back`, async (t) => {
    const a = await openApp("reports", role);
    t.after(a.close);
    await a.until(() => a.tile("dpd"), "the tiles");
    assert.deepEqual(
      [...a.doc.querySelectorAll(".report-tile")].map((x) => [x.dataset.report, x.querySelector("strong").textContent, x.querySelector("small").textContent]),
      TILES,
    );
    for (const x of a.doc.querySelectorAll(".report-tile")) assert.ok(x.querySelector(".report-tile-icon svg"), "an icon");
    assert.equal(a.doc.querySelector(".report-crumb"), null, "no breadcrumb on the landing");
    const opens = {
      dpd: () => a.doc.querySelector('input[aria-label="Month"]'),
      "collateral-list": () => a.table("Collateral List"),
      "sanction-list": () => a.table("Sanction List"),
      "drawdown-list": () => a.table("Drawdown List"),
      "limit-monitoring": () => a.table("Limit monitoring"),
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
  const a = await openApp("reports/limit-monitoring");
  t.after(a.close);
  await a.until(() => a.table("Limit monitoring"), "Limit Monitoring by its link");
  assert.equal(a.crumb(), "Limit Monitoring Report");
  a.dom.window.location.hash = "reports";
  await a.until(() => a.tile("dpd"), "the tiles again");
  a.dom.window.location.hash = "reports/no-such-report";
  await a.pause();
  await a.until(() => a.tile("dpd"), "an unknown report is the tiles");
});

test("navigation: the sidebar has no Collateral shortfall monitoring; #risk opens the Limit Monitoring Report; other pages unchanged", async (t) => {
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
  a.dom.window.location.hash = "risk";
  await a.until(() => a.table("Limit monitoring") && nav("Reports & audit").getAttribute("aria-current") === "page", "#risk → Limit Monitoring");
  nav("Reports & audit").click();
  await a.until(() => a.tile("dpd") && !a.table("Limit monitoring"), "the tiles from the sidebar");
  assert.deepEqual(a.errors, []);
});

/* ── The list reports ──────────────────────────────────────────────────────────────────── */

/* Each list report: the DPD layout's panels in order, an As of stamp, Apply and Reset. */
function assertReportLayout(a, title) {
  assert.deepEqual(
    [...a.doc.querySelectorAll(".list-report > div > .panel > .panel-head h3")].map((h) => h.textContent),
    [title, "Report Summary", "Generated Report"],
  );
  assert.match(a.doc.querySelector(".list-asof").textContent, /^As of \d{2}-\d{2}-\d{4} \d{2}:\d{2}$/);
  assert.ok(a.button("Apply") && a.button("Reset"));
  for (const label of ["Company Code", "Customer"]) assert.ok(a.field(label), label);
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
    "Total Sanctioned Amount": "₹8.00 L",
    "Total Utilised": "₹2.00 L",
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

test("Collateral List: one row per line of the approved sanctions; KPIs, total value and max loan totalled; filter by security", async (t) => {
  const a = await openApp("reports/collateral-list");
  t.after(a.close);
  await a.until(() => a.rows("Collateral List").length, "rows");
  assertReportLayout(a, "Collateral List");
  const heads = a.heads("Collateral List");
  for (const h of ["Request Id", "Facility No", "Business partner", "Security class", "Quantity", "Value (₹)", "Total value (₹)", "LTV", "Max loan (₹)"])
    assert.ok(heads.some((x) => x.startsWith(h)), h);
  assert.equal(a.rows("Collateral List").length, 3, "lines of 101 and 104 only");
  // 100 × 2,500 + 40 × 3,000 + 20 × 2,500 = 4,20,000; max loan half of it.
  assert.deepEqual(a.facts(), {
    "Collateral Lines": "3",
    "Total Quantity": "160",
    "Total Collateral Value": "₹4.20 L",
    "Total Max Eligible Loan": "₹2.10 L",
    "Distinct Securities": "2",
  });
  const foot = a.totals("Collateral List").join("|");
  assert.match(foot, /4,20,000\.00/);
  assert.match(foot, /2,10,000\.00/);
  a.type("Security class", "TEST-CLASS-2");
  a.button("Apply").click();
  await a.until(() => a.rows("Collateral List").length === 1, "by security");
  assert.equal(a.facts()["Total Collateral Value"], "₹1.20 L");
  assert.deepEqual(a.errors, []);
});

test("Drawdown List: SAP's drawdowns; KPIs by status, the amount totalled; filter by customer and value date; opened read-only", async (t) => {
  const a = await openApp("reports/drawdown-list", "checker");
  t.after(a.close);
  await a.until(() => a.rows("Drawdown List").length, "rows");
  assertReportLayout(a, "Drawdown List");
  assert.equal(a.rows("Drawdown List").length, 2, "every status, not a tab");
  assert.deepEqual(a.facts(), { Drawdowns: "2", "Total Drawdown Amount": "₹1.00 L", Pending: "1", Approved: "1", Reversed: "0", Rejected: "0" });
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
const openLm = async (t, role = "checker", { all = true, book, receipts } = {}) => {
  const a = await openApp("reports/limit-monitoring", role, { sanctions: MONITORED, book, receipts });
  t.after(a.close);
  await a.until(() => a.rows(LM).length, "rows");
  // The table's first effects (its page reset) run before a reader could click.
  await a.pause();
  // Every facility on one page, unless the test pages through them.
  if (all) {
    a.setValue(a.doc.querySelector('select[aria-label="Rows per page"]'), "20");
    await a.until(() => a.rows(LM).length === 12, "every row");
  }
  return a;
};
const allRows = async (a) => {
  a.setValue(a.doc.querySelector('select[aria-label="Rows per page"]'), "20");
  await a.until(() => a.rows(LM).length === 12, "every row");
  return Object.fromEntries(
    a.rows(LM).map((tr) => {
      const td = [...tr.querySelectorAll("td")];
      return [td[1].querySelector("b").textContent, { tr, td, button: td[8].querySelector("button") }];
    }),
  );
};

test("Limit Monitoring Report: heading, the run's dates, the cards and the columns; Status and Action in columns of their own", async (t) => {
  const a = await openLm(t);
  assert.equal(a.doc.querySelector(".lm-head h2").textContent, "Limit Monitoring Report");
  assert.match(a.doc.querySelector(".lm-head p").textContent, /^Monitor collateral valuation changes and identify facilities requiring attention\.$/);
  assert.match(a.doc.querySelector(".lm-meta").textContent, /Updated: FSDB's price at 04-11-2026 15:25.*Previous: the last daily run's value \(3\), else the value at sanction \(9\)\./);
  assert.equal(a.doc.querySelector(".lm-sample"), null, "no sample data");
  assert.deepEqual(
    [...a.doc.querySelectorAll(".lm-stats .stat")].map((s) => [s.querySelector("span").textContent, s.querySelector("strong").textContent]),
    [
      ["Total Facilities Monitored", "12"],
      ["Collateral Value Decreased", "4"],
      ["Action Required", "4"],
      ["No Action Required", "6"],
    ],
  );
  assert.deepEqual(a.heads(LM), [
    "Class ID",
    "Facility ID",
    "Previous Collateral Value (₹)",
    "Updated Collateral Value (₹)",
    "Quantity",
    "LTV (%)",
    "Creation Date",
    "Status",
    "Action",
  ]);
  assert.match(a.doc.querySelector(".lm-unvalued-note").textContent, /2 facilities have no comparison/);
  const r = await allRows(a);
  // Facility 100601: its run's lines, its customer, the run's dates under the values.
  const first = r["100601"].td.map((td) => td.textContent);
  assert.equal(first[0], "TEST-CLASS-1Test Security One");
  assert.equal(first[1], "100601Customer 1");
  assert.equal(first[2], "1,00,000.00Run 03-11-2026");
  // At sanction: the sanction's creation date alone (human, 2026-11-04).
  assert.match(r["100607"].td[2].textContent, /\d\.\d{2}\d{2}-\d{2}-\d{4}$/);
  assert.doesNotMatch(r["100607"].td[2].textContent, /At sanction/);
  // The numbers are links, as in the other tables: the class, the facility and its customer.
  assert.ok(r["100601"].td[0].querySelector("button.table-link"), "Class ID link");
  assert.equal(r["100601"].td[1].querySelectorAll("button.table-link").length, 2, "Facility ID and customer links");
  assert.equal(first[6], "11-10-2026");
  // Every Action cell holds its button alone, so the buttons line up down the column.
  for (const { td } of Object.values(r)) {
    assert.equal(td[8].querySelectorAll("button").length, 1);
    assert.equal(td[8].textContent, "Action");
  }
  assert.equal(a.table(LM).querySelector("tfoot"), null, "no totals of collateral values");
  assert.deepEqual(a.errors, []);
});

test("Limit Monitoring Report: lower → enabled, Action Required; equal or higher → disabled; not valued or one run only → disabled, —", async (t) => {
  const a = await openLm(t);
  const r = await allRows(a);
  const fell = r["100601"];
  assert.equal(fell.button.disabled, false);
  assert.equal(fell.td[7].textContent, "Action Required");
  assert.equal(fell.td[3].querySelector(".lm-change.down").textContent, "−10,000.00");
  for (const [id, change] of [["100602", "+10,000.00"], ["100603", "No change"]]) {
    assert.equal(r[id].button.disabled, true, id);
    assert.equal(r[id].td[7].textContent, "No Action Required", id);
    assert.equal(r[id].td[3].querySelector(".lm-change").textContent, change, id);
  }
  for (const id of ["100604", "100605"]) {
    assert.equal(r[id].button.disabled, true, id);
    assert.equal(r[id].td[7].textContent, "—", id);
  }
  assert.match(r["100604"].td[3].textContent, /Not valued/);
  assert.match(r["100604"].td[3].querySelector("[title]").title, /Valuation unavailable for INE000TEST4/);
  assert.match(r["100605"].td[2].textContent, /No earlier value/);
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
  assert.equal(a.asked.filter(([m]) => m !== "GET").length, 0, "nothing sent");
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
  assert.equal(a.asked.filter(([m]) => m !== "GET").length, 0, "nothing sent");
});

test("Limit Monitoring Report: Do Prepayment opens Prepayment with the facility's company code and a note", async (t) => {
  const a = await openLm(t, "maker", { receipts: [RECEIPT_100607] });
  await choose(a, "100607", "Do Prepayment");
  await a.until(() => a.dom.window.location.hash === "#prepayment" && a.doc.querySelector(".pp-handoff"), "Prepayment");
  assert.match(a.doc.querySelector(".pp-handoff").textContent, /Opened from the Limit Monitoring Report for Facility 100607 \(Customer 7\): its collateral value fell by ₹5,000\.00/);
  await a.until(() => a.field("Co. Code")?.value === "1000", "the company code selected");
  assert.ok(a.asked.some(([, url]) => url === "/api/sap/prepayment-book?companyCode=1000"));
  assert.equal(a.asked.filter(([m]) => m !== "GET").length, 0, "nothing sent");
});

/* Facility 100607 (customer 0700002007, its value down ₹5,000): one disbursement with ₹2,00,000 of
   principal ahead and one receipt with ₹3,000 of balance for its sanction. Amounts in paise. */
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
  assert.equal(a.field("Prepayment Type").value, "03", "Partial Prepayment");
  // The fall is ₹5,000, the receipt holds ₹3,000: the suggestion is the smaller.
  assert.equal(a.field("Prepayment Amount").value, "3,000.00");
  assert.match(a.doc.querySelector(".pp-handoff").textContent, /suggested amount/);
  assert.equal(a.asked.filter(([m]) => m !== "GET").length, 0, "nothing sent");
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
  assert.equal(a.asked.filter(([m]) => m !== "GET").length, 0, "nothing sent until the maker saves");
  // 100606's sanction is approved: its application opens, as the pop-up says.
  a.dom.window.location.hash = "reports/limit-monitoring";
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
  await a.until(() => a.dom.window.location.hash === "#proposals" && a.dialog(), "the application");
  assert.match(a.dialog().getAttribute("aria-label"), /^Add collateral · Sanction No\. /);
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
  a.button("Refresh").click();
  await a.until(() => a.asked.some(([, url]) => url === "/api/collateral-monitoring/live?fresh=1"), "valued again");
  assert.ok(!a.asked.some(([m]) => m === "POST"), "nothing run or written");
});

test("Limit Monitoring Report: a loading state while valuing, a clear error when SAP / FSDB cannot be reached, and no facility said so", async (t) => {
  let release;
  const a = await openApp("reports/limit-monitoring", "maker", {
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
  const b = await openApp("reports/limit-monitoring", "maker", { sanctions: [], live: () => ({ date: "2026-11-04", valuedAt: "", errors: [], loans: [] }) });
  t.after(b.close);
  await b.until(() => /No facility to monitor/.test(b.doc.body.textContent), "empty");
});

test("Limit Monitoring Report: search, sort and pages through the shared table", async (t) => {
  const a = await openLm(t, "checker", { all: false });
  const facilities = () => a.rows(LM).map((tr) => tr.querySelectorAll("td")[1].querySelector("b").textContent);
  assert.match(a.doc.querySelector(".lm .table-footer").textContent, /Showing 1–10 of 12/);
  a.button("Next", a.doc.querySelector(".lm .table-footer")).click();
  await a.until(() => a.rows(LM).length === 2, "page 2");
  assert.deepEqual(facilities(), ["100602", "100601"], "the oldest sanctions last");
  a.button("Previous", a.doc.querySelector(".lm .table-footer")).click();
  await a.until(() => a.rows(LM).length === 10, "page 1");
  a.type("Search Limit monitoring", "100604");
  await a.until(() => a.rows(LM).length === 1, "one facility");
  a.type("Search Limit monitoring", "Action Required");
  await a.until(() => a.rows(LM).length === 10, "Action Required and No Action Required");
  a.type("Search Limit monitoring", "No Action Required");
  await a.until(() => a.rows(LM).length === 6, "by status");
  a.type("Search Limit monitoring", "");
  await a.until(() => a.rows(LM).length === 10, "all again");
  const sortBy = (label) => [...a.table(LM).querySelectorAll("thead th button")].find((b) => b.textContent.startsWith(label)).click();
  sortBy("Previous Collateral Value");
  await a.until(() => facilities()[0] === "100610", "ascending");
  sortBy("Previous Collateral Value");
  await a.until(() => facilities()[0] === "100606", "descending");
  assert.equal([...a.table(LM).querySelectorAll("thead th")].at(-1).querySelector("button"), null, "Action is not a sort");
  assert.deepEqual(a.errors, []);
});

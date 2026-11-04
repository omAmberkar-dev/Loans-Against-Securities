import { disbursementCharges } from "../server/services/dpd-charges.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * The DPD / Ageing Report screen (human, 2026-10-15): the SAP prototype ZFS_LMSDEMO_R009's
 * screen ("DPD HTML") in LAS, the only report under Reports & audit, for makers and checkers
 * alike, shown without the report rail, on one screen: Selection Criteria (Month required, the
 * key date its last day; Customer No. and Disbursement No. picked from the approved drawdowns,
 * human 2026-11-02; Generate Report, Reset),
 * then, in this order (human, 2026-10-16), Report Summary (the KPI cards, a checker's Update), Generated Report
 * (sortable, with its record count, hotspots and the chart filter), Analysis (the DPD bucket comparison, the ageing donut, the loan distribution by customer,
 * the classification table); validation, loading, empty and error states. Penal Charges
 * (human, 2026-11-03) are worked out on the screen from each row's dues and the receipts'
 * allocation history, worked out by the server (server/services/dpd-charges.mjs; tests/dpd-charges.test.mjs).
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

/* What the server answers (server/services/dpd-report.mjs's shape). Customer 700001001 is
   the sample workspace's C0001 (sapCustomer 0700001001), so its number opens the customer. */
const ROWS = [
  {
    companyCode: "1000",
    customerNo: "700001001",
    customerName: "Anil Gupta",
    disbursementNo: "70000010",
    sanctionNo: "100353",
    oldestDueDate: "2026-09-30",
    dpd: 15,
    classification: "SMA-0",
    currency: "INR",
    principal: 1250000,
    overduePrincipal: 50000,
    interest: 600.25,
    // Paid 200 on 15-10, 300 on 20-10, 500 on 30-10 (RECEIPTS): at 18%, 6.90 + 1.97 + 2.47.
    dues: [{ dueDate: "2026-10-01", payDate: "2026-10-01", flowType: "1200", kind: "interest", amount: 1000, paid: 1000 }],
  },
  {
    companyCode: "1000",
    customerNo: "700001001",
    customerName: "Anil Gupta",
    disbursementNo: "70000012",
    sanctionNo: "100353",
    oldestDueDate: "2026-06-30",
    dpd: 107,
    classification: "NPA",
    currency: "INR",
    principal: 15000,
    overduePrincipal: 15000,
    interest: 250,
    // Unpaid: 10,000 × 18% × 60 / 365 = 295.89.
    dues: [{ dueDate: "2026-09-01", payDate: "2026-09-01", flowType: "1110", kind: "principal", amount: 10000, paid: 0 }],
  },
  {
    companyCode: "1000",
    customerNo: "700000122",
    customerName: "",
    disbursementNo: "70000011",
    sanctionNo: "100354",
    oldestDueDate: "",
    dpd: 0,
    classification: "Standard",
    currency: "INR",
    principal: 0,
    overduePrincipal: 0,
    interest: 0,
    // Its sanction has no penal rate: unavailable, never 0.
    dues: [{ dueDate: "2026-09-01", payDate: "2026-09-01", flowType: "1200", kind: "interest", amount: 500, paid: 0 }],
  },
];
/* The approved drawdowns the pick lists are built from, their sanctions (P2026-001 with an 18%
   penal rate, P2026-002 with none), and the receipts that paid 70000010's due. */
const DRAWDOWNS = [
  ["70000010", "P2026-001", "100353"],
  ["70000012", "P2026-001", "100353"],
  ["70000011", "P2026-002", "100354"],
].map(([number, proposalId, sanctionNo], i) => ({
  id: `1000/${i + 1}`,
  type: "Drawdown",
  proposalId,
  sanctionNo,
  amount: 100000,
  status: "Approved",
  sapInstrument: { number, companyCode: "1000" },
  terms: {},
  fees: [],
  createdAt: "2026-09-01",
  createdBy: "maker",
}));
const RECEIPTS = [
  ["101", "2026-10-15", 200],
  ["102", "2026-10-20", 300],
  ["103", "2026-10-30", 500],
].map(([srNo, date, amount]) => ({
  id: `1000/${srNo}`,
  srNo,
  companyCode: "1000",
  customerCode: "0700001001",
  proposalId: "P2026-001",
  disbursementNo: "70000010",
  date,
  amount,
  status: "Allocated",
  cancelled: false,
  allocations: [],
  allocationHistory: [{ allocationNo: srNo, receiptNo: srNo, companyCode: "1000", disbursementNo: "70000010", payDate: "2026-10-01", flowType: "1200", amount }],
}));
function state() {
  const s = snapshot(seed());
  const p = (id) => s.proposals.find((x) => x.id === id);
  Object.assign(p("P2026-001"), { companyCode: "1000", partner: "0700001001", sanctionNo: "100353", penalCharges: 18 });
  Object.assign(p("P2026-002"), { companyCode: "1000", partner: "0700000122", partnerDesc: "", sanctionNo: "100354", penalCharges: null });
  return { ...s, requests: DRAWDOWNS, receipts: RECEIPTS };
}
const BANDS = [
  ["Standard", "0"],
  ["SMA-0", "1–30"],
  ["SMA-1", "31–60"],
  ["SMA-2", "61–90"],
  ["NPA", "Above 90"],
];
/* A report of these rows, each with its DPD amounts as the server works them out (the
   sanction's penal rate, the receipts' history), its analysis summed from them as the server
   sums it. */
const RATES = { 70000010: 18, 70000012: 18, 70000011: null };
const charged = (row) => {
  const c = disbursementCharges({ dues: row.dues, receipts: RECEIPTS, companyCode: row.companyCode, disbursementNo: row.disbursementNo, keyDate: "2026-10-31", rate: RATES[row.disbursementNo] });
  return { ...row, penalRate: RATES[row.disbursementNo], penalMonth: c.monthAmount, penalToDate: c.toDateAmount, penalAvailable: c.available, penalReason: c.reason, penalIncomplete: c.incomplete, instalments: c.instalments };
};
function reportOf(plain, extra = {}) {
  const rows = plain.map(charged);
  const known = rows.filter((r) => r.penalAvailable);
  const sum = (list, k) => Math.round(list.reduce((s, r) => s + r[k] * 100, 0)) / 100;
  return {
    source: "sap",
    keyDate: "2026-10-31",
    testRun: true,
    policy: { source: "RBI SMA / NPA (human, 2026-10-15)" },
    currencies: [...new Set(rows.map((r) => r.currency))].sort(),
    rows,
    analysis: {
      byClass: BANDS.map(([classification, range]) => {
        const mine = rows.filter((r) => r.classification === classification);
        return {
          classification,
          range,
          accounts: mine.length,
          principal: sum(mine, "principal"),
          overduePrincipal: sum(mine, "overduePrincipal"),
          interest: sum(mine, "interest"),
        };
      }),
      total: {
        accounts: rows.length,
        principal: sum(rows, "principal"),
        overduePrincipal: sum(rows, "overduePrincipal"),
        interest: sum(rows, "interest"),
        overdueAmount: Math.round(rows.reduce((s, r) => s + (r.overduePrincipal + r.interest) * 100, 0)) / 100,
        overdueAccounts: rows.filter((r) => r.dpd > 0).length,
        maxDpd: rows.reduce((m, r) => Math.max(m, r.dpd), 0),
        penalMonth: known.length ? known.reduce((s, r) => s + r.penalMonth, 0) : null,
        penalToDate: known.length ? known.reduce((s, r) => s + r.penalToDate, 0) : null,
        penalMissing: rows.length - known.length,
      },
    },
    ...extra,
  };
}
const REPORT = reportOf(ROWS);

/* Opened by the report's own link (#reports/dpd); #reports itself is the tiles (human, 2026-11-04). */
async function openApp(answer, role = "checker", hash = "reports/dpd") {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: `http://localhost/#${hash}`,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const asked = [];
  const commands = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok(state());
    if (url.startsWith("/api/reports/dpd?")) {
      const q = Object.fromEntries(new URL(url, "http://localhost").searchParams);
      asked.push(q);
      return answer(q);
    }
    if (init?.method === "POST") commands.push(url);
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 20));
  async function until(fn, what = "") {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  }
  const input = (label) => doc.querySelector(`input[aria-label="${label}"]`);
  const type = (label, value) => {
    const el = input(label);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  // The Customer No. and Disbursement No. pick lists: a value picked, as a "change".
  const select = (label) => doc.querySelector(`select[aria-label="${label}"]`);
  const pick = (label, value) => {
    const el = select(label);
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  const options = (label) => [...select(label).options].map((o) => [o.value, o.textContent]);
  const button = (text) => [...doc.querySelectorAll(".report-body button")].find((b) => b.textContent.trim() === text);
  const table = () => doc.querySelector('table[aria-label="DPD report"]');
  const heads = () => [...(table()?.querySelectorAll("thead th") || [])].map((th) => th.textContent);
  const cells = () => [...(table()?.querySelectorAll("tbody tr") || [])].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
  const analysis = () =>
    [...(doc.querySelector('table[aria-label="DPD analysis"]')?.querySelectorAll("tbody tr, tfoot tr") || [])].map((tr) => [...tr.children].map((c) => c.textContent));
  const problems = () => [...doc.querySelectorAll(".dpd-problems li")].map((li) => li.textContent);
  const body = () => doc.querySelector(".report-body").textContent;
  // The charts: the bucket comparison, the ageing donut, the customers (not the summary table's card).
  const cards = () => [...doc.querySelectorAll(".dpd-chart-card:not(.dpd-summary-card)")];
  const groups = (card) => [...card.querySelectorAll(".dpd-group")].map((g) => g.getAttribute("aria-label"));
  const choose = (card, text) => [...card.querySelectorAll(".dpd-seg button")].find((b) => b.textContent === text).click();
  const slices = (card) => [...card.querySelectorAll(".dpd-donut-legend li")].map((li) => li.textContent);

  const showing = () => [...doc.querySelectorAll(".dpd > div")].map((d) => d.querySelector(".panel-head h3")?.textContent);
  return { dom, doc, asked, commands, until, pause, input, type, select, pick, options, button, table, heads, cells, analysis, problems, body, cards, groups, choose, slices, showing };
}

const json = (status, data) => ({ ok: status < 400, status, json: async () => data });

/* The DPD report's link opens it; generate it for October 2026 (key date 31-10-2026) as a test run. */
async function generated(a, month = "2026-10") {
  await a.until(() => a.input("Month"), "DPD screen");
  a.type("Month", month);
  a.button("Generate Report").click();
  await a.until(() => a.table(), "report table");
}

for (const role of ["maker", "checker"]) {
  test(`Reports & audit (${role}): #reports/dpd opens the DPD / Ageing Report at once, the full width; no rail, no other report or its cards`, async () => {
    const a = await openApp(() => json(200, REPORT), role);
    await a.until(() => a.input("Month"), "DPD screen without a click");
    assert.equal(a.doc.querySelector(".report-tree"), null);
    assert.equal(a.doc.querySelector(".rail-toggle"), null);
    assert.ok(a.doc.querySelector(".report-layout.single"));
    assert.equal(a.doc.querySelector(".report-stats"), null, "the headline cards open hidden reports");
    assert.equal(a.doc.querySelectorAll(".report-body .dpd").length, 1, "once");
    // The bell opens its own panel over the page; the DPD report stays where it is.
    a.doc.querySelector('.nb button.notify').click();
    await a.pause();
    assert.ok(a.doc.querySelector('.nb-panel[role="dialog"]'), "the notifications panel");
    assert.ok(a.input("Month"));
    a.dom.window.close();
  });

  test(`Reports & audit (${role}): the DPD Report tile opens the same screen, the breadcrumb returns to the tiles`, async () => {
    const a = await openApp(() => json(200, REPORT), role, "reports");
    await a.until(() => a.doc.querySelector('.report-tile[data-report="dpd"]'), "the tiles");
    assert.equal(a.input("Month"), null, "no report before a tile is chosen");
    a.doc.querySelector('.report-tile[data-report="dpd"]').click();
    await a.until(() => a.input("Month"), "DPD screen");
    await a.until(() => a.dom.window.location.hash === "#reports/dpd", "the report's link");
    assert.ok(a.doc.querySelector(".report-layout.single"));
    assert.equal(a.doc.querySelector(".report-tree"), null);
    assert.equal(a.doc.querySelector('.report-crumb [aria-current="page"]').textContent, "DPD Report");
    a.doc.querySelector('.report-crumb button').click();
    await a.until(() => a.doc.querySelector(".report-tiles") && !a.input("Month"), "back to the tiles");
    a.dom.window.close();
  });
}

test("DPD / Ageing Report: one screen, no tabs; the selection, then the KPI cards, the report, the charts and the all-time insights under it", async () => {
  let release;
  const a = await openApp(() => new Promise((r) => (release = () => r(json(200, REPORT)))));
  await a.until(() => a.input("Month"), "DPD screen");
  assert.equal(a.doc.querySelector(".dpd .tabs"), null, "no tabs");
  assert.equal(a.doc.querySelector(".dpd [hidden]"), null, "nothing hidden away");
  // Before a report: the selection, and under it the reference's empty state.
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Generated Report"]);
  assert.match(a.body(), /No Report GeneratedSelect the Month above, then Generate Report\./);
  // Generate: loading under the selection, then the KPI cards, the report, the charts and the all-time insights.
  a.type("Month", "2026-10");
  a.button("Generate Report").click();
  await a.until(() => /Reading the disbursements' dues from SAP/.test(a.body()), "loading");
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Generated Report"]);
  release();
  await a.until(() => a.table(), "report table");
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Report Summary", "Generated Report", "Analysis (As of 31-10-2026)"]);
  assert.ok(a.doc.querySelectorAll(".dpd > .dpd-results")[0].querySelector(".dpd-facts"), "the KPI cards first");
  assert.match(a.doc.querySelector(".dpd-facts").textContent, /Total Disbursements3/);
  // No all-time insights panel: LAS cannot read them, so it takes no space (human, 2026-10-28).
  assert.doesNotMatch(a.body(), /Overall Portfolio Insights/);
  a.dom.window.close();
});

test("DPD / Ageing Report: the selection, its checks, Generate for each filter, empty, error, reset", async () => {
  let reply = () => json(200, REPORT);
  const a = await openApp((q) => reply(q));
  await a.until(() => a.input("Month"), "DPD screen");

  // One compact row, as the other pages' criteria: Month (the only date), Customer No. and
  // Disbursement No. on the shared width scale, then Generate Report and Reset. No ranges, no
  // amount conversion, no Key Date of its own (human, 2026-11-02).
  assert.deepEqual(
    [...a.doc.querySelectorAll(".dpd-criteria .field > span")].map((s) => s.textContent),
    ["Month *", "Customer No.", "Disbursement No."],
  );
  assert.deepEqual(
    [...a.doc.querySelectorAll(".dpd-criteria .field")].map((f) => f.dataset.size),
    ["sm", "md", "md"],
  );
  assert.deepEqual(
    [...a.doc.querySelectorAll(".dpd-criteria .dpd-run button")].map((b) => b.textContent),
    ["Generate Report", "Reset"],
  );
  assert.doesNotMatch(a.doc.querySelector(".dpd").textContent, /Loan Account|From|Amount Conversion|Thousand|Lakhs|Crores/);
  assert.equal(a.doc.querySelector('input[type="radio"]'), null);
  // The prototype's start: no month. Every report is a test run, so there is no Test Run box
  // (human, 2026-10-26), and no key date to type.
  assert.equal(a.input("Month").value, "");
  assert.equal(a.input("Month").getAttribute("type"), "month");
  assert.equal(a.input("Key Date"), null, "the month is the only date");
  assert.equal(a.input("Test Run"), null, "no Test Run box");
  // The pick lists: the approved drawdowns' customers and disbursements, blank for all.
  assert.deepEqual(a.options("Customer No."), [
    ["", "All customers"],
    ["700000122", "700000122"],
    ["700001001", "700001001 – Anil Gupta"],
  ]);
  assert.deepEqual(a.options("Disbursement No."), [
    ["", "All disbursements"],
    ["70000010", "70000010 – Sanction 100353"],
    ["70000011", "70000011 – Sanction 100354"],
    ["70000012", "70000012 – Sanction 100353"],
  ]);
  // A customer narrows the disbursements to its own; a disbursement brings its customer.
  a.pick("Customer No.", "700001001");
  await a.until(() => a.options("Disbursement No.").length === 3, "the customer's disbursements");
  assert.deepEqual(a.options("Disbursement No.").map(([v]) => v), ["", "70000010", "70000012"]);
  a.pick("Customer No.", "");
  await a.until(() => a.options("Disbursement No.").length === 4, "every disbursement again");
  a.pick("Disbursement No.", "70000011");
  await a.until(() => a.select("Customer No.").value === "700000122", "its customer");
  // Another customer drops a disbursement that is not its own.
  a.pick("Customer No.", "700001001");
  await a.until(() => a.select("Disbursement No.").value === "", "disbursement dropped");
  a.pick("Customer No.", "");
  await a.pause();

  // Checks: nothing is asked of the server until the selection is right.
  a.button("Generate Report").click();
  await a.until(() => a.problems().length, "problems shown");
  assert.deepEqual(a.problems(), ["Month is mandatory."]);
  assert.equal(a.input("Month").getAttribute("aria-invalid"), "true");
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Generated Report"], "no report yet");
  assert.equal(a.asked.length, 0);

  // Month only: every disbursement, as of the month's last day. Asked once; a second submit
  // while loading sends nothing.
  a.type("Month", "2026-10");
  let release;
  reply = () => new Promise((r) => (release = () => r(json(200, REPORT))));
  await a.pause();
  a.button("Generate Report").click();
  await a.until(() => a.asked.length === 1 && /Reading the disbursements' dues from SAP/.test(a.body()), "loading");
  assert.ok(a.doc.querySelector(".dpd-run button[type=submit]").disabled);
  a.doc.querySelector(".dpd-criteria").dispatchEvent(new a.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await a.pause();
  assert.equal(a.asked.length, 1);
  assert.deepEqual(a.asked[0], { keyDate: "2026-10-31", customer: "", disbursement: "", testRun: "true" });
  release();
  await a.until(() => a.table(), "report table");

  // The report: the reference's columns and the penal charges, amounts as SAP holds them with
  // Indian grouping, its count, the test run's message.
  assert.deepEqual(a.heads(), [
    "Customer No.",
    "Customer Name",
    "Disbursement No.",
    "DPD",
    "Asset Classification",
    "Outstanding Principal (₹)",
    "Overdue Principal (₹)",
    "Overdue Interest (₹)",
    "DPD Amount, Month (₹)",
    "DPD Amount, To Date (₹)",
  ]);
  assert.deepEqual(a.cells(), [
    ["700001001", "Anil Gupta", "70000010", "15", "SMA-0", "12,50,000.00", "50,000.00", "600.25", "10.85", "10.85"],
    ["700001001", "Anil Gupta", "70000012", "107", "NPA", "15,000.00", "15,000.00", "250.00", "152.88", "295.89"],
    // A figure of 0 reads blank (human, 2026-11-03): DPD 0 and the zero amounts.
    ["700000122", "—", "70000011", "", "Standard", "", "", "", "—", "—"],
  ]);
  assert.equal(a.doc.querySelector(".table-count").textContent, "3 Records");
  assert.match(a.body(), /Month end 31-10-2026 · All customers and disbursements · Test run, nothing saved · amounts in ₹/);
  assert.match(a.doc.querySelector(".dpd-notice.info").textContent, /Test run successful: 3 records as of 31-10-2026\. Nothing was saved\./);

  // February: its last day, 28-02-2027.
  reply = () => json(200, REPORT);
  a.type("Month", "2027-02");
  await a.pause();
  a.button("Generate Report").click();
  await a.until(() => a.asked.length === 2, "February");
  assert.equal(a.asked[1].keyDate, "2027-02-28");
  await a.until(() => a.table(), "report again");
  a.type("Month", "2026-10");

  // Customer No. only.
  a.pick("Customer No.", "700001001");
  reply = () => json(200, reportOf(ROWS.slice(0, 2)));
  await a.pause();
  a.button("Generate Report").click();
  await a.until(() => a.cells().length === 2, "one customer's disbursements");
  assert.deepEqual([a.asked.at(-1).customer, a.asked.at(-1).disbursement], ["700001001", ""]);
  // Shown as SAP's screens show it, without the leading zeros.
  assert.match(a.body(), /Customer No\. 700001001 ·/);
  // A disbursement, which brings its customer: both are asked for.
  a.pick("Customer No.", "");
  await a.pause();
  a.pick("Disbursement No.", "70000012");
  reply = () => json(200, reportOf(ROWS.slice(1, 2)));
  await a.pause();
  a.button("Generate Report").click();
  await a.until(() => a.cells().length === 1, "one disbursement");
  assert.deepEqual([a.asked.at(-1).customer, a.asked.at(-1).disbursement], ["700001001", "70000012"]);
  assert.match(a.body(), /Customer No\. 700001001 · Disbursement No\. 70000012 ·/);
  a.pick("Disbursement No.", "");
  await a.pause();

  // Nothing matches: the reference's "No Data Found", and the Analysis says so too.
  reply = () => json(200, reportOf([]));
  a.pick("Customer No.", "700000122");
  await a.pause();
  a.button("Generate Report").click();
  await a.until(() => /No Data FoundNo disbursements match the selection on this key date\./.test(a.body()), "empty");
  assert.equal(a.table(), null);
  assert.equal(a.doc.querySelector(".dpd-notice.info"), null, "no success message for nothing");
  assert.deepEqual(
    a.cards().map((c) => c.querySelector(".dpd-chart-empty")?.textContent),
    ["No disbursements match the selection.", "No disbursements match the selection.", "No disbursements match the selection."],
  );

  // The server refusing or SAP failing: its message, no stale report.
  reply = () => json(502, { error: "SAP is not reachable" });
  a.button("Generate Report").click();
  await a.until(() => /The report could not be generated: SAP is not reachable/.test(a.body()), "error");
  assert.equal(a.doc.querySelector('table[aria-label="DPD analysis"]'), null);

  // Reset while loading: the answer is dropped; the prototype's start again.
  reply = () => new Promise((r) => (release = () => r(json(200, REPORT))));
  a.button("Generate Report").click();
  await a.until(() => /Reading the disbursements' dues/.test(a.body()), "loading again");
  a.button("Reset").click();
  release();
  await a.pause();
  await a.pause();
  assert.equal(a.table(), null);
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Generated Report"]);
  assert.deepEqual(
    [a.input("Month").value, a.select("Customer No.").value, a.select("Disbursement No.").value],
    ["", "", ""],
  );
  assert.equal(a.input("Test Run"), null);
  assert.deepEqual(a.problems(), []);
  assert.match(a.body(), /No Report Generated/);
  assert.deepEqual(a.commands, [], "the report only reads");
  a.dom.window.close();
});

test("DPD / Ageing Report: the table sorts ascending, descending and back; the hotspots open what LAS holds", async () => {
  const a = await openApp(() => json(200, REPORT));
  await generated(a);
  const col = (i) => a.cells().map((c) => c[i]);
  const header = (label) => [...a.table().querySelectorAll("thead th")].find((th) => th.textContent.startsWith(label));
  const order = col(2);
  header("DPD").querySelector("button").click();
  await a.until(() => header("DPD").getAttribute("aria-sort") === "ascending", "asc");
  assert.deepEqual(col(3), ["", "15", "107"]);
  header("DPD").querySelector("button").click();
  await a.until(() => header("DPD").getAttribute("aria-sort") === "descending", "desc");
  assert.deepEqual(col(3), ["107", "15", ""]);
  header("DPD").querySelector("button").click();
  await a.until(() => header("DPD").getAttribute("aria-sort") === "none", "off");
  assert.deepEqual(col(2), order, "the server's order again");
  header("Asset Classification").querySelector("button").click();
  await a.until(() => header("Asset Classification").getAttribute("aria-sort") === "ascending", "text sort");
  assert.deepEqual(col(4), ["NPA", "SMA-0", "Standard"]);

  // The Customer No. opens the customer LAS holds (C0001 is SAP's 0700001001), one LAS does not
  // hold is plain text; the Disbursement No. opens its drawdown.
  const links = [...a.table().querySelectorAll(".dpd-hotspot:not(.dpd-penal)")].map((b) => b.textContent);
  assert.deepEqual(links, ["700001001", "70000012", "700001001", "70000010", "70000011"]);
  a.table().querySelector(".dpd-hotspot").click();
  await a.until(() => a.doc.querySelector("[role=dialog]"), "customer dialog");
  assert.match(a.doc.querySelector("[role=dialog]").textContent, /Anil Gupta/);
  a.dom.window.close();
});

test("DPD / Ageing Report: changing the selection after generating says the report is of the old one", async () => {
  const a = await openApp(() => json(200, REPORT));
  await generated(a);
  assert.equal(a.doc.querySelector(".dpd-stale"), null);
  a.pick("Customer No.", "700001001");
  await a.until(() => a.doc.querySelector(".dpd-stale"), "stale notice");
  assert.match(a.doc.querySelector(".dpd-stale").textContent, /The selection has changed since this report was generated/);
  a.button("Generate Report").click();
  await a.until(() => a.asked.length === 2 && !a.doc.querySelector(".dpd-stale"), "regenerated");
  assert.equal(a.asked[1].customer, "700001001");
  a.dom.window.close();
});

test("DPD / Ageing Report DPD Amount: the server's, for the month and to date, the KPI totals, the dues and periods on a click; — without a penal rate", async () => {
  const a = await openApp(() => json(200, REPORT));
  await generated(a);
  const penal = () => [...a.table().querySelectorAll(".dpd-penal")];
  // 70000010: 200, 300 and 500 paid on 15, 20 and 30-10 at 18%; 70000012 unpaid; 70000011's
  // sanction has no penal rate. Each row: the month, then to date.
  assert.deepEqual(penal().map((b) => b.textContent), ["10.85", "10.85", "152.88", "295.89", "—", "—"]);
  assert.match(penal()[4].title, /no penal interest rate/);
  // The totals leave the unavailable one out, and say so.
  const facts = Object.fromEntries([...a.doc.querySelectorAll(".dpd-facts > div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]));
  assert.equal(facts["DPD Amount, Month (₹)"], "163.73");
  assert.equal(facts["DPD Amount, To Date (₹)"], "306.74");
  assert.match(a.doc.querySelector(".dpd-penal-note").textContent, /leave out 1 disbursement whose DPD amount is unavailable/);
  assert.match(a.table().querySelector("tfoot").textContent, /163\.73/);
  assert.match(a.table().querySelector("tfoot").textContent, /306\.74/);
  // The breakdown: the due, then its periods, the payment date never charged on what it paid.
  penal()[0].click();
  await a.until(() => a.doc.querySelector('[role=dialog][aria-label="DPD Amount · Disbursement 70000010"]'), "breakdown");
  const dialog = a.doc.querySelector("[role=dialog]");
  assert.match(dialog.textContent, /18% p\.a\./);
  assert.match(dialog.textContent, /Actual days ÷ 365/);
  const rows = (name) => [...dialog.querySelectorAll(`table[aria-label="${name}"] tbody tr`)].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
  assert.deepEqual(rows("DPD amount dues"), [
    ["—", "01-10-2026", "1200 – Interest", "1,000.00", "1,000.00", "", "15-10-2026, 20-10-2026, 30-10-2026", "28", "28", "10.85", "10.85", "Paid"],
  ]);
  assert.deepEqual(rows("DPD amount periods"), [
    ["01-10-2026", "1200 – Interest", "02-10-2026", "14-10-2026", "13", "1,000.00", "6.41"],
    ["01-10-2026", "1200 – Interest", "15-10-2026", "19-10-2026", "5", "800.00", "1.97"],
    ["01-10-2026", "1200 – Interest", "20-10-2026", "29-10-2026", "10", "500.00", "2.47"],
  ]);
  dialog.querySelector('button[aria-label="Close dialog"]').click();
  await a.until(() => !a.doc.querySelector("[role=dialog]"), "closed");
  // Unavailable: why, and the periods without an amount.
  penal()[4].click();
  await a.until(() => a.doc.querySelector("[role=dialog]"), "unavailable breakdown");
  assert.match(a.doc.querySelector("[role=dialog]").textContent, /The DPD amount is unavailable: The sanction has no penal interest rate in SAP\./);
  assert.deepEqual(
    // Its September and October periods, each read on its own month.
    [...a.doc.querySelectorAll('[role=dialog] table[aria-label="DPD amount periods"] tbody tr')].map((tr) => tr.lastElementChild.textContent),
    ["—", "—"],
  );
  a.dom.window.close();
});

test("DPD / Ageing Report Analysis: KPI cards, DPD bucket comparison, ageing donut, loan distribution by customer, all from the report's rows", async () => {
  const a = await openApp(() => json(200, REPORT));
  await generated(a);
  const sections = [...a.doc.querySelectorAll(".dpd > .dpd-results")];
  assert.deepEqual(
    sections.map((s) => s.querySelector(".panel-head h3").textContent),
    ["Report Summary", "Generated Report", "Analysis (As of 31-10-2026)"],
  );
  // The KPI cards: the server's totals, in one row at the top, and the penal charges' total.
  assert.deepEqual(
    [...sections[0].querySelectorAll(".dpd-facts > div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]),
    [
      ["Total Disbursements", "3"],
      ["Total Outstanding Principal (₹)", "12,65,000.00"],
      ["Total Overdue Principal (₹)", "65,000.00"],
      ["Total Overdue Interest (₹)", "850.25"],
      ["Total Overdue Amount (₹)", "65,850.25"],
      ["DPD Amount, Month (₹)", "163.73"],
      ["DPD Amount, To Date (₹)", "306.74"],
      ["Overdue Disbursements", "2"],
      ["Highest DPD", "107"],
    ],
  );
  const [byBucket, donut, byCustomer] = a.cards();
  assert.deepEqual(
    [...sections[2].querySelectorAll(".dpd-chart-card h4")].map((h) => h.textContent),
    ["DPD Bucket Comparison", "Ageing Distribution", "Loan Distribution by Customer", "Classification Summary"],
  );

  // Buckets: every band of the policy, in its order, with outstanding, overdue principal and overdue interest side by side.
  assert.deepEqual(a.groups(byBucket), [
    "Standard: 1 disbursement, outstanding principal 0.00, overdue principal 0.00, overdue interest 0.00 ₹",
    "SMA-0: 1 disbursement, outstanding principal 12,50,000.00, overdue principal 50,000.00, overdue interest 600.25 ₹",
    "SMA-1: 0 disbursements, outstanding principal 0.00, overdue principal 0.00, overdue interest 0.00 ₹",
    "SMA-2: 0 disbursements, outstanding principal 0.00, overdue principal 0.00, overdue interest 0.00 ₹",
    "NPA: 1 disbursement, outstanding principal 15,000.00, overdue principal 15,000.00, overdue interest 250.00 ₹",
  ]);
  const bars = (card) => [...card.querySelectorAll(".dpd-bar")].map((b) => b.getAttribute("class").replace("dpd-bar ", ""));
  assert.deepEqual(bars(byBucket), ["outstanding", "principal", "interest", "outstanding", "principal", "interest"]);
  // A bucket with no disbursements is drawn but filters nothing.
  assert.deepEqual(
    [...byBucket.querySelectorAll(".dpd-group")].map((g) => g.getAttribute("role")),
    ["button", "button", null, null, "button"],
  );
  // Hover: every figure of the bucket.
  byBucket.querySelectorAll(".dpd-group")[1].dispatchEvent(new a.dom.window.Event("mouseover", { bubbles: true }));
  await a.until(() => byBucket.querySelector(".dpd-tip"), "tooltip");
  assert.match(
    byBucket.querySelector(".dpd-tip").textContent,
    /^SMA-0DPD 1–30 · 1 disbursementOutstanding principal \(₹\)12,50,000\.00Overdue principal \(₹\)50,000\.00Overdue interest \(₹\)600\.25Overdue amount \(₹\)50,600\.25Click to filter the report to this\.$/,
  );
  // The legend switches a series off and on, as the reference's does.
  const legend = (card, name) => [...card.querySelectorAll(".dpd-legend button")].find((b) => b.textContent === name);
  assert.deepEqual(
    [...byBucket.querySelectorAll(".dpd-legend button")].map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
    [
      ["Outstanding principal", "true"],
      ["Overdue principal", "true"],
      ["Overdue interest", "true"],
    ],
  );
  legend(byBucket, "Outstanding principal").click();
  await a.until(() => legend(byBucket, "Outstanding principal").getAttribute("aria-pressed") === "false", "outstanding off");
  assert.deepEqual(bars(byBucket), ["principal", "interest", "principal", "interest"]);
  legend(byBucket, "Outstanding principal").click();
  await a.until(() => bars(byBucket).length === 6, "outstanding on");

  // The ageing donut: every bucket's figure and share, of the outstanding principal first.
  assert.deepEqual(
    [...donut.querySelectorAll('.dpd-seg[aria-label="Share of"] button')].map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
    [
      ["Outstanding", "true"],
      ["Overdue", "false"],
      ["Disbursements", "false"],
    ],
  );
  assert.deepEqual(a.slices(donut), ["StandardDPD 00.0%", "SMA-0DPD 1–3012,50,000.0098.8%", "SMA-1DPD 31–600.0%", "SMA-2DPD 61–900.0%", "NPADPD Above 9015,000.001.2%"]);
  assert.equal(donut.querySelectorAll(".dpd-slice").length, 2, "a slice for each bucket with an amount");
  assert.equal(donut.querySelector(".dpd-donut-value").textContent, "12,65,000.00");
  assert.equal(donut.querySelector(".dpd-donut-label").textContent, "Outstanding (₹)");
  a.choose(donut, "Overdue");
  await a.until(() => donut.querySelector(".dpd-donut-value").textContent === "65,850.25", "overdue share");
  assert.deepEqual(a.slices(donut), ["StandardDPD 00.0%", "SMA-0DPD 1–3050,600.2576.8%", "SMA-1DPD 31–600.0%", "SMA-2DPD 61–900.0%", "NPADPD Above 9015,250.0023.2%"]);
  a.choose(donut, "Disbursements");
  await a.until(() => donut.querySelector(".dpd-donut-value").textContent === "3", "disbursement share");
  assert.deepEqual(a.slices(donut), ["StandardDPD 0133.3%", "SMA-0DPD 1–30133.3%", "SMA-1DPD 31–6000.0%", "SMA-2DPD 61–9000.0%", "NPADPD Above 90133.3%"]);
  assert.equal(donut.querySelectorAll(".dpd-slice").length, 3);
  assert.equal(donut.querySelector(".dpd-donut-label").textContent, "Disbursements");
  // A bucket keeps its colour whatever the measure: its place on the ageing ramp.
  const colours = () => [...donut.querySelectorAll(".dpd-donut-legend i")].map((i) => i.getAttribute("style"));
  assert.equal(new Set(colours()).size, 5, "a colour per bucket");
  const before = colours();
  a.choose(donut, "Outstanding");
  await a.until(() => donut.querySelector(".dpd-donut-value").textContent === "12,65,000.00", "outstanding again");
  assert.deepEqual(colours(), before);

  // Customers: ranked by overdue amount (only those with one), Top 5 of the Top 3/5/10/15.
  assert.deepEqual(a.groups(byCustomer), ["Anil Gupta (700001001): overdue principal 65,000.00, overdue interest 850.25, overdue amount 65,850.25 ₹"]);
  assert.deepEqual(
    [...byCustomer.querySelectorAll('.dpd-seg[aria-label="Customers shown"] button')].map((b) => [b.textContent, b.getAttribute("aria-pressed")]),
    [
      ["Top 3", "false"],
      ["Top 5", "true"],
      ["Top 10", "false"],
      ["Top 15", "false"],
    ],
  );
  assert.match(byCustomer.textContent, /Customers ranked by overdue amount \(overdue principal \+ overdue interest\) · top 1 of 1 customer with an overdue amount/);

  // The classification table: every band, totals that match the cards.
  assert.deepEqual(a.analysis(), [
    ["StandardDPD 0", "1", "", "", ""],
    ["SMA-0DPD 1–30", "1", "12,50,000.00", "50,000.00", "600.25"],
    ["SMA-1DPD 31–60", "0", "", "", ""],
    ["SMA-2DPD 61–90", "0", "", "", ""],
    ["NPADPD Above 90", "1", "15,000.00", "15,000.00", "250.00"],
    ["Total", "3", "12,65,000.00", "65,000.00", "850.25"],
  ]);
  a.dom.window.close();
});

test("DPD / Ageing Report Analysis: a bucket or a customer filters the report table, as in the reference; the chip clears it", async () => {
  const a = await openApp(() => json(200, REPORT));
  await generated(a);
  const [byBucket, donut, byCustomer] = a.cards();
  // A bucket: the table shows its disbursements, the count and the chip say so; the donut marks it too.
  byBucket.querySelectorAll(".dpd-group")[4].dispatchEvent(new a.dom.window.MouseEvent("click", { bubbles: true }));
  await a.until(() => a.cells().length === 1, "NPA only");
  assert.deepEqual(a.cells()[0].slice(2, 5), ["70000012", "107", "NPA"]);
  assert.equal(a.doc.querySelector(".table-count").textContent, "1 Records");
  assert.match(a.doc.querySelector(".dpd-chip").textContent, /Filtered: NPA/);
  assert.equal(byBucket.querySelectorAll(".dpd-group")[4].getAttribute("aria-pressed"), "true");
  const entry = (name) => [...donut.querySelectorAll(".dpd-donut-legend button")].find((b) => b.textContent.startsWith(name));
  assert.equal(entry("NPA").getAttribute("aria-pressed"), "true");
  assert.ok(entry("SMA-1").disabled, "a bucket with no disbursements filters nothing");
  // The donut's legend picks a bucket in its place.
  entry("SMA-0").click();
  await a.until(() => a.cells().length === 1 && a.cells()[0][4] === "SMA-0", "SMA-0 only");
  assert.equal(byBucket.querySelectorAll(".dpd-group")[1].getAttribute("aria-pressed"), "true");
  entry("NPA").click();
  await a.until(() => a.cells().length === 1 && a.cells()[0][4] === "NPA", "NPA again");
  // And a customer, together with it.
  byCustomer.querySelector(".dpd-group").dispatchEvent(new a.dom.window.MouseEvent("click", { bubbles: true }));
  await a.until(() => /Filtered: NPA, Anil Gupta/.test(a.doc.querySelector(".dpd-chip").textContent), "both filters");
  assert.equal(a.cells().length, 1);
  // The same bucket again clears its filter; the chip clears them all.
  byBucket.querySelectorAll(".dpd-group")[4].dispatchEvent(new a.dom.window.MouseEvent("click", { bubbles: true }));
  await a.until(() => a.cells().length === 2, "customer only");
  assert.equal(a.doc.querySelector(".table-count").textContent, "2 Records");
  a.doc.querySelector('.dpd-chip button[aria-label="Clear the chart filter"]').click();
  await a.until(() => a.cells().length === 3 && !a.doc.querySelector(".dpd-chip"), "cleared");
  assert.equal(a.doc.querySelector(".table-count").textContent, "3 Records");
  // The summary cards are the report's, whatever the table shows.
  assert.match(a.doc.querySelector(".dpd-facts").textContent, /Total Disbursements3/);
  a.dom.window.close();
});

test("DPD / Ageing Report Analysis: Top N ranks the customers; one customer shows its disbursements instead", async () => {
  // Seven customers, overdue 7,000 down to 1,000.
  const many = Array.from({ length: 7 }, (_, i) => ({
    customerNo: String(700000200 + i),
    customerName: `Customer ${String.fromCharCode(65 + i)}`,
    disbursementNo: String(70000100 + i),
    oldestDueDate: "2026-09-30",
    dpd: 15,
    classification: "SMA-0",
    currency: "INR",
    principal: 50000,
    overduePrincipal: (7 - i) * 1000,
    interest: 0,
  }));
  let reply = () => json(200, reportOf(many));
  const a = await openApp(() => reply());
  await generated(a);
  const byCustomer = () => a.cards()[2];
  const names = () => a.groups(byCustomer()).map((g) => g.split(" (")[0]);
  assert.deepEqual(names(), ["Customer A", "Customer B", "Customer C", "Customer D", "Customer E"]);
  a.choose(byCustomer(), "Top 3");
  await a.until(() => names().length === 3, "top 3");
  assert.deepEqual(names(), ["Customer A", "Customer B", "Customer C"]);
  a.choose(byCustomer(), "Top 10");
  await a.until(() => names().length === 7, "top 10 of 7");
  assert.match(byCustomer().textContent, /top 7 of 7 customers with an overdue amount/);

  // Nothing overdue: the reference's empty message, not empty bars.
  reply = () => json(200, reportOf(many.map((r) => ({ ...r, overduePrincipal: 0, dpd: 0, classification: "Standard" }))));
  a.button("Generate Report").click();
  await a.until(() => /No customers with an overdue amount as of this key date\./.test(byCustomer().textContent), "nothing overdue");
  // The buckets still compare what is outstanding; the donut's overdue share has nothing to share out.
  assert.deepEqual(
    [...a.cards()[0].querySelectorAll(".dpd-bar")].map((b) => b.getAttribute("class")),
    ["dpd-bar outstanding"],
  );
  a.choose(a.cards()[1], "Overdue");
  await a.until(() => a.cards()[1].querySelector(".dpd-chart-empty"), "no overdue share");
  assert.equal(a.cards()[1].querySelector(".dpd-chart-empty").textContent, "Nothing is overdue on the key date in any bucket.");

  // One customer selected: its disbursements, largest first, and no Top N.
  reply = () => json(200, reportOf(ROWS.slice(0, 2)));
  a.pick("Customer No.", "700001001");
  await a.pause();
  a.button("Generate Report").click();
  await a.until(() => a.cells().length === 2, "one customer");
  assert.equal(byCustomer().querySelector('.dpd-seg[aria-label="Customers shown"]'), null);
  assert.deepEqual(a.groups(byCustomer()), [
    "Disbursement No. 70000010: overdue principal 50,000.00, overdue interest 600.25, overdue amount 50,600.25 ₹",
    "Disbursement No. 70000012: overdue principal 15,000.00, overdue interest 250.00, overdue amount 15,250.00 ₹",
  ]);
  assert.match(byCustomer().textContent, /Anil Gupta \(700001001\) · 2 disbursements/);
  a.dom.window.close();
});

test("DPD / Ageing Report: an unclassified disbursement is named so, and filterable", async () => {
  const rows = [...ROWS, { ...ROWS[0], disbursementNo: "70000099", classification: "", dpd: 45 }];
  const report = reportOf(rows);
  report.analysis.byClass.push({ classification: "", range: "not covered by any band", accounts: 1, principal: 1250000, overduePrincipal: 50000, interest: 600.25 });
  const a = await openApp(() => json(200, report));
  await generated(a);
  assert.equal(a.cells().at(-1)[4], "Unclassified");
  const [byBucket, donut] = a.cards();
  assert.match(a.groups(byBucket).at(-1), /^Unclassified: 1 disbursement, /);
  assert.match(a.slices(donut).at(-1), /^UnclassifiedNo band12,50,000\.00/);
  assert.equal(donut.querySelector(".dpd-donut-legend li:last-child i").getAttribute("style"), "background: var(--dpd-age-none);", "no band: the neutral grey");
  byBucket.querySelectorAll(".dpd-group")[5].dispatchEvent(new a.dom.window.MouseEvent("click", { bubbles: true }));
  await a.until(() => a.cells().length === 1, "unclassified only");
  assert.equal(a.cells()[0][2], "70000099");
  a.dom.window.close();
});

test("DPD / Ageing Report: amounts in more than one currency are not added up", async () => {
  const mixed = ROWS.map((r, i) => (i === 2 ? { ...r, currency: "USD" } : r));
  const a = await openApp(() => json(200, reportOf(mixed)));
  await generated(a);
  assert.deepEqual(a.heads().slice(5), ["Currency", "Outstanding Principal", "Overdue Principal", "Overdue Interest", "DPD Amount, Month", "DPD Amount, To Date"]);
  assert.deepEqual(
    a.cells().map((c) => c[5]),
    ["INR", "INR", "USD"],
  );
  assert.match(a.doc.querySelectorAll(".dpd > .dpd-results")[0].textContent, /The report holds amounts in INR, USD\. Table totals are shown separately for each currency/);
  assert.match(a.table().querySelector("tfoot").textContent, /INR 12,65,000.00 · USD 0.00/);
  assert.equal(a.doc.querySelector(".dpd-facts"), null);
  assert.deepEqual(a.cards(), []);
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Report Summary", "Generated Report"], "no Analysis");
  a.dom.window.close();
});

test("DPD / Ageing Report Update (checker): the same selection read again, the report kept meanwhile, one request at a time", async () => {
  let reply = () => json(200, REPORT);
  const a = await openApp((q) => reply(q));
  await a.until(() => a.input("Month"), "DPD screen");
  // Not offered before there is a report to update.
  assert.equal(a.button("Update"), undefined);
  a.pick("Customer No.", "700001001");
  a.type("Month", "2026-10");
  await a.pause();
  a.button("Generate Report").click();
  await a.until(() => a.table(), "report table");
  const update = a.button("Update");
  assert.ok(update, "Update in the Report Summary header, at the top");
  assert.equal(update.closest(".panel-head")?.querySelector("h3").textContent, "Report Summary");
  assert.ok(!update.closest(".dpd-run"), "apart from Generate Report and Reset");

  // The selection is edited but not generated: Update still refreshes the report on screen.
  a.pick("Customer No.", "700000122");
  let release;
  const later = { ...reportOf(ROWS.slice(0, 1)), generatedAt: "2026-10-15T10:30:00.000Z" };
  reply = () => new Promise((r) => (release = () => r(json(200, later))));
  update.click();
  await a.until(() => a.asked.length === 2 && /Updating…/.test(a.button("Updating…")?.textContent || ""), "updating");
  assert.deepEqual(a.asked[1], a.asked[0]);
  assert.equal(a.asked[1].customer, "700001001");
  // Meanwhile: the old report stays, both buttons are busy, nothing more is sent.
  assert.equal(a.cells().length, 3);
  assert.ok(a.button("Updating…").disabled);
  assert.ok(a.doc.querySelector(".dpd-run button[type=submit]").disabled);
  a.button("Updating…").click();
  a.doc.querySelector(".dpd-criteria").dispatchEvent(new a.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await a.pause();
  assert.equal(a.asked.length, 2);
  release();
  await a.until(() => a.cells().length === 1, "updated report");
  assert.match(a.doc.querySelector(".dpd-notice.info").textContent, /Report updated with the latest loan data from SAP at /);
  assert.equal(a.select("Customer No.").value, "700000122", "the selection is left as it is");
  assert.match(a.doc.querySelector(".dpd-facts").textContent, /Total Disbursements1/);

  // A failed Update: its message, the report already shown kept.
  reply = () => json(502, { error: "SAP is not reachable" });
  a.button("Update").click();
  await a.until(() => a.doc.querySelector(".dpd-notice[role=alert]"), "update error");
  assert.match(a.doc.querySelector(".dpd-notice[role=alert]").textContent, /The report could not be updated: SAP is not reachable\. The figures shown are from the previous run\./);
  assert.equal(a.cells().length, 1);
  assert.ok(!a.button("Update").disabled);
  assert.deepEqual(a.commands, [], "an Update writes nothing");
  a.dom.window.close();
});

test("DPD / Ageing Report: a maker has no Update", async () => {
  const a = await openApp(() => json(200, REPORT), "maker");
  await generated(a);
  assert.ok(a.doc.querySelector(".dpd-chart-card"));
  assert.equal(a.button("Update"), undefined);
  assert.equal(a.doc.querySelector(".dpd-update"), null);
  a.dom.window.close();
});

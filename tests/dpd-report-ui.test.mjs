import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";

/*
 * The DPD / Ageing Report screen (human, 2026-10-15): the SAP prototype ZFS_LMSDEMO_R009's
 * screen ("DPD HTML") in LAS, the only report under Reports & audit, for makers and checkers
 * alike, shown without the report rail, on one screen: Selection Criteria (Key Date required,
 * one Customer No. and one Disbursement No. side by side, Test Run; Generate Report, Reset),
 * then, in this order (human, 2026-10-16), Report Summary (the KPI cards, a checker's Update), Generated Report
 * (sortable, with its record count, hotspots and the chart filter), Analysis (the DPD bucket comparison, the ageing donut, the loan distribution by customer,
 * the classification table)
 * and Overall Portfolio Insights; validation, loading, empty and error states.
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
    customerNo: "700001001",
    customerName: "Anil Gupta",
    disbursementNo: "70000010",
    oldestDueDate: "2026-09-30",
    dpd: 15,
    classification: "SMA-0",
    currency: "INR",
    principal: 1250000,
    overduePrincipal: 50000,
    interest: 600.25,
  },
  {
    customerNo: "700001001",
    customerName: "Anil Gupta",
    disbursementNo: "70000012",
    oldestDueDate: "2026-06-30",
    dpd: 107,
    classification: "NPA",
    currency: "INR",
    principal: 15000,
    overduePrincipal: 15000,
    interest: 250,
  },
  {
    customerNo: "700000122",
    customerName: "",
    disbursementNo: "70000011",
    oldestDueDate: "",
    dpd: 0,
    classification: "Standard",
    currency: "INR",
    principal: 0,
    overduePrincipal: 0,
    interest: 0,
  },
];
const BANDS = [
  ["Standard", "0"],
  ["SMA-0", "1–30"],
  ["SMA-1", "31–60"],
  ["SMA-2", "61–90"],
  ["NPA", "Above 90"],
];
/* A report of these rows, its analysis summed from them as the server sums it. */
function reportOf(rows, extra = {}) {
  const sum = (list, k) => Math.round(list.reduce((s, r) => s + r[k] * 100, 0)) / 100;
  return {
    source: "sap",
    keyDate: "2026-10-15",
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
      },
    },
    ...extra,
  };
}
const REPORT = reportOf(ROWS);
const now = new Date();
const TODAY = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

async function openApp(answer, role = "checker") {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#reports",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const asked = [];
  const commands = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (url === "/api/me") return ok({ user: { username: role, role } });
    if (url === "/api/state") return ok(snapshot(seed()));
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
  return { dom, doc, asked, commands, until, pause, input, type, button, table, heads, cells, analysis, problems, body, cards, groups, choose, slices, showing };
}

const json = (status, data) => ({ ok: status < 400, status, json: async () => data });

/* Reports & audit opens on the DPD report; generate it for 15-10-2026 as a test run. */
async function generated(a, keyDate = "2026-10-15") {
  await a.until(() => a.input("Key Date"), "DPD screen");
  a.type("Key Date", keyDate);
  a.button("Generate Report").click();
  await a.until(() => a.table(), "report table");
}

for (const role of ["maker", "checker"]) {
  test(`Reports & audit (${role}): the DPD / Ageing Report only, opened at once, the full width; no rail, no other report or its cards`, async () => {
    const a = await openApp(() => json(200, REPORT), role);
    await a.until(() => a.input("Key Date"), "DPD screen without a click");
    assert.equal(a.doc.querySelector(".report-tree"), null);
    assert.equal(a.doc.querySelector(".rail-toggle"), null);
    assert.ok(a.doc.querySelector(".report-layout.single"));
    assert.equal(a.doc.querySelector(".report-stats"), null, "the headline cards open hidden reports");
    assert.equal(a.doc.querySelectorAll(".report-body .dpd").length, 1, "once");
    // A link to a hidden report (the bell opens Notification drafts) lands on the DPD report.
    a.doc.querySelector('button[aria-label="Open notifications"]').click();
    await a.pause();
    assert.ok(a.input("Key Date"));
    a.dom.window.close();
  });
}

test("DPD / Ageing Report: one screen, no tabs; the selection, then the KPI cards, the report, the charts and the all-time insights under it", async () => {
  let release;
  const a = await openApp(() => new Promise((r) => (release = () => r(json(200, REPORT)))));
  await a.until(() => a.input("Key Date"), "DPD screen");
  assert.equal(a.doc.querySelector(".dpd .tabs"), null, "no tabs");
  assert.equal(a.doc.querySelector(".dpd [hidden]"), null, "nothing hidden away");
  // Before a report: the selection, and under it the reference's empty state.
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Generated Report"]);
  assert.match(a.body(), /No Report GeneratedSelect the Key Date above, then Generate Report\./);
  // Generate: loading under the selection, then the KPI cards, the report, the charts and the all-time insights.
  a.type("Key Date", "2026-10-15");
  a.button("Generate Report").click();
  await a.until(() => /Reading the disbursements' dues from SAP/.test(a.body()), "loading");
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Generated Report"]);
  release();
  await a.until(() => a.table(), "report table");
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Report Summary", "Generated Report", "Analysis (As of 15-10-2026)", "Overall Portfolio Insights (All-Time)"]);
  assert.ok(a.doc.querySelectorAll(".dpd > .dpd-results")[0].querySelector(".dpd-facts"), "the KPI cards first");
  assert.match(a.doc.querySelector(".dpd-facts").textContent, /Total Disbursements3/);
  // The all-time insights: their own scope, and no figures LAS cannot read.
  const overall = [...a.doc.querySelectorAll(".dpd > .dpd-results")].at(-1).textContent;
  assert.match(overall, /not the generated report's figures/);
  assert.match(overall, /No All-Time Insights Available.*ZFS_LMSDEMO_T012 and T013/);
  assert.doesNotMatch(overall, /\d,\d\d\.\d\d/, "no amounts");
  a.dom.window.close();
});

test("DPD / Ageing Report: the selection, its checks, Generate for each filter, empty, error, reset", async () => {
  let reply = () => json(200, REPORT);
  const a = await openApp((q) => reply(q));
  await a.until(() => a.input("Key Date"), "DPD screen");

  // Basic (Key Date); Optional (Customer No. and Disbursement No., one box each, side by side);
  // Run Options (Test Run, Generate Report, Reset). No ranges, no amount conversion.
  assert.deepEqual(
    [...a.doc.querySelectorAll(".dpd-criteria legend")].map((l) => l.textContent),
    ["Basic Selection", "Optional Selection", "Run Options"],
  );
  assert.deepEqual(
    [...a.doc.querySelectorAll(".dpd-criteria .field > span")].map((s) => s.textContent),
    ["Key Date *", "Customer No.", "Disbursement No."],
  );
  assert.deepEqual(
    [...a.doc.querySelectorAll(".dpd-pair .field > span")].map((s) => s.textContent),
    ["Customer No.", "Disbursement No."],
  );
  assert.deepEqual(
    [...a.doc.querySelectorAll(".dpd-run .dpd-actions button")].map((b) => b.textContent),
    ["Generate Report", "Reset"],
  );
  assert.doesNotMatch(a.doc.querySelector(".dpd").textContent, /Loan Account|From|Amount Conversion|Thousand|Lakhs|Crores/);
  assert.equal(a.doc.querySelector('input[type="radio"]'), null);
  // The prototype's start: no key date, Test Run on; the date picker stops at today.
  assert.equal(a.input("Key Date").value, "");
  assert.equal(a.input("Key Date").max, TODAY);
  assert.equal(a.input("Test Run").checked, true);
  for (const [label, max] of [
    ["Customer No.", 10],
    ["Disbursement No.", 13],
  ]) {
    assert.equal(a.input(label).value, "");
    assert.equal(a.input(label).getAttribute("type"), null, "free text, not a number box");
    assert.equal(a.input(label).getAttribute("inputmode"), null);
    assert.equal(a.input(label).maxLength, max);
  }

  // Checks: nothing is asked of the server until the selection is right.
  a.button("Generate Report").click();
  await a.until(() => a.problems().length, "problems shown");
  assert.deepEqual(a.problems(), ["Key Date is mandatory."]);
  a.type("Key Date", "2999-01-01");
  a.type("Customer No.", "700-121");
  a.type("Disbursement No.", "7000-0020");
  a.input("Test Run").click();
  await a.until(() => a.doc.querySelector(".dpd-hint"), "final-run hint");
  assert.match(a.doc.querySelector(".dpd-hint").textContent, /A final run saves the asset classification in SAP, which LAS cannot do yet/);
  a.button("Generate Report").click();
  await a.until(() => a.problems().length === 4, "all problems");
  assert.deepEqual(a.problems(), [
    "Key Date cannot be later than today.",
    "Customer No. must be letters and digits only, at most 10.",
    "Disbursement No. must be letters and digits only, at most 13.",
    "A final run saves the asset classification in SAP, which LAS cannot do yet. Generate the report as a Test Run.",
  ]);
  for (const label of ["Key Date", "Customer No.", "Disbursement No."]) assert.equal(a.input(label).getAttribute("aria-invalid"), "true", label);
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Generated Report"], "no report yet");
  assert.equal(a.asked.length, 0);

  // Key Date only: every disbursement. Asked once; a second submit while loading sends nothing.
  a.type("Key Date", "2026-10-15");
  a.type("Customer No.", "");
  a.type("Disbursement No.", "");
  a.input("Test Run").click();
  let release;
  reply = () => new Promise((r) => (release = () => r(json(200, REPORT))));
  a.button("Generate Report").click();
  await a.until(() => a.asked.length === 1 && /Reading the disbursements' dues from SAP/.test(a.body()), "loading");
  assert.ok(a.doc.querySelector(".dpd-actions button[type=submit]").disabled);
  a.doc.querySelector(".dpd-criteria").dispatchEvent(new a.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await a.pause();
  assert.equal(a.asked.length, 1);
  assert.deepEqual(a.asked[0], { keyDate: "2026-10-15", customer: "", disbursement: "", testRun: "true" });
  release();
  await a.until(() => a.table(), "report table");

  // The report: the reference's columns, amounts as SAP holds them with Indian grouping, its count, the test run's message.
  assert.deepEqual(a.heads(), [
    "Customer No.",
    "Customer Name",
    "Disbursement No.",
    "DPD",
    "Asset Classification",
    "Outstanding Principal (₹)",
    "Overdue Principal (₹)",
    "Overdue Interest (₹)",
  ]);
  assert.deepEqual(a.cells(), [
    ["700001001", "Anil Gupta", "70000010", "15", "SMA-0", "12,50,000.00", "50,000.00", "600.25"],
    ["700001001", "Anil Gupta", "70000012", "107", "NPA", "15,000.00", "15,000.00", "250.00"],
    ["700000122", "—", "70000011", "0", "Standard", "0.00", "0.00", "0.00"],
  ]);
  assert.equal(a.doc.querySelector(".dpd-count").textContent, "3 records");
  assert.match(a.body(), /Key Date 15-10-2026 · All customers and disbursements · Test run, nothing saved · amounts in ₹/);
  assert.match(a.doc.querySelector(".dpd-notice.info").textContent, /Test run successful: 3 records as of 15-10-2026\. Nothing was saved\./);

  // Customer No. only, with its leading zeros, sent as typed.
  a.type("Customer No.", "0700001001");
  reply = () => json(200, reportOf(ROWS.slice(0, 2)));
  a.button("Generate Report").click();
  await a.until(() => a.cells().length === 2, "one customer's disbursements");
  assert.deepEqual([a.asked.at(-1).customer, a.asked.at(-1).disbursement], ["0700001001", ""]);
  assert.match(a.body(), /Customer No\. 0700001001 ·/);
  // Disbursement No. only.
  a.type("Customer No.", "");
  a.type("Disbursement No.", "0070000012");
  reply = () => json(200, reportOf(ROWS.slice(1, 2)));
  a.button("Generate Report").click();
  await a.until(() => a.cells().length === 1, "one disbursement");
  assert.deepEqual([a.asked.at(-1).customer, a.asked.at(-1).disbursement], ["", "0070000012"]);
  assert.match(a.body(), /Disbursement No\. 0070000012 ·/);
  // Both together.
  a.type("Customer No.", "700001001");
  a.button("Generate Report").click();
  await a.until(() => /Customer No\. 700001001 · Disbursement No\. 0070000012 ·/.test(a.body()), "both");
  assert.deepEqual([a.asked.at(-1).customer, a.asked.at(-1).disbursement], ["700001001", "0070000012"]);
  a.type("Disbursement No.", "");

  // Nothing matches: the reference's "No Data Found", and the Analysis says so too.
  reply = () => json(200, reportOf([]));
  a.type("Customer No.", "700000999");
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
    ["Key Date", "Customer No.", "Disbursement No."].map((l) => a.input(l).value),
    ["", "", ""],
  );
  assert.equal(a.input("Test Run").checked, true);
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
  assert.deepEqual(col(3), ["0", "15", "107"]);
  header("DPD").querySelector("button").click();
  await a.until(() => header("DPD").getAttribute("aria-sort") === "descending", "desc");
  assert.deepEqual(col(3), ["107", "15", "0"]);
  header("DPD").querySelector("button").click();
  await a.until(() => header("DPD").getAttribute("aria-sort") === "none", "off");
  assert.deepEqual(col(2), order, "the server's order again");
  header("Asset Classification").querySelector("button").click();
  await a.until(() => header("Asset Classification").getAttribute("aria-sort") === "ascending", "text sort");
  assert.deepEqual(col(4), ["NPA", "SMA-0", "Standard"]);

  // The Customer No. opens the customer LAS holds (C0001 is SAP's 0700001001); one LAS does not hold, and a
  // disbursement whose drawdown LAS does not hold, are plain text.
  const links = [...a.table().querySelectorAll(".dpd-hotspot")].map((b) => b.textContent);
  assert.deepEqual(links, ["700001001", "700001001"]);
  a.table().querySelector(".dpd-hotspot").click();
  await a.until(() => a.doc.querySelector("[role=dialog]"), "customer dialog");
  assert.match(a.doc.querySelector("[role=dialog]").textContent, /Anil Gupta/);
  a.dom.window.close();
});

test("DPD / Ageing Report: changing the selection after generating says the report is of the old one", async () => {
  const a = await openApp(() => json(200, REPORT));
  await generated(a);
  assert.equal(a.doc.querySelector(".dpd-stale"), null);
  a.type("Customer No.", "700001001");
  await a.until(() => a.doc.querySelector(".dpd-stale"), "stale notice");
  assert.match(a.doc.querySelector(".dpd-stale").textContent, /The selection has changed since this report was generated/);
  a.button("Generate Report").click();
  await a.until(() => a.asked.length === 2 && !a.doc.querySelector(".dpd-stale"), "regenerated");
  assert.equal(a.asked[1].customer, "700001001");
  a.dom.window.close();
});

test("DPD / Ageing Report Analysis: KPI cards, DPD bucket comparison, ageing donut, loan distribution by customer, all from the report's rows", async () => {
  const a = await openApp(() => json(200, REPORT));
  await generated(a);
  const sections = [...a.doc.querySelectorAll(".dpd > .dpd-results")];
  assert.deepEqual(
    sections.map((s) => s.querySelector(".panel-head h3").textContent),
    ["Report Summary", "Generated Report", "Analysis (As of 15-10-2026)", "Overall Portfolio Insights (All-Time)"],
  );
  // The KPI cards: the server's totals, in one row at the top.
  assert.deepEqual(
    [...sections[0].querySelectorAll(".dpd-facts > div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]),
    [
      ["Total Disbursements", "3"],
      ["Total Outstanding Principal (₹)", "12,65,000.00"],
      ["Total Overdue Principal (₹)", "65,000.00"],
      ["Total Overdue Interest (₹)", "850.25"],
      ["Total Overdue Amount (₹)", "65,850.25"],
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
  assert.deepEqual(a.slices(donut), ["StandardDPD 00.000.0%", "SMA-0DPD 1–3012,50,000.0098.8%", "SMA-1DPD 31–600.000.0%", "SMA-2DPD 61–900.000.0%", "NPADPD Above 9015,000.001.2%"]);
  assert.equal(donut.querySelectorAll(".dpd-slice").length, 2, "a slice for each bucket with an amount");
  assert.equal(donut.querySelector(".dpd-donut-value").textContent, "12,65,000.00");
  assert.equal(donut.querySelector(".dpd-donut-label").textContent, "Outstanding (₹)");
  a.choose(donut, "Overdue");
  await a.until(() => donut.querySelector(".dpd-donut-value").textContent === "65,850.25", "overdue share");
  assert.deepEqual(a.slices(donut), ["StandardDPD 00.000.0%", "SMA-0DPD 1–3050,600.2576.8%", "SMA-1DPD 31–600.000.0%", "SMA-2DPD 61–900.000.0%", "NPADPD Above 9015,250.0023.2%"]);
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
    ["StandardDPD 0", "1", "0.00", "0.00", "0.00"],
    ["SMA-0DPD 1–30", "1", "12,50,000.00", "50,000.00", "600.25"],
    ["SMA-1DPD 31–60", "0", "0.00", "0.00", "0.00"],
    ["SMA-2DPD 61–90", "0", "0.00", "0.00", "0.00"],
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
  assert.equal(a.doc.querySelector(".dpd-count").textContent, "1 of 3 records");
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
  assert.equal(a.doc.querySelector(".dpd-count").textContent, "2 of 3 records");
  a.doc.querySelector('.dpd-chip button[aria-label="Clear the chart filter"]').click();
  await a.until(() => a.cells().length === 3 && !a.doc.querySelector(".dpd-chip"), "cleared");
  assert.equal(a.doc.querySelector(".dpd-count").textContent, "3 records");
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
  a.type("Customer No.", "700001001");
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
  assert.deepEqual(a.heads().slice(5), ["Currency", "Outstanding Principal", "Overdue Principal", "Overdue Interest"]);
  assert.deepEqual(
    a.cells().map((c) => c[5]),
    ["INR", "INR", "USD"],
  );
  assert.match(a.doc.querySelectorAll(".dpd > .dpd-results")[0].textContent, /The report holds amounts in INR, USD\. Totals and charts are not shown/);
  assert.equal(a.doc.querySelector(".dpd-facts"), null);
  assert.deepEqual(a.cards(), []);
  assert.deepEqual(a.showing(), ["DPD / Ageing Report", "Report Summary", "Generated Report", "Overall Portfolio Insights (All-Time)"], "no Analysis");
  a.dom.window.close();
});

test("DPD / Ageing Report Update (checker): the same selection read again, the report kept meanwhile, one request at a time", async () => {
  let reply = () => json(200, REPORT);
  const a = await openApp((q) => reply(q));
  await a.until(() => a.input("Key Date"), "DPD screen");
  // Not offered before there is a report to update.
  assert.equal(a.button("Update"), undefined);
  a.type("Customer No.", "700001001");
  a.type("Key Date", "2026-10-15");
  a.button("Generate Report").click();
  await a.until(() => a.table(), "report table");
  const update = a.button("Update");
  assert.ok(update, "Update in the Report Summary header, at the top");
  assert.equal(update.closest(".panel-head")?.querySelector("h3").textContent, "Report Summary");
  assert.ok(!update.closest(".dpd-actions"), "apart from Generate Report and Reset");

  // The selection is edited but not generated: Update still refreshes the report on screen.
  a.type("Customer No.", "700000122");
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
  assert.ok(a.doc.querySelector(".dpd-actions button[type=submit]").disabled);
  a.button("Updating…").click();
  a.doc.querySelector(".dpd-criteria").dispatchEvent(new a.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await a.pause();
  assert.equal(a.asked.length, 2);
  release();
  await a.until(() => a.cells().length === 1, "updated report");
  assert.match(a.doc.querySelector(".dpd-notice.info").textContent, /Report updated with the latest loan data from SAP at /);
  assert.equal(a.input("Customer No.").value, "700000122", "the selection is left as it is");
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

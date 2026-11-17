import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";
import { EMPTY, filterRows, groupsOf, invoiceCount, monthEnd, monthLabel, monthOf, monthStart, postingBatches, presetRange, reportSelection } from "../src/pages/collections/invoiceReport.js";

/*
 * The checker's Invoice Report on its own Invoicing page, after the SAP prototype "Invoice
 * HTML" / ZFS_LMSDEMO_R019 (human, 2026-10-15): Selection Criteria (Company Code and Due
 * Date range read SAP; Customer filters), To Be Invoiced and Invoiced tabs grouped by
 * customer and due month, Dues / Fees, Actual / Crores, View, and Post to Finance (a SAP
 * test run per deal, then the posting deal by deal, then the result). Checker only; the
 * maker's sidebar and tabs are unchanged.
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

/* The rows GET /api/sap/invoice-report answers (integrations/sap/invoice-report.mjs). */
const row = (o) => ({
  companyCode: "9990",
  customer: "700000461",
  customerName: "UTI Mutual Fund House",
  sanctionNo: "100049",
  drawdownNo: "10000061",
  disbursementNo: "70000010",
  productType: "23A",
  productName: "Loan Txn: LAS",
  flowType: "1200",
  flowName: "Loan: Interest Due",
  kind: "Due",
  dueDate: "2026-11-14",
  amount: 12.74,
  currency: "INR",
  cgst: 0,
  sgst: 0,
  igst: 0,
  gstFlows: [],
  interestRate: 3,
  calcMethod: "ACT/365",
  postingStatus: "0",
  invoiced: false,
  blocked: "",
  documents: [],
  ...o,
});
const ROWS = [
  row({ id: "a" }),
  row({ id: "b", sanctionNo: "100053", drawdownNo: "10000065", disbursementNo: "70000014", amount: 84.93, interestRate: 5 }),
  row({
    id: "c",
    sanctionNo: "100053",
    drawdownNo: "10000065",
    disbursementNo: "70000014",
    flowType: "1901",
    flowName: "Loan: Processing Fees",
    kind: "Fee",
    dueDate: "2026-11-20",
    amount: 1000,
    cgst: 90,
    sgst: 90,
    gstFlows: [
      { id: "c-cgst", flowType: "1916", amount: 90, kind: "cgst" },
      { id: "c-sgst", flowType: "1917", amount: 90, kind: "sgst" },
    ],
    interestRate: null,
    calcMethod: "",
  }),
  row({ id: "d", customer: "700000462", customerName: "Bharat Metals", sanctionNo: "100060", disbursementNo: "70000020", amount: 50 }),
  row({ id: "e", dueDate: "2026-10-14", amount: 12.5, invoiced: true, postingStatus: "2", documents: [{ accountingDocument: "600000041", fiscalYear: "2027", type: "T1", postingDate: "2026-10-14" }] }),
  row({ id: "f", dueDate: "2026-12-14", amount: 12.33 }),
  row({ id: "g", disbursementNo: "70000021", customer: "700000462", customerName: "Bharat Metals", dueDate: "2026-12-20", amount: 7, blocked: "1" }),
  row({ id: "z", companyCode: "1000", disbursementNo: "70000099" }),
];

test("the Due Date range by month: From is the month's first day, To its last; the presets are whole months", () => {
  assert.equal(monthStart("2026-11"), "2026-11-01");
  assert.equal(monthEnd("2026-11"), "2026-11-30");
  // Month lengths, leap years included.
  assert.equal(monthEnd("2028-02"), "2028-02-29");
  assert.equal(monthEnd("2026-02"), "2026-02-28");
  assert.equal(monthEnd("2026-12"), "2026-12-31");
  // Nothing, or not a month: no date.
  for (const bad of ["", null, "2026-13", "2026-1", "Nov 2026", "2026-11-05"]) {
    assert.equal(monthStart(bad), "");
    assert.equal(monthEnd(bad), "");
  }
  assert.equal(monthOf("2026-11-30"), "2026-11");
  assert.equal(monthOf(""), "");
  // This Month and Last Month, across a year end.
  assert.deepEqual(presetRange(0, new Date(2026, 10, 12)), { dueFrom: "2026-11-01", dueTo: "2026-11-30" });
  assert.deepEqual(presetRange(-1, new Date(2026, 10, 12)), { dueFrom: "2026-10-01", dueTo: "2026-10-31" });
  assert.deepEqual(presetRange(-1, new Date(2027, 0, 31)), { dueFrom: "2026-12-01", dueTo: "2026-12-31" });
});

test("the screen's logic: SAP is asked once company and both dates are set; invoices and posting batches as the prototype", () => {
  assert.equal(reportSelection(EMPTY), null);
  assert.equal(reportSelection({ ...EMPTY, dueFrom: "2026-10-01", dueTo: "2026-12-31" }), null);
  assert.equal(reportSelection({ ...EMPTY, companyCode: "9990", dueFrom: "2026-12-31", dueTo: "2026-10-01" }), null);
  assert.deepEqual(reportSelection({ ...EMPTY, companyCode: "9990", dueFrom: "2026-10-01", dueTo: "2026-12-31", customer: "x" }), { companyCode: "9990", dueFrom: "2026-10-01", dueTo: "2026-12-31" });
  const rows = ROWS.filter((r) => r.companyCode === "9990" && !r.invoiced);
  // Display groups: customer + due month; invoices: Dues per customer + month, each fee alone.
  assert.deepEqual(groupsOf(rows).map((g) => g.rows.map((r) => r.id).join("")), ["abc", "d", "f", "g"]);
  assert.equal(invoiceCount(rows), 5);
  assert.deepEqual(filterRows(rows, { kind: "FEES" }).map((r) => r.id), ["c"]);
  assert.deepEqual(filterRows(rows, { kind: "DUES", customer: "0700000462" }).map((r) => r.id), ["d", "g"]);
  assert.deepEqual(filterRows(rows, { search: "processing" }).map((r) => r.id), ["c"]);
  assert.equal(monthLabel("2026-11-14"), "Nov 2026");
  // One batch per deal up to its latest date, GST with its fee; blocked rows are not posted.
  assert.deepEqual(
    postingBatches(rows).map((b) => [b.deal, b.dueDate, b.flowIds.join()]),
    [
      ["70000010", "2026-12-14", "a,f"],
      ["70000014", "2026-11-20", "b,c,c-cgst,c-sgst"],
      ["70000020", "2026-11-14", "d"],
    ],
  );
});

async function openApp(user, { failReport, postAnswer } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#collections",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const asked = [],
    posts = [];
  let rows = ROWS.map((r) => ({ ...r }));
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    const fail = (status, error) => ({ ok: false, status, json: async () => ({ error }) });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(seed()));
    if (url.startsWith("/api/sap/invoice-report?")) {
      const q = Object.fromEntries(new URL(url, "http://localhost").searchParams);
      asked.push(q);
      if (failReport?.()) return fail(502, "SAP is not reachable");
      return ok({ source: "sap", ...q, rows: rows.filter((r) => r.companyCode === q.companyCode && r.dueDate >= q.dueFrom && r.dueDate <= q.dueTo), documentsError: "" });
    }
    if (url === "/api/sap/invoice-posting") {
      const body = JSON.parse(init.body);
      posts.push(body);
      const answer = postAnswer(body);
      if (answer.error) return fail(answer.status || 502, answer.error);
      // A real posting: SAP now shows the flows posted.
      if (!body.testRun) rows = rows.map((r) => (body.flowIds.includes(r.id) ? { ...r, invoiced: true, postingStatus: "2", documents: answer.documents } : r));
      return ok({ source: "sap", companyCode: body.companyCode, deal: body.deal, dueDate: body.dueDate, testRun: body.testRun, picked: [], alsoDue: answer.alsoDue || [], documents: answer.documents || [] });
    }
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "9990", name: "NIIF Test" }, { code: "1000", name: "NIIF IFL" }] });
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what = "") {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 600));
  }
  const tabs = () => [...(doc.querySelector(".rc-workflow > .tabs")?.querySelectorAll("button") || [])];
  const sidebar = () => [...doc.querySelectorAll("#workspace-navigation nav button")].map((b) => b.querySelector("span").textContent);
  const nav = async (label) => {
    [...doc.querySelectorAll("#workspace-navigation nav button")].find((b) => b.querySelector("span").textContent === label).click();
    await until(() => doc.querySelector("#workspace-navigation nav button.active span")?.textContent === label, label + " page");
  };
  const button = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const buttonLike = (re, root = doc) => [...root.querySelectorAll("button")].find((b) => re.test(b.textContent.trim()));
  const trigger = (label) => doc.querySelector(`[role=combobox][aria-label="${label}"]`);
  const choose = async (label, value) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=option]"), label + " list");
    [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === value).click();
    await until(() => !doc.querySelector(".combo-panel"), label + " closed");
  };
  const input = (selector, value, event = "input") => {
    const el = doc.querySelector(selector);
    const proto = el.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event(event, { bubbles: true }));
  };
  const date = (label, value) => input(`input[aria-label="${label}"]`, value);
  const report = () => doc.querySelector(".inv-data");
  const table = () => report()?.querySelector("table");
  // The rows shown, as "deal/flow type/due date"; subtotal rows as "= label".
  const shown = () =>
    [...(table()?.querySelectorAll("tbody tr") || [])].map((tr) =>
      tr.classList.contains("inv-subtotal")
        ? "= " + [...tr.querySelectorAll("td")].map((td) => td.textContent).filter(Boolean)[0]
        : (() => {
            const c = [...tr.querySelectorAll("td")].map((td) => td.textContent);
            const off = tr.querySelector("td.inv-chk") ? 1 : 0;
            return `${c[off + 4]}/${c[off + 6].slice(0, 4)}/${c[off + 7]}`;
          })(),
    );
  const heads = () => [...(table()?.querySelectorAll("thead th") || [])].map((th) => th.textContent);
  const kpis = () => [...doc.querySelectorAll(".ra-kpis > div")].map((d) => d.querySelector("b").textContent);
  const tabCounts = () => [...doc.querySelectorAll(".ra-tabs-row .tabs button")].map((b) => b.textContent);
  const dialog = () => doc.querySelector("[role=dialog]");
  return { dom, doc, asked, posts, until, pause, tabs, sidebar, nav, button, buttonLike, trigger, choose, input, date, report, table, shown, heads, kpis, tabCounts, dialog };
}

test("Invoice Report: checker only; read once Company Code and the Due Date range are set; grouped by customer and month; filters on the rows read", async () => {
  // ---- Maker: the tabs are as they were; no Invoicing page, not even by its address.
  const m = await openApp({ username: "maker", role: "maker" });
  await m.until(() => m.tabs().length, "maker tabs");
  assert.deepEqual(m.tabs().map((b) => b.textContent), ["Create Receipt", "Approved Receipts", "Allocated"]);
  assert.ok(m.sidebar().includes("Collections") && !m.sidebar().includes("Invoicing"));
  m.dom.window.location.hash = "invoicing";
  await m.until(() => /This page is for checkers/.test(m.doc.body.textContent), "maker refused");
  assert.equal(m.asked.length, 0);
  m.dom.window.close();

  // ---- Checker.
  let sapDown = false;
  const c = await openApp({ username: "checker", role: "checker" }, { failReport: () => sapDown, postAnswer: () => ({}) });
  await c.until(() => c.tabs().length, "checker tabs");
  const at = c.sidebar().indexOf("Collections");
  assert.deepEqual(c.sidebar().slice(at, at + 3), ["Collections", "Allocations", "Invoicing"]);
  await c.nav("Invoicing");
  await c.until(() => /Choose a Company Code and a Due Date range above/.test(c.doc.body.textContent), "prompt");

  // Company Code opens on 9990 (human, 2026-10-28): nothing is asked until the dates are set.
  await c.until(() => /9990/.test(c.trigger("Company code").textContent), "9990 by default");
  await c.pause();
  assert.equal(c.asked.length, 0);
  assert.deepEqual(c.kpis(), ["—", "—", "—"]);
  // No separate Month and Year (human, 2026-11-12): Due Date From and To are month-year pickers.
  assert.equal(c.doc.querySelector('select[aria-label="Month"], select[aria-label="Year"]'), null);
  assert.deepEqual(
    [...c.doc.querySelectorAll('input[aria-label^="Due month"]')].map((el) => [el.getAttribute("aria-label"), el.type]),
    [["Due month from", "month"], ["Due month to", "month"]],
  );
  // A "from" month after the "to" month: said, and SAP is not asked.
  c.date("Due month from", "2026-12");
  c.date("Due month to", "2026-10");
  await c.until(() => /The "from" month is later than the "to" month/.test(c.doc.body.textContent), "backwards range");
  assert.equal(c.asked.length, 0);
  c.date("Due month to", "");
  await c.pause();
  // Each month is its whole span: From from its first day, To to its last.
  c.date("Due month from", "2026-10");
  await c.pause();
  assert.equal(c.asked.length, 0, "one date is not a range");
  c.date("Due month to", "2026-12");
  await c.until(() => c.shown().length > 0, "report read");
  assert.deepEqual(c.asked, [{ companyCode: "9990", dueFrom: "2026-10-01", dueTo: "2026-12-31" }]);

  // To Be Invoiced: one group per customer and due month, a subtotal under a group of several.
  assert.deepEqual(c.shown(), ["70000010/1200/14-11-2026", "70000014/1200/14-11-2026", "70000014/1901/20-11-2026", "= UTI Mutual Fund House (Nov 2026) · 3 flows", "70000020/1200/14-11-2026", "70000010/1200/14-12-2026", "70000021/1200/20-12-2026"]);
  assert.deepEqual(c.heads().slice(0, 10), ["", "Action", "Customer No", "Customer Name", "Sanction No", "Disb No", "Product Type", "Flow Type", "Due Date", "Due Amt (₹)"]);
  assert.deepEqual(c.heads().slice(10), ["CGST (₹)", "SGST (₹)", "IGST (₹)", "Interest Rate", "Int Calc Method", "Currency", "Status"]);
  // Invoices as the prototype mints them: UTI's Nov dues, its fee, Bharat Nov, UTI Dec, Bharat Dec.
  assert.deepEqual(c.tabCounts(), ["To Be Invoiced 5", "Invoiced 1"]);
  assert.deepEqual(c.kpis(), ["5", "0.00 Cr", "6"]);
  const first = [...c.table().querySelectorAll("tbody tr")][0];
  const cells = [...first.querySelectorAll("td")].map((td) => td.textContent);
  assert.deepEqual(cells.slice(2, 9), ["700000461", "UTI Mutual Fund House", "100049", "70000010", "23A", "1200Loan: Interest Due", "14-11-2026"]);
  // A figure of 0 reads blank (human, 2026-11-03).
  assert.deepEqual(cells.slice(9), ["12.74", "", "", "", "3.00%", "ACT/365", "INR", "Not invoiced"]);
  // A blocked flow says so and cannot be picked.
  const blocked = [...c.table().querySelectorAll("tbody tr")].at(-1);
  assert.match(blocked.textContent, /Posting blocked \(1\)/);
  assert.ok(blocked.querySelector("input[type=checkbox]").disabled);

  // Dues / Fees: Due hides the fee and the GST columns; Fees keeps only the fee.
  c.input('select[aria-label="Dues or fees"]', "DUES", "change");
  await c.until(() => !c.shown().some((x) => x.includes("1901")), "dues only");
  assert.ok(!c.heads().includes("CGST (₹)"));
  c.input('select[aria-label="Dues or fees"]', "FEES", "change");
  await c.until(() => c.shown().join() === "70000014/1901/20-11-2026", "fees only");
  assert.deepEqual(c.tabCounts(), ["To Be Invoiced 1", "Invoiced 0"]);
  c.input('select[aria-label="Dues or fees"]', "ALL", "change");

  // Customer and search filter the rows read; SAP is not asked again.
  await c.choose("Customer", "700000462");
  await c.until(() => c.shown().join() === "70000020/1200/14-11-2026,70000021/1200/20-12-2026", "one customer");
  await c.choose("Customer", "");
  c.input('input[aria-label="Search invoice report"]', "processing");
  await c.until(() => c.shown().join() === "70000014/1901/20-11-2026", "search");
  c.input('input[aria-label="Search invoice report"]', "");
  await c.until(() => c.shown().length === 7, "search cleared");
  assert.equal(c.asked.length, 1);

  // Crores: the amount headers and figures in crores.
  c.button("Crores").click();
  await c.until(() => c.heads().includes("Due Amt (Cr)"), "crores");
  c.button("Actual").click();

  // View: the group's flows in full.
  c.button("View", c.table()).click();
  await c.until(() => c.dialog(), "detail");
  assert.match(c.dialog().textContent, /Due \/ Fee Detail/);
  assert.match(c.dialog().textContent, /UTI Mutual Fund House · Nov 2026 · 3 flows/);
  const gstHeaders = [...c.dialog().querySelectorAll("th")].map((th) => th.textContent);
  const gstColumn = gstHeaders.indexOf("GST flows");
  assert.ok(gstColumn >= 0);
  assert.ok([...c.dialog().querySelectorAll("tbody tr")].some((row) => row.cells[gstColumn]?.textContent === "1916, 1917"));
  c.button("Close", c.dialog()).click();
  await c.until(() => !c.dialog(), "detail closed");

  // Invoiced: the flows SAP shows posted, with their FI document.
  c.button("Invoiced 1").click();
  await c.until(() => c.shown().join() === "70000010/1200/14-10-2026", "invoiced tab");
  assert.ok(c.heads().includes("FI Document") && !c.heads().includes(""));
  assert.match(c.table().textContent, /600000041\/2027/);
  assert.match(c.table().textContent, /Invoiced/);
  assert.ok(!c.buttonLike(/^Approve Finance/));

  // A different range reads SAP again.
  c.date("Due month to", "2026-11");
  await c.until(() => c.asked.length === 2, "range changed");
  assert.deepEqual(c.asked[1], { companyCode: "9990", dueFrom: "2026-10-01", dueTo: "2026-11-30" });

  // SAP failing: its message with Retry; Retry reads again.
  sapDown = true;
  c.button("Refresh").click();
  await c.until(() => /The report could not be read from SAP: SAP is not reachable/.test(c.doc.body.textContent), "error");
  sapDown = false;
  [...c.doc.querySelectorAll("button")].find((b) => b.textContent === "Retry").click();
  await c.until(() => c.asked.length === 4 && c.shown().length > 0, "recovered");

  // Clear Data: back to the start.
  c.button("Clear Data").click();
  await c.until(() => /Choose a Company Code and a Due Date range above/.test(c.doc.body.textContent), "cleared");
  assert.equal(c.posts.length, 0);

  // The presets set both pickers to one whole month and read it (human, 2026-11-12).
  await c.choose("Company code", "9990");
  for (const [label, offset] of [["Last Month", -1], ["This Month", 0]]) {
    const before = c.asked.length;
    c.button(label).click();
    const r = presetRange(offset);
    await c.until(() => c.asked.length > before, label);
    assert.deepEqual(c.asked.at(-1), { companyCode: "9990", ...r });
    assert.equal(c.doc.querySelector('input[aria-label="Due month from"]').value, r.dueFrom.slice(0, 7));
    assert.equal(c.doc.querySelector('input[aria-label="Due month to"]').value, r.dueTo.slice(0, 7));
  }
  c.dom.window.close();
});

test("Post to Finance: a SAP test run per deal first, the other flows TBB1 may post shown, then the posting deal by deal and the result", async () => {
  const postAnswer = (b) => {
    if (b.testRun) return b.deal === "70000010" ? { alsoDue: [{ id: "x", flowType: "1106", flowName: "Loan Given: Disbursement", dueDate: "2026-10-14", amount: 5000, paidOut: true }] } : {};
    if (b.deal === "70000014") return { status: 502, error: "SAP did not post the flows of deal 70000014 in company code 9990: Posting period 08 2027 is not open." };
    return { documents: [{ accountingDocument: "600000050", fiscalYear: "2027" }] };
  };
  const c = await openApp({ username: "checker", role: "checker" }, { postAnswer });
  await c.until(() => c.tabs().length, "checker tabs");
  await c.nav("Invoicing");
  await c.until(() => !c.trigger("Company code").disabled, "company codes");
  await c.choose("Company code", "9990");
  c.date("Due month from", "2026-10");
  c.date("Due month to", "2026-12");
  await c.until(() => c.shown().length === 7, "report read");

  // Nothing picked: nothing to post. Pick UTI's November group (two deals).
  assert.ok(c.buttonLike(/^Approve Finance/).disabled);
  c.table().querySelector('input[aria-label="Select UTI Mutual Fund House Nov 2026"]').click();
  await c.until(() => c.buttonLike(/^Approve Finance \(3\)$/) && !c.buttonLike(/^Approve Finance/).disabled, "picked");
  c.buttonLike(/^Approve Finance/).click();

  // The dialog runs SAP's test run for each deal first.
  await c.until(() => c.dialog() && !/SAP test run…/.test(c.dialog().textContent), "test runs");
  assert.deepEqual(
    c.posts.map((p) => [p.deal, p.dueDate, p.flowIds.join(), p.testRun]),
    [
      ["70000010", "2026-11-14", "a", true],
      ["70000014", "2026-11-20", "b,c,c-cgst,c-sgst", true],
    ],
  );
  const text = c.dialog().textContent;
  assert.match(text, /TBB1 for 2 disbursements · 1 customer/);
  assert.match(text, /SAP test run: 0 FI documents/);
  assert.match(text, /SAP may also post:1106 – Loan Given: Disbursement due 14-10-2026, 5,000\.00 \(money paid out, the disbursement\)/);
  // Amount with GST: 12.74 + 84.93 + 1,000 + 180.
  const confirm = c.buttonLike(/^Post 3 flows · 1,277\.67$/, c.dialog());
  assert.ok(confirm && !confirm.disabled);
  confirm.click();

  // Deal by deal; one posted, one refused by SAP: the result says which, and the report is read again.
  await c.until(() => /1 of 2 disbursements posted/.test(c.dialog()?.textContent || ""), "result");
  assert.deepEqual(
    c.posts.slice(2).map((p) => [p.deal, p.testRun]),
    [
      ["70000010", false],
      ["70000014", false],
    ],
  );
  const result = c.dialog().textContent;
  assert.match(result, /1 FI document created · 1 failed/);
  assert.match(result, /600000050\/2027/);
  assert.match(result, /Disbursement 70000014 — not posted/);
  assert.match(result, /Posting period 08 2027 is not open/);
  await c.until(() => c.asked.length === 2, "report read again");
  c.button("Go to Invoiced", c.dialog()).click();
  await c.until(() => !c.dialog() && c.shown().includes("70000010/1200/14-11-2026"), "invoiced after posting");
  assert.match(c.table().textContent, /600000050\/2027/);
  c.dom.window.close();
});

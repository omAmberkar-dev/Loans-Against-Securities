import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, snapshot } from "../server/services/index.mjs";
import { filterInvoiceReport, invoiceReportRows } from "../src/pages/collections/invoiceReport.js";

/*
 * The checker's Invoice Report on its own Invoicing page (human, 2026-10-13): checker
 * only, read-only, the invoices LAS holds with their application's fields, and the
 * selection criteria Company Code, Due Date range and Customer with Clear Data. The
 * maker's sidebar and tabs are unchanged; Collections keeps no invoice tab.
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

/* Three invoices: two interest invoices in company 1000 for two customers, and a bounce
   charge in company 2000. */
function workspace() {
  const s = seed();
  const set = (id, o) => Object.assign(s.proposals.find((p) => p.id === id), o);
  set("P2026-001", { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme Infra Limited", sanctionNo: "100352", sanctionName: "Acme LAS", currency: "INR", interestCalc: "Actual / 365" });
  set("P2026-002", { companyCode: "1000", partner: "0700000122", partnerDesc: "Bharat Metals", sanctionNo: "100353", sanctionName: "Bharat LAS", currency: "INR", interestCalc: "Actual / 365" });
  set("P2026-003", { companyCode: "2000", partner: "0700000123", partnerDesc: "Coastal Agro", sanctionNo: "200001", sanctionName: "Coastal LAS" });
  s.invoices.push(
    { id: "INV-A", proposalId: "P2026-001", date: "2026-09-01", due: "2026-09-10", amount: 1500.5, balance: 1500.5, status: "Unpaid" },
    { id: "INV-B", proposalId: "P2026-002", date: "2026-09-20", due: "2026-09-30", amount: 2200, balance: 0, status: "Paid" },
    { id: "INV-C", proposalId: "P2026-003", date: "2026-10-01", due: "2026-10-08", amount: 500, balance: 500, status: "Unpaid", kind: "Bounce charge", reference: "PRS-9" },
  );
  return s;
}

test("the report's rows are the invoices with their application's fields, and the criteria filter them", () => {
  const rows = invoiceReportRows(snapshot(workspace()));
  const a = rows.find((r) => r.id === "INV-A");
  assert.deepEqual(
    [a.companyCode, a.customerNo, a.customerName, a.sanctionNo, a.sanctionName, a.currency, a.interestCalc, a.flowType, a.due, a.amount, a.balance],
    ["1000", "0700000121", "Acme Infra Limited", "100352", "Acme LAS", "INR", "Actual / 365", "Interest", "2026-09-10", 1500.5, 1500.5],
  );
  const c = rows.find((r) => r.id === "INV-C");
  assert.deepEqual([c.flowType, c.reference, c.interestCalc], ["Bounce charge", "PRS-9", ""]);
  const ids = (f) => filterInvoiceReport(rows, { companyCode: "ALL", customer: "ALL", dueFrom: "", dueTo: "", ...f }).map((r) => r.id).filter((id) => id.startsWith("INV-")).sort();
  assert.deepEqual(ids({}), ["INV-A", "INV-B", "INV-C"]);
  assert.deepEqual(ids({ companyCode: "1000" }), ["INV-A", "INV-B"]);
  // By customer number; SAP's leading zeros do not matter.
  assert.deepEqual(ids({ customer: "700000122" }), ["INV-B"]);
  // Due dates, inclusive at both ends.
  assert.deepEqual(ids({ dueFrom: "2026-09-10", dueTo: "2026-09-30" }), ["INV-A", "INV-B"]);
  assert.deepEqual(ids({ dueFrom: "2026-09-11" }), ["INV-B", "INV-C"]);
  assert.deepEqual(ids({ dueTo: "2026-09-10" }), ["INV-A"]);
});

async function openApp(state, user, { failState, failLookups } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#collections",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const commands = [];
  let stateCalls = 0;
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") {
      stateCalls++;
      // The first read loads the app; failState fails the reads after it.
      if (failState?.() && stateCalls > 1) return { ok: false, status: 500, json: async () => ({ error: "Workspace unavailable" }) };
      return ok(snapshot(state));
    }
    // The same lookup APIs as Create Receipt; a company and a partner with no invoices too.
    if (failLookups?.() && url.startsWith("/api/sap/")) return { ok: false, status: 502, json: async () => ({ error: "SAP is not reachable" }) };
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "1000", name: "NIIF IFL" }, { code: "2000", name: "Second Co" }, { code: "3000", name: "Third Co" }] });
    if (url === "/api/sap/business-partners")
      return ok({ records: [{ partner: "0700000121", name: "Acme Infra Limited" }, { partner: "0700000122", name: "Bharat Metals" }, { partner: "0700000123", name: "Coastal Agro" }, { partner: "0700000999", name: "No Invoices Ltd" }] });
    if (url === "/api/command") {
      commands.push(JSON.parse(init.body));
      return ok({ ok: true });
    }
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
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  }
  const tabs = () => [...(doc.querySelector(".rc-workflow > .tabs")?.querySelectorAll("button") || [])];
  const tab = async (name) => {
    tabs().find((b) => b.textContent === name).click();
    await until(() => tabs().find((b) => b.textContent === name)?.className === "active", name);
  };
  // The sidebar's pages, by label; nav(label) opens one.
  const sidebar = () => [...doc.querySelectorAll("#workspace-navigation nav button")].map((b) => b.querySelector("span").textContent);
  const nav = async (label) => {
    [...doc.querySelectorAll("#workspace-navigation nav button")].find((b) => b.querySelector("span").textContent === label).click();
    await until(() => doc.querySelector("#workspace-navigation nav button.active span")?.textContent === label, label + " page");
  };
  const button = (text) => [...doc.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const trigger = (label) => doc.querySelector(`[role=combobox][aria-label="${label}"]`);
  const choose = async (label, value) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=option]"), label + " list");
    const options = [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => [o.dataset.value, o.textContent]);
    if (value !== undefined) [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === value).click();
    else doc.querySelector(".combo-panel").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => !doc.querySelector(".combo-panel"), label + " closed");
    return options;
  };
  const date = (label, value) => {
    const el = doc.querySelector(`input[aria-label="${label}"]`);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  // The invoice numbers in the report table (the second panel), this page of it.
  const shown = () => [...(doc.querySelectorAll(".rc-workflow .panel")[1]?.querySelectorAll("tbody tr td:first-child") || [])].map((td) => td.textContent).filter((t) => t.startsWith("INV-")).sort();
  return { dom, doc, commands, until, pause, tabs, tab, button, trigger, choose, date, shown, sidebar, nav };
}

test("Invoice Report: checker only, read-only, filtered by company, due dates and customer", async () => {
  const state = workspace();

  // ---- Maker: the tabs are as they were; no Invoicing page, not even by its address.
  const m = await openApp(state, { username: "maker", role: "maker" });
  await m.until(() => m.tabs().length, "maker tabs");
  assert.deepEqual(m.tabs().map((b) => b.textContent), ["Create Receipt", "Approved Receipts", "Allocated"]);
  assert.ok(m.sidebar().includes("Collections") && !m.sidebar().includes("Invoicing"));
  assert.doesNotMatch(m.doc.body.textContent, /Invoice Report|Invoice report/);
  m.dom.window.location.hash = "invoicing";
  await m.until(() => /This page is for checkers/.test(m.doc.body.textContent), "maker refused");
  assert.doesNotMatch(m.doc.body.textContent, /Selection criteria|Invoice report/);
  m.dom.window.close();

  // ---- Checker: Collections keeps its two tabs; the report is the Invoicing page.
  let failing = false;
  const c = await openApp(state, { username: "checker", role: "checker" }, { failState: () => failing });
  await c.until(() => c.tabs().length, "checker tabs");
  assert.deepEqual(c.tabs().map((b) => b.textContent), ["Receipts to be Approved", "Approved Receipts"]);
  const at = c.sidebar().indexOf("Collections");
  assert.deepEqual(c.sidebar().slice(at, at + 3), ["Collections", "Allocations", "Invoicing"]);
  await c.nav("Invoicing");
  assert.equal(c.doc.querySelector("h1")?.textContent, "Invoicing");
  assert.equal(c.tabs().length, 0);
  await c.until(() => c.shown().length === 3, "all invoices");
  assert.deepEqual(c.shown(), ["INV-A", "INV-B", "INV-C"]);

  // The row's values, as stored: dates, amounts, the application's fields.
  const head = [...c.doc.querySelectorAll(".rc-workflow .panel")[1].querySelectorAll("thead th")].map((th) => th.textContent);
  assert.deepEqual(head.map((h) => h.replace(/\s*⇅?$/, "")).slice(0, 12), ["Invoice No.", "Invoice Date", "Flow Type", "Company Code", "Customer", "Sanction", "Due Date", "Due Amount", "Outstanding", "Currency", "Interest Calc.", "Status"]);
  const rowOf = (id) => [...c.doc.querySelectorAll(".rc-workflow .panel")[1].querySelectorAll("tbody tr")].find((tr) => tr.querySelector("td").textContent === id);
  // The company's name arrives with SAP's company list, after the row itself.
  await c.until(() => /1000 – NIIF IFL/.test(rowOf("INV-A")?.textContent || ""), "company name");
  const cells = [...rowOf("INV-A").querySelectorAll("td")].map((td) => td.textContent);
  assert.equal(cells[0], "INV-A");
  assert.equal(cells[2], "Interest");
  // The company code with its name, from the same SAP list as the filter.
  assert.equal(cells[3], "1000 – NIIF IFL");
  assert.equal(cells[4], "Acme Infra Limited0700000121");
  // The facility's number alone, no description under it.
  assert.equal(cells[5], "100352");
  assert.match(cells[7], /1,500\.50/);
  assert.equal(cells[9], "INR");
  assert.equal(cells[10], "Actual / 365");
  assert.match([...rowOf("INV-C").querySelectorAll("td")][2].textContent, /Bounce chargePRS-9/);

  // Company code: the company-code list itself (/api/sap/company-codes), as on Create Receipt.
  await c.until(() => !c.trigger("Company code").disabled && !c.trigger("Customer").disabled, "lookups loaded");
  const companies = await c.choose("Company code");
  assert.deepEqual(companies, [["ALL", "All company codes"], ["1000", "1000 – NIIF IFL"], ["2000", "2000 – Second Co"], ["3000", "3000 – Third Co"]]);
  await c.choose("Company code", "1000");
  await c.until(() => c.shown().join() === "INV-A,INV-B", "company 1000");
  // A company with no invoices: the empty state.
  await c.choose("Company code", "3000");
  await c.until(() => /No invoices match the selection criteria/.test(c.doc.body.textContent), "company 3000");
  await c.choose("Company code", "1000");
  // Customer: the business-partner list itself (/api/sap/business-partners), by number.
  const customers = await c.choose("Customer");
  assert.deepEqual(customers, [["ALL", "All customers"], ["0700000121", "0700000121 – Acme Infra Limited"], ["0700000122", "0700000122 – Bharat Metals"], ["0700000123", "0700000123 – Coastal Agro"], ["0700000999", "0700000999 – No Invoices Ltd"]]);
  await c.choose("Customer", "0700000122");
  await c.until(() => c.shown().join() === "INV-B", "one customer");
  // Clear Data resets every criterion.
  c.button("Clear Data").click();
  await c.until(() => c.shown().length === 3, "cleared");
  assert.ok(c.button("Clear Data").disabled);

  // Due date range, inclusive; a reversed range is refused with a message.
  c.date("Due date from", "2026-09-10");
  c.date("Due date to", "2026-09-30");
  await c.until(() => c.shown().join() === "INV-A,INV-B", "date range");
  c.date("Due date from", "2026-10-31");
  await c.until(() => /The due date "from" is later than the "to" date/.test(c.doc.body.textContent) && c.shown().length === 0, "bad range");
  c.button("Clear Data").click();
  await c.until(() => c.shown().length === 3, "cleared again");

  // Empty state: nothing matches.
  c.date("Due date from", "2027-01-01");
  await c.until(() => /No invoices match the selection criteria/.test(c.doc.body.textContent), "empty");
  c.button("Clear Data").click();
  await c.until(() => c.shown().length === 3, "cleared after empty");

  // Read-only: no decision actions, and the invoice opens its existing detail.
  for (const t of ["Approve", "Reject", "Allocate", "Generate invoice", "Create invoice"]) assert.ok(!c.button(t), t);
  [...c.doc.querySelectorAll(".table-link")].find((b) => b.textContent === "INV-A").click();
  await c.until(() => /Interest invoice/.test(c.doc.querySelector("[role=dialog]")?.textContent || ""), "invoice detail");
  c.doc.querySelector('button[aria-label="Close dialog"]').click();
  await c.until(() => !c.doc.querySelector("[role=dialog]"), "closed");
  assert.equal(c.commands.length, 0);

  // Error state: the workspace cannot be read; Retry reads it.
  failing = true;
  c.button("Refresh").click();
  await c.until(() => /The invoices could not be loaded/.test(c.doc.body.textContent), "error");
  failing = false;
  c.button("Retry").click();
  await c.until(() => c.shown().length === 3, "recovered");
  c.dom.window.close();

  // ---- The lookups failing: said so with Retry; the report itself still shows, unfiltered.
  let sapDown = true;
  const c2 = await openApp(state, { username: "checker", role: "checker" }, { failLookups: () => sapDown });
  await c2.until(() => c2.tabs().length, "checker tabs");
  await c2.nav("Invoicing");
  await c2.until(() => /Company codes and customers could not be loaded: SAP is not reachable/.test(c2.doc.body.textContent) && c2.shown().length === 3, "lookup error");
  assert.ok(c2.trigger("Company code").disabled && c2.trigger("Customer").disabled);
  sapDown = false;
  [...c2.doc.querySelectorAll("button")].find((b) => b.textContent === "Retry").click();
  await c2.until(() => !c2.trigger("Company code").disabled && !c2.trigger("Customer").disabled, "lookups after retry");
  c2.dom.window.close();
});

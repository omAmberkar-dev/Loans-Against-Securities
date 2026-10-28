import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, snapshot, today } from "../server/services/index.mjs";
import { num } from "../src/utils/format.js";
import { runWaterfall } from "../server/services/allocation-waterfall.mjs";

/*
 * The receipt workflow on Collections & invoicing and the checker's Allocations page,
 * in an in-memory DOM: the maker's three tabs and the checker's two (plus Allocations'
 * two), the dependent dropdowns with their fixed code lists,
 * several receipts submitted at once, the checker's review and approval of those same
 * records and its allocation of an approved one (the maker cannot allocate). One shared workspace stands in
 * for the server; each role opens its own page on it. Not a visual check.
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

const state = seed();
{
  const p = state.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, { companyCode: "1000", partner: "0700000121", partnerDesc: "Acme Infra Limited", sanctionNo: "100352" });
  state.requests.push({ id: "DRW-1", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1000000, createdBy: "maker", sapSrNo: "10000035", sapInstrument: { number: "70000008", companyCode: "1000" } });
}
const sanction = {
  id: "1000/10000024",
  Status: "02",
  ApplicationId: "P2026-001",
  CompanyCode: "1000",
  SanctionNumber: "100352",
  SanctionName: "Acme LAS",
  BusinessPartner: "0700000121",
  BusinessPartnerDescription: "Acme Infra Limited",
  Currency: "INR",
};
// Set to make GET /api/state fail: the checker's Allocations error state.
let stateFails = false;
/* SAP's open dues (T008) up to a key date for the checker's allocation: deal 70000008's
   interest and final repayment, due 30-11-2026. An allocation run changes them, and the
   receipts, as SAP would: with the waterfall itself. */
const book = [
  { id: "F2", companyCode: "1000", sanctionNo: "100352", disbursementNo: "70000008", customer: "700000121", customerName: "Acme Infra Limited", flowType: "1200", flowName: "Interest Due", sequence: "2", payDate: "2026-11-30", dueDate: "2026-11-30", amount: 1000, allocated: 0, remaining: 1000, priority: 1 },
  { id: "F3", companyCode: "1000", sanctionNo: "100352", disbursementNo: "70000008", customer: "700000121", customerName: "Acme Infra Limited", flowType: "1120", flowName: "Final Repayment", sequence: "3", payDate: "2026-11-30", dueDate: "2026-11-30", amount: 5000, allocated: 0, remaining: 5000, priority: 2 },
];
const bookCalls = [];
// Set to make SAP refuse the next allocation, as DS4 does today.
let sapFails = false;
const p100 = (v) => Math.round(Number(v || 0) * 100);
function allocateInSap(user, b) {
  if (sapFails) throw new Error("Nothing was allocated. Sanction 100352: Due 2026-11-30 (1200) of disbursement 70000008: SAP did not save the allocation: Unspecified provider error");
  const flows = book.filter((f) => f.dueDate <= b.keyDate && f.remaining > 0).map((f) => ({ ...f, amount: p100(f.amount), allocated: p100(f.allocated) }));
  const receipts = state.receipts
    .filter((r) => r.status === "Approved" && (r.remaining ?? r.amount) > 0)
    .map((r) => ({ id: r.id, srNo: r.srNo, companyCode: r.companyCode, sanctionNo: r.sanctionNo, disbursementNo: r.disbursementNo, customer: String(r.customerCode).replace(/^0+/, ""), date: r.date, remaining: p100(r.remaining ?? r.amount) }));
  const runs = runWaterfall({ groups: b.groups.map((g) => ({ companyCode: b.companyCode, ...g })), keyDate: b.keyDate, flows, receipts, gst: {} }).filter((r) => r.rows.length);
  if (!runs.length) throw new Error("There is nothing to allocate for the selected receipts as of the key date.");
  const results = runs.map((run) => {
    for (const row of run.rows) {
      const f = book.find((x) => x.id === row.flowId);
      f.allocated = (p100(f.allocated) + row.allocation) / 100;
      f.remaining = (p100(f.amount) - p100(f.allocated)) / 100;
      for (const piece of row.pieces) {
        const r = state.receipts.find((x) => x.id === piece.receiptId);
        r.remaining = (p100(r.remaining ?? r.amount) - piece.amount) / 100;
        r.unallocated = r.remaining;
        // T008 names the latest receipt that paid the flow, with the flow's total so far.
        r.allocations = [
          ...(r.allocations || []).filter((a) => a.flowType !== f.flowType),
          { type: f.flowName, flowType: f.flowType, flowName: f.flowName, reference: `70000008 / ${f.sequence}`, companyCode: "1000", customer: "700000121", sanctionNo: "100352", disbursementNo: "70000008", payDate: f.payDate, dueDate: f.dueDate, flowAmount: f.amount, amount: f.allocated, remaining: f.remaining, date: today(), by: user.username, on: today() },
        ];
        if (!r.remaining) Object.assign(r, { status: "Allocated", allocatedBy: user.username, allocatedOn: today() });
      }
    }
    return { key: run.key, companyCode: b.companyCode, sanctionNo: "100352", disbursementNo: "70000008", customer: "700000121", status: "S", message: "", received: run.received / 100, allocated: run.allocated / 100, unallocated: run.unallocated / 100, dues: run.rows.length, posted: run.rows.length, full: run.rows.filter((r) => r.balance <= 0).length, balance: run.rows.reduce((a, r) => a + r.balance, 0) / 100 };
  });
  return { allocationRun: { companyCode: b.companyCode, keyDate: b.keyDate, results }, message: "Allocation posted." };
}
const drawdown = { id: "DRW-1", companyCode: "1000", srNo: "10000035", businessPartner: "0700000121", sanctionNo: "100352", status: "Approved", proposalId: "P2026-001", amount: 1000000 };

/* Every window opened, closed when the file's tests end: the app refreshes from SAP every
   10 s (App.jsx), and a window left open would keep the run alive. */
const windows = [];
test.after(() => windows.forEach((w) => w.close()));

async function openApp(user) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#collections",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole().sendTo(console),
  });
  const commands = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") {
      if (stateFails) return { ok: false, status: 500, json: async () => ({ error: "Workspace unavailable" }) };
      return ok(snapshot(state));
    }
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "1000", name: "NIIF IFL" }, { code: "9990", name: "Other Co" }] });
    if (url === "/api/sap/business-partners")
      return ok({ records: [{ partner: "0700000121", name: "Acme Infra Limited", category: "2", customerType: "Organization" }, { partner: "0700000777", name: "No Sanction Ltd", category: "2", customerType: "Organization" }] });
    if (url === "/api/sanctions") return ok({ records: [sanction] });
    if (url === "/api/sap/drawdowns") return ok({ records: [drawdown] });
    if (url.startsWith("/api/sap/allocation-book?")) {
      const q = new URLSearchParams(url.split("?")[1]);
      bookCalls.push([...q]);
      return ok({ flows: book.filter((f) => f.companyCode === q.get("companyCode") && f.dueDate <= q.get("keyDate") && f.remaining > 0).map((f) => ({ ...f })), gst: {} });
    }
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      commands.push(b);
      try {
        const done = command(state, user, b.action, b.payload);
        return ok({ ok: true, ...done, ...(b.action === "allocationPost" && allocateInSap(user, b.payload)) });
      } catch (e) {
        return { ok: false, json: async () => ({ error: e.message }) };
      }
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
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  // The workflow's tab strip: the page has no other tabs.
  const workflowTabs = () => [...(doc.querySelector(".rc-workflow > .tabs")?.querySelectorAll("button") || [])];
  const trigger = (label) => doc.querySelector(`[role=combobox][aria-label="${label}"]`);
  const input = (label) => doc.querySelector(`input[aria-label="${label}"]`);
  const select = (label) => doc.querySelector(`select[aria-label="${label}"]`);
  // A native dropdown's choice, as the browser reports it.
  const choose_ = async (label, value) => {
    const el = select(label);
    el.value = value;
    el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
    await until(() => select(label).value === value, label + " " + value);
  };
  // The grid cell holding a control: where its error shows.
  const cellOf = (label) => (trigger(label) || input(label)).closest("td, .field");
  const options = async (label) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=option]"), label + " list");
    const shown = [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => [o.dataset.value, o.textContent]);
    doc.querySelector(".combo-panel").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => !doc.querySelector(".combo-panel"), label + " closed");
    return shown;
  };
  const choose = async (label, code) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=option]"), label + " list");
    [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === code).click();
    await until(() => !doc.querySelector(".combo-panel"), label + " closed");
  };
  const type = (label, value) => {
    const el = input(label);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const button = (text) => [...doc.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const tab = async (name) => {
    workflowTabs().find((b) => b.textContent === name).click();
    await until(() => workflowTabs().find((b) => b.textContent === name)?.className === "active", name + " tab");
  };
  const rows = () => doc.querySelectorAll(".panel tbody tr").length;
  // The sidebar's pages, by label; nav(label) opens one.
  const sidebar = () => [...doc.querySelectorAll("#workspace-navigation nav button")].map((b) => b.querySelector("span").textContent);
  const nav = async (label) => {
    [...doc.querySelectorAll("#workspace-navigation nav button")].find((b) => b.querySelector("span").textContent === label).click();
    await until(() => doc.querySelector("#workspace-navigation nav button.active span")?.textContent === label, label + " page");
  };
  windows.push(dom.window);
  return { dom, doc, commands, pause, until, workflowTabs, trigger, input, select, choose_, cellOf, options, choose, type, button, tab, rows, sidebar, nav };
}

/* The grid's "N rows • M marked", beside "Create Receipts". */
const pill = (app) => app.doc.querySelector(".rc-pill")?.textContent;

test("the maker creates and submits two receipts; the checker approves and allocates; both see the allocation", async () => {
  // ---- Maker: three tabs; the Create Receipts grid and Existing Receipts; one submission of two rows.
  const m = await openApp({ username: "maker", role: "maker" });
  await m.until(() => m.workflowTabs().length, "workflow tabs");
  // The maker's third tab is labelled "Allocated"; the checker's Allocations page is not
  // in the maker's sidebar.
  assert.deepEqual(m.workflowTabs().map((b) => b.textContent), ["Create Receipt", "Approved Receipts", "Allocated"]);
  assert.ok(m.sidebar().includes("Collections") && !m.sidebar().includes("Allocations") && !m.sidebar().includes("Invoicing"));
  // The page's former tabs are gone: one tab strip, the workflow's.
  assert.equal(m.doc.querySelectorAll(".tabs").length, 1);
  for (const gone of ["Receipts & allocation", "Interest invoices", "Mandates & auto-debit", "Loan servicing"])
    assert.ok(![...m.doc.querySelectorAll("button")].some((b) => b.textContent.trim().toLowerCase() === gone.toLowerCase()), gone);
  assert.equal(m.workflowTabs()[0].className, "active");
  await m.until(() => m.trigger("Company code") && m.trigger("Customer, row 1"), "grid");
  // As the reference: the company code once, then the row's columns in its order.
  assert.deepEqual(
    [...m.doc.querySelectorAll(".rc-rows thead th")].slice(1).map((th) => th.textContent.replace(" *", "")),
    ["Customer", "Sanction", "Disbursement No.", "Purpose of Collection", "UTR Type", "UTR No.", "Receipt Date", "Receipt Amount (₹)"],
  );
  assert.equal(pill(m), "1 row • 0 marked");
  assert.match(m.doc.body.textContent, /Existing Receipts/);
  // A new row's UTR Type starts at RTGS (its code R), as in the reference.
  assert.equal(m.trigger("UTR Type, row 1").textContent, "RTGS");

  // Each child waits for its parent.
  assert.ok(m.trigger("Customer, row 1").disabled && m.trigger("Sanction, row 1").disabled && m.trigger("Disbursement No., row 1").disabled);
  assert.deepEqual(await m.options("Company code"), [["1000", "1000 – NIIF IFL"], ["9990", "9990 – Other Co"]]);
  await m.choose("Company code", "1000");
  // Only customers with an eligible sanction in the company, by SAP's code.
  assert.deepEqual(await m.options("Customer, row 1"), [["0700000121", "0700000121 – Acme Infra Limited"]]);
  await m.choose("Customer, row 1", "0700000121");
  assert.deepEqual(await m.options("Sanction, row 1"), [["100352", "100352 · Acme LAS"]]);
  await m.choose("Sanction, row 1", "100352");
  assert.deepEqual((await m.options("Disbursement No., row 1")).map(([v]) => v), ["DRW-1"]);
  await m.choose("Disbursement No., row 1", "DRW-1");
  // Changing the company clears what it made invalid, in every row.
  await m.choose("Company code", "9990");
  assert.match(m.trigger("Customer, row 1").textContent, /None eligible/);
  assert.ok(m.trigger("Sanction, row 1").disabled && m.trigger("Disbursement No., row 1").disabled);
  await m.choose("Company code", "1000");
  assert.doesNotMatch(m.trigger("Customer, row 1").textContent, /Acme/);

  // The two fixed lists: exactly the specified codes, descriptions shown.
  assert.deepEqual(await m.options("UTR Type, row 1"), [
    ["R", "RTGS"], ["N", "NEFT"], ["C", "Cheque"], ["F", "Fund Transfer (Internal Transfers - Same Bank)"],
    ["A", "ACH-ECS-Bank Mandate"], ["I", "IMPS"], ["O", "Other Online modes"], ["T", "Control Bank (Within TCL)"],
  ]);
  assert.deepEqual(await m.options("Purpose of Collection, row 1"), [
    ["01", "FD Liquidation"], ["02", "FD Creation"], ["03", "From Escrow A/c"], ["04", "Asset Sold/Repo Sale"],
    ["05", "Settlement"], ["06", "Full prepayment"], ["07", "Balance Transfer"], ["08", "Overdue"],
  ]);

  // An incomplete row is refused with each problem in its own cell; nothing is sent.
  m.button("Submit for Approval").click();
  await m.until(() => /Select Customer/.test(m.cellOf("Customer, row 1").textContent), "cell errors");
  assert.match(m.cellOf("UTR No., row 1").textContent, /Required/);
  assert.match(m.cellOf("Receipt Amount, row 1").textContent, /Required/);
  // Sanction and Disbursement No. are optional: no asterisk, no error.
  assert.equal(m.cellOf("Sanction, row 1").querySelector(".rc-err"), null);
  assert.equal(m.cellOf("Disbursement No., row 1").querySelector(".rc-err"), null);
  assert.deepEqual(
    [...m.doc.querySelectorAll(".rc-rows thead th")].slice(1).filter((th) => !th.querySelector("em")).map((th) => th.textContent),
    ["Sanction", "Disbursement No."],
  );
  assert.equal(m.commands.length, 0);

  const fill = async (n, utr, purpose, utrType, amount) => {
    await m.choose(`Customer, row ${n}`, "0700000121");
    await m.choose(`Sanction, row ${n}`, "100352");
    await m.choose(`Disbursement No., row ${n}`, "DRW-1");
    await m.choose(`Purpose of Collection, row ${n}`, purpose);
    await m.choose(`UTR Type, row ${n}`, utrType);
    m.type(`UTR No., row ${n}`, utr);
    m.type(`Receipt Date, row ${n}`, today());
    m.type(`Receipt Amount, row ${n}`, amount);
    await m.pause();
  };
  await fill(1, "UTR-ONE", "01", "R", "1000");
  // + Add Row, three times: rows 2, 3 and 4.
  for (const n of [2, 3, 4]) {
    m.button("Add Row").click();
    await m.until(() => m.trigger(`Customer, row ${n}`), "row " + n);
  }
  assert.equal(pill(m), "4 rows • 0 marked");
  await fill(2, "UTR-TWO", "08", "F", "2500.50");
  await fill(3, "utr-two", "02", "N", "5"); // the same UTR as row 2
  m.button("Submit for Approval").click();
  await m.until(() => /Same as row 2/.test(m.cellOf("UTR No., row 3").textContent), "duplicate UTR");
  assert.equal(m.commands.length, 0);

  // Mark rows 1 and 4 and delete them: rows 2 and 3 remain, renumbered 1 and 2.
  m.doc.querySelector('input[aria-label="Mark row 1"]').click();
  m.doc.querySelector('input[aria-label="Mark row 4"]').click();
  await m.until(() => pill(m) === "4 rows • 2 marked", "marked");
  m.button("Delete Marked").click();
  await m.until(() => pill(m) === "2 rows • 0 marked", "deleted");
  assert.equal(m.input("UTR No., row 1").value, "UTR-TWO");
  m.type("UTR No., row 2", "utr-one");
  await m.pause();

  const submit = m.button("Submit for Approval");
  submit.click();
  submit.click(); // a double click sends one submission
  await m.until(() => m.commands.length >= 1 && pill(m) === "1 row • 0 marked", "submitted");
  assert.equal(m.commands.length, 1);
  const sent = m.commands[0];
  assert.equal(sent.action, "receiptSubmit");
  assert.deepEqual(
    sent.payload.receipts.map((r) => [r.purpose, r.utrType, r.utrNo, r.amount, r.companyCode, r.customer, r.sanctionNo, r.disbursement]),
    [
      ["08", "F", "UTR-TWO", 2500.5, "1000", "0700000121", "100352", "DRW-1"],
      ["02", "N", "utr-one", 5, "1000", "0700000121", "100352", "DRW-1"],
    ],
  );
  // The codes went out as strings: "01", not 1.
  assert.equal(typeof sent.payload.receipts[0].purpose, "string");
  // Existing Receipts lists them, awaiting approval, with the codes' descriptions.
  await m.until(() => /UTR-TWO/.test(m.doc.body.textContent) && /Awaiting approval/i.test(m.doc.body.textContent), "existing receipts");
  assert.match(m.doc.body.textContent, /Fund Transfer \(Internal Transfers - Same Bank\)/);
  // The link in each row is its Receipt No. (not the Sanction No. in the first column).
  const existingLinks = [...m.doc.querySelectorAll(".table-link")].map((b) => b.textContent);
  assert.ok(existingLinks.length >= 2 && existingLinks.every((t) => /^RCT-/.test(t)), existingLinks.join());
  // Amounts in crores on request.
  m.button("Crores").click();
  await m.until(() => /Amount \(₹ Cr\)/.test(m.doc.body.textContent), "crores");
  assert.deepEqual(state.receipts.filter((r) => ["utr-one", "UTR-TWO"].includes(r.utrNo)).map((r) => r.status), ["Pending", "Pending"]);
  // Nothing to allocate yet.
  await m.tab("Approved Receipts");
  assert.match(m.doc.body.textContent, /No approved receipts available for allocation/);
  await m.tab("Allocated");
  assert.match(m.doc.body.textContent, /No Allocations found/);

  // ---- Checker: Collections holds only approval: two tabs. Review one receipt and approve it.
  const c = await openApp({ username: "checker", role: "checker" });
  await c.until(() => c.workflowTabs().length, "checker tabs");
  assert.deepEqual(c.workflowTabs().map((b) => b.textContent), ["Receipts to be Approved", "Approved Receipts"]);
  // Collections, then the checker's own Allocations and Invoicing pages.
  const collectionsAt = c.sidebar().indexOf("Collections");
  assert.deepEqual(c.sidebar().slice(collectionsAt, collectionsAt + 3), ["Collections", "Allocations", "Invoicing"]);
  assert.ok(!c.sidebar().includes("Collections & invoicing"));
  // The prototype's Receipt Allocation screen: Selection Criteria, then To Be Allocated / Allocated.
  await c.nav("Allocations");
  const raTabs = () => [...c.doc.querySelectorAll(".ra-tabs-row .tabs button")];
  await c.until(() => raTabs().length === 2 && c.select("Company Code"), "allocation screen");
  assert.deepEqual(raTabs().map((b) => b.textContent), ["To Be Allocated 0", "Allocated 0"]);
  assert.equal(c.input("Key Date").value, today());
  assert.deepEqual(["Customer", "Sanction Number", "Disbursement No"].map((l) => c.select(l).value), ["", "", ""]);
  assert.ok(c.select("Disbursement No").disabled);
  await c.until(() => /Nothing left to allocate for these criteria/.test(c.doc.body.textContent), "nothing to allocate");
  raTabs()[1].click();
  await c.until(() => /No allocations posted yet for these criteria/.test(c.doc.body.textContent), "nothing allocated");
  await c.nav("Collections");
  await c.until(() => c.workflowTabs()[0]?.textContent === "Receipts to be Approved", "back to collections");
  assert.equal(c.doc.querySelectorAll(".tabs").length, 1);
  await c.until(() => c.rows() === 2, "two receipts awaiting");
  const first = [...c.doc.querySelectorAll(".table-link")].find((b) => /^RCT-/.test(b.textContent));
  const receiptId = first.textContent;
  first.click();
  await c.until(() => c.doc.querySelector("[role=dialog]"), "review");
  const review = c.doc.querySelector("[role=dialog]").textContent;
  // The record the maker submitted, with the codes' descriptions.
  assert.match(review, /Company Code1000/);
  assert.match(review, /Sanction100352/);
  assert.match(review, /Purpose of CollectionFD Liquidation \(01\)|Purpose of CollectionOverdue \(08\)/);
  assert.match(review, /UTR TypeRTGS \(R\)|UTR TypeFund Transfer \(Internal Transfers - Same Bank\) \(F\)/);
  assert.ok(c.button("Approve") && c.button("Reject"));
  assert.ok(!c.button("Allocate")); // a pending receipt cannot be allocated
  c.button("Approve").click();
  await c.until(() => c.commands.length === 1, "approve sent");
  assert.deepEqual([c.commands[0].action, c.commands[0].payload.id], ["receiptApprove", receiptId]);
  await c.until(() => !c.button("Approve"), "decided");
  c.doc.querySelector('button[aria-label="Close dialog"]').click();
  await c.until(() => !c.doc.querySelector("[role=dialog]"), "closed");
  await c.until(() => c.rows() === 1, "one still awaiting");
  // Approved Receipts lists it, with nothing to allocate there: allocation is on its own page.
  await c.tab("Approved Receipts");
  await c.until(() => c.rows() === 1 && c.doc.body.textContent.includes(receiptId), "approved receipt listed");
  assert.ok(!c.button("Allocate"));
  assert.match(c.doc.body.textContent, /Verified receipts awaiting application against dues/);
  [...c.doc.querySelectorAll(".table-link")].find((b) => b.textContent === receiptId).click();
  await c.until(() => c.doc.querySelector("[role=dialog]"), "approved receipt detail");
  assert.ok(!c.button("Allocate") && !c.button("Approve"));
  c.doc.querySelector('button[aria-label="Close dialog"]').click();
  await c.until(() => !c.doc.querySelector("[role=dialog]"), "closed");

  // ---- Maker: sees the approved receipt, but no way to allocate it.
  const m2 = await openApp({ username: "maker", role: "maker" });
  await m2.until(() => m2.workflowTabs().length, "maker tabs");
  await m2.tab("Approved Receipts");
  await m2.until(() => m2.rows() === 1 && m2.doc.body.textContent.includes(receiptId), "approved row");
  assert.ok(!m2.button("Allocate"));
  assert.match(m2.doc.body.textContent, /Verified receipts awaiting application against dues/);
  [...m2.doc.querySelectorAll(".table-link")].find((b) => b.textContent === receiptId).click();
  await m2.until(() => m2.doc.querySelector("[role=dialog]"), "maker opens it");
  assert.ok(!m2.button("Allocate") && !m2.button("Approve"));
  m2.doc.querySelector('button[aria-label="Close dialog"]').click();
  await m2.until(() => !m2.doc.querySelector("[role=dialog]"), "closed");
  assert.equal(m2.commands.length, 0);

  // ---- Checker allocates it on Allocations, the prototype's waterfall.
  const receiptAmount = state.receipts.find((r) => r.id === receiptId).amount;
  const allocF2 = Math.min(1000, receiptAmount),
    allocF3 = Math.min(5000, Math.round((receiptAmount - allocF2) * 100) / 100);
  await c.nav("Allocations");
  await c.until(() => raTabs().length === 2 && c.select("Company Code")?.value === "1000", "company code from the receipts");
  await c.until(() => raTabs()[0].textContent === "To Be Allocated 1", "one to be allocated");
  assert.match(c.doc.querySelector(".ra-kpis").textContent, /Total Receipts1/);
  // Nothing falls due by today: the receipt cannot be picked yet, and says why.
  const rowAllocate = () => c.doc.querySelector(".rc-row-action");
  await c.until(() => /No dues till Key Date/.test(c.doc.body.textContent) && rowAllocate()?.disabled, "blocked until a due falls");
  // Key Date 30-11-2026: the dues up to it are read from SAP and the receipt can be allocated.
  c.type("Key Date", "2026-11-30");
  await c.until(() => rowAllocate() && !rowAllocate().disabled, "eligible");
  assert.deepEqual(Object.fromEntries(bookCalls.at(-1)), { companyCode: "1000", keyDate: "2026-11-30" });
  // Allocate previews the waterfall: interest first, then the final repayment; Cancel saves nothing.
  rowAllocate().click();
  const dialog = () => c.doc.querySelector("[role=dialog]");
  await c.until(() => /Confirm Receipt Allocation/.test(dialog()?.textContent || ""), "confirm");
  const previewRows = () => [...dialog().querySelectorAll(".ra-group tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
  assert.deepEqual(
    // Sanction, Disb, Flow, Allocation, Status (Previously allocated sits before Allocation).
    previewRows().map((r) => [r[0], r[1], r[3], r[6], r[8]]),
    [
      ["100352", "70000008", "Interest Due", num(allocF2), allocF2 === 1000 ? "Full" : "Partial"],
      ...(allocF3 > 0 ? [["100352", "70000008", "Final Repayment", num(allocF3), allocF3 === 5000 ? "Full" : "Partial"]] : []),
    ],
  );
  assert.match(dialog().querySelector(".ra-cards").textContent, new RegExp(`Allocation Amount${num(allocF2 + allocF3).replace(/[.]/g, "\\.")}`));
  c.button("Cancel").click();
  await c.until(() => !dialog() && /Allocation cancelled — no changes were saved/.test(c.doc.body.textContent), "cancelled");
  assert.equal(c.commands.length, 1); // the approval only
  // Several at once: select every eligible receipt, Allocate selected.
  c.button("Select all eligible (1)").click();
  await c.until(() => c.button("Allocate selected (1)") && !c.button("Allocate selected (1)").disabled, "selected");
  c.button("Allocate selected (1)").click();
  await c.until(() => /Confirm Receipt Allocation/.test(dialog()?.textContent || ""), "confirm again");
  // SAP refusing: its error in the dialog, nothing posted.
  sapFails = true;
  c.button("Confirm Allocation").click();
  await c.until(() => /Unspecified provider error/.test(dialog()?.textContent || ""), "SAP's error shown");
  sapFails = false;
  assert.equal(state.receipts.find((r) => r.id === receiptId).status, "Approved");
  // Confirm, twice quickly: posted once, and the result says what.
  const confirmButton = c.button("Confirm Allocation");
  confirmButton.click();
  confirmButton.click();
  await c.until(() => /Allocation Posted/.test(dialog()?.textContent || ""), "posted");
  const posts = c.commands.filter((x) => x.action === "allocationPost");
  assert.equal(posts.length, 2); // SAP's refusal, then the post
  assert.deepEqual(posts[1].payload, { companyCode: "1000", keyDate: "2026-11-30", groups: [{ sanctionNo: "100352", disbursementNo: "70000008" }] });
  assert.match(dialog().textContent, /1 of 1 run posted/);
  assert.match(dialog().querySelector(".ra-cards").textContent, new RegExp(`Allocation Amount${num(allocF2 + allocF3).replace(/[.]/g, "\\.")}`));
  c.button("Done").click();
  await c.until(() => !dialog(), "result closed");
  assert.equal(state.receipts.find((r) => r.id === receiptId).status, "Allocated");
  await c.until(() => /Nothing left to allocate for these criteria/.test(c.doc.body.textContent), "nothing left to allocate");
  assert.equal(c.commands.length, 3); // the approval, SAP's refusal and the post

  // ---- The maker sees the same allocation, read-only.
  m2.doc.querySelector('button[aria-label="Refresh workspace"]').click();
  await m2.tab("Allocated");
  await m2.until(() => m2.rows() === 1 && m2.doc.body.textContent.includes(receiptId), "completed");
  // Who allocated it has its own column.
  const allocatedByCol = [...m2.doc.querySelectorAll(".panel table th")].findIndex((th) => th.textContent.trim() === "Allocated by");
  assert.ok(allocatedByCol >= 0, "Allocated by column");
  assert.equal(m2.doc.querySelector(".panel table tbody tr").children[allocatedByCol].textContent, "checker");
  // The maker's tab is its one list, as before: none of the checker's allocation view.
  assert.equal(m2.doc.querySelectorAll(".rc-workflow .panel").length, 1);
  assert.doesNotMatch(m2.doc.body.textContent, /Selection Criteria|To Be Allocated/);
  assert.ok(!m2.button("Refresh") && !m2.button("Allocate"));
  // The checker's page, typed into the address bar by a maker, shows nothing of it.
  m2.dom.window.location.hash = "allocations";
  await m2.until(() => /This page is for checkers/.test(m2.doc.body.textContent), "maker refused");
  assert.doesNotMatch(m2.doc.body.textContent, /Selection Criteria|To Be Allocated/);
  assert.equal(m2.commands.length, 0);

  // ---- The checker's Allocated tab: the dues the receipt paid, read-only.
  raTabs()[1].click();
  const allocatedPanel = () => [...c.doc.querySelectorAll(".rc-workflow .panel")].find((x) => x.querySelector("h3")?.textContent === "Allocated");
  const lines = allocF3 > 0 ? 2 : 1;
  await c.until(() => allocatedPanel() && allocatedPanel().querySelectorAll("tbody tr").length === lines, "checker sees it");
  const head = [...allocatedPanel().querySelectorAll("thead th")].map((th) => th.textContent);
  const cells = [...allocatedPanel().querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("td")].map((td) => td.textContent));
  const col = (label) => head.findIndex((h) => h.startsWith(label));
  assert.deepEqual(
    cells.map((r) => [r[col("Customer Number")], r[col("Customer Name")], r[col("Sanction Number")], r[col("Disb No")], r[col("Flow Type")], r[col("Receipt ID")], r[col("Allocated Amount")], r[col("Entered By")]]),
    [
      ["700000121", "Acme Infra Limited", "100352", "70000008", "1200 - Interest Due", receiptId, num(allocF2), "checker"],
      ...(allocF3 > 0 ? [["700000121", "Acme Infra Limited", "100352", "70000008", "1120 - Final Repayment", receiptId, num(allocF3), "checker"]] : []),
    ],
  );
  // The receipt's own history, and one allocation's detail.
  [...allocatedPanel().querySelectorAll("tbody button.text-button")].find((x) => x.textContent === receiptId).click();
  await c.until(() => /Allocation History for Receipt/.test(dialog()?.textContent || ""), "history");
  assert.match(dialog().textContent, new RegExp(`${lines} allocation\\(s\\)`));
  c.doc.querySelector('button[aria-label="Close dialog"]').click();
  await c.until(() => !dialog(), "history closed");
  allocatedPanel().querySelector(".table-link").click();
  await c.until(() => /Allocation Detail/.test(dialog()?.textContent || ""), "detail");
  assert.match(dialog().textContent, /Flow Type1200 - Interest Due/);
  c.doc.querySelector('button[aria-label="Close dialog"]').click();
  await c.until(() => !dialog(), "detail closed");
  // No approval on an allocation: no decision actions anywhere on the tab, and viewing sends nothing.
  assert.ok(!c.button("Approve") && !c.button("Reject"));
  assert.equal(c.commands.length, 3);

  // The error state: the workspace cannot be read, then Retry reads it.
  stateFails = true;
  c.button("Refresh").click();
  await c.until(() => /The receipts could not be loaded/.test(c.doc.body.textContent), "error state");
  stateFails = false;
  c.button("Retry").click();
  await c.until(() => raTabs().length === 2, "recovered");
});

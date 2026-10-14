import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, snapshot, today } from "../server/services/index.mjs";
import { num } from "../src/utils/format.js";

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
/* SAP's dues of November 2026 (T008) for the checker's allocation: deal 70000008's interest
   and final repayment. An allocation changes them, and the receipt, as SAP would. */
const flowKey = (seq, flowType) => ({ Zbukrs: "1000", Zcustomer: "0700000121", Zranl: "", ZdisburseRfha: "70000008", ZpayDate: "2026-11-30", Zsno: "0", ZcDate: "2026-10-14", ZcTime: "09:00:00", ZtransFlow: seq, Zflow: flowType });
const flows = [
  { id: "F2", key: flowKey("2", "1200"), sequence: "2", flowType: "1200", flowName: "Interest Due", flowDate: "2026-11-30", dueDate: "2026-11-30", amount: 1000, lastAllocated: 0, lastReceiptNo: "", remaining: 1000, status: "Open", eligible: true },
  { id: "F3", key: flowKey("3", "1120"), sequence: "3", flowType: "1120", flowName: "Final Repayment", flowDate: "2026-11-30", dueDate: "2026-11-30", amount: 5000, lastAllocated: 0, lastReceiptNo: "", remaining: 5000, status: "Open", eligible: true },
];
const linkedTo = (disbursement) => !disbursement || disbursement === "70000008";
const duesOf = (month, disbursement) => {
  if (month !== "2026-11" || !linkedTo(disbursement)) return [];
  const total = flows.reduce((a, f) => a + f.amount, 0),
    left = flows.reduce((a, f) => a + f.remaining, 0);
  return left ? [{ id: "1000|700000121|70000008|2026-11-30", companyCode: "1000", customer: "700000121", customerName: "Acme Infra Limited", deal: "70000008", dueDate: "2026-11-30", sanctionNo: "100352", sanctionName: "", totalAmount: total, remaining: left, status: left < total ? "Partially allocated" : "Open", flows: flows.map((f) => ({ ...f })) }] : [];
};
const duesCalls = [];
// Set to make SAP refuse the next allocation, as DS4 does today.
let sapFails = false;
function allocateInSap(user, b) {
  if (sapFails) throw new Error("SAP did not save the allocation: Unspecified provider error");
  const f = flows.find((x) => x.key.ZtransFlow === b.flow.ZtransFlow);
  const r = state.receipts.find((x) => x.id === b.receiptId);
  const amount = Number(b.amount);
  f.remaining = Math.round((f.remaining - amount) * 100) / 100;
  Object.assign(f, { lastAllocated: amount, lastReceiptNo: r.id, status: f.remaining ? "Partially allocated" : "Fully allocated" });
  r.remaining = Math.round(((r.remaining ?? r.amount) - amount) * 100) / 100;
  r.unallocated = r.remaining;
  r.allocations = [...(r.allocations || []), { type: f.flowName, flowType: f.flowType, reference: `70000008 / ${f.sequence}`, dueDate: f.dueDate, amount, remaining: f.remaining, date: today(), by: user.username }];
  if (!r.remaining) Object.assign(r, { status: "Allocated", allocatedBy: user.username, allocatedOn: today() });
  return { message: `Allocated ${amount.toFixed(2)} from receipt ${r.id}.` };
}
const drawdown = { id: "DRW-1", companyCode: "1000", srNo: "10000035", businessPartner: "0700000121", sanctionNo: "100352", status: "Approved", proposalId: "P2026-001", amount: 1000000 };

async function openApp(user) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#collections",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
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
    if (url.startsWith("/api/sap/allocation-dues?")) {
      const q = new URLSearchParams(url.split("?")[1]);
      duesCalls.push([...q]);
      const records = duesOf(q.get("month"), q.get("disbursement"));
      // Nothing due in the month: the next month that has dues for the same filters.
      const nextDueMonths = !records.length && linkedTo(q.get("disbursement")) && q.get("month") < "2026-11" && flows.some((f) => f.remaining) ? ["2026-11"] : [];
      return ok({ records, nextDueMonths });
    }
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      commands.push(b);
      try {
        const done = command(state, user, b.action, b.payload);
        return ok({ ok: true, ...done, ...(b.action === "flowAllocate" && allocateInSap(user, b.payload)) });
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
  // Its three tabs; it lands on the filters, with nothing read from SAP's dues until applied.
  await c.nav("Allocations");
  await c.until(() => c.workflowTabs().length, "allocations tabs");
  assert.deepEqual(c.workflowTabs().map((b) => b.textContent), ["Allocate Dues", "Receipts to be Allocated", "Receipts Allocated"]);
  await c.until(() => c.input("Month") && c.button("Apply Filters"), "filters on landing");
  assert.deepEqual(["Disbursement No.", "Customer No.", "Sanction No.", "Receipt No."].map((l) => c.select(l).value), ["", "", "", ""]);
  assert.equal(c.input("Month").value, "");
  assert.match(c.doc.body.textContent, /Select a month and Apply Filters/);
  assert.equal(duesCalls.length, 0);
  await c.tab("Receipts to be Allocated");
  await c.until(() => /No receipts awaiting allocation/.test(c.doc.body.textContent), "unallocated empty");
  await c.tab("Receipts Allocated");
  await c.until(() => /No allocated receipts yet/.test(c.doc.body.textContent), "history empty");
  assert.match(c.doc.body.textContent, /No allocation lines yet/);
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
  assert.match(c.doc.body.textContent, /allocate them under Allocations → Receipts to be Allocated/);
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
  assert.match(m2.doc.body.textContent, /Approved by the checker, who allocates them/);
  [...m2.doc.querySelectorAll(".table-link")].find((b) => b.textContent === receiptId).click();
  await m2.until(() => m2.doc.querySelector("[role=dialog]"), "maker opens it");
  assert.ok(!m2.button("Allocate") && !m2.button("Approve"));
  m2.doc.querySelector('button[aria-label="Close dialog"]').click();
  await m2.until(() => !m2.doc.querySelector("[role=dialog]"), "closed");
  assert.equal(m2.commands.length, 0);

  // ---- Checker allocates it on Allocations, which lands on the filters, against a due's flows.
  const receiptAmount = state.receipts.find((r) => r.id === receiptId).amount;
  await c.nav("Allocations");
  await c.tab("Receipts to be Allocated");
  await c.until(() => c.doc.body.textContent.includes(receiptId) && c.button("Allocate"), "receipt to be allocated");
  assert.ok([...c.doc.querySelectorAll("thead th")].some((th) => th.textContent === "Remaining (₹)"));
  await c.tab("Allocate Dues");
  await c.until(() => c.input("Month") && c.doc.body.textContent.includes("Allocate dues"), "filters");
  // The filters are dropdowns of what SAP holds: the disbursements with a TRM deal, each with its sanction.
  const pickFrom = c.doc.querySelector('select[aria-label="Disbursement No."]');
  assert.deepEqual([...pickFrom.options].map((o) => [o.value, o.textContent]), [["", "All disbursements"], ["70000008", "70000008 · Sanction 100352 · ₹ 10,00,000.00"]]);
  assert.deepEqual([...c.select("Customer No.").options].map((o) => o.value), ["", "700000121"]);
  // The month and year are required.
  c.button("Apply Filters").click();
  await c.until(() => /Select the month and year to fetch the dues for/.test(c.doc.body.textContent), "month required");
  assert.equal(duesCalls.length, 0);
  // The Disbursement No. is the link: choosing it fills its sanction and customer.
  await c.choose_("Disbursement No.", "70000008");
  assert.deepEqual(["Disbursement No.", "Customer No.", "Sanction No."].map((l) => c.select(l).value), ["70000008", "700000121", "100352"]);
  // The receipts that fit it; choosing one keeps the link (T007 DisbursementNo 70000008).
  assert.deepEqual([...c.select("Receipt No.").options].map((o) => o.value), ["", receiptId]);
  await c.choose_("Receipt No.", receiptId);
  assert.deepEqual(["Disbursement No.", "Customer No.", "Sanction No."].map((l) => c.select(l).value), ["70000008", "700000121", "100352"]);
  // A month with nothing due: the next month that has is offered, one click away.
  c.type("Month", "2026-10");
  await c.pause();
  c.button("Apply Filters").click();
  const nextMonth = () => [...c.doc.querySelectorAll(".rc-next-dates button")].find((x) => /Nov/.test(x.textContent) && /2026/.test(x.textContent));
  await c.until(nextMonth, "next month offered");
  assert.match(c.doc.body.textContent, /Nothing falls due in Oct.* 2026 for these filters\. Dues fall in:/);
  nextMonth().click();
  await c.until(() => c.doc.querySelector(".panel tbody .table-link"), "dues listed");
  assert.equal(c.input("Month").value, "2026-11");
  assert.deepEqual(Object.fromEntries(duesCalls.at(-1)), { month: "2026-11", customer: "700000121", sanction: "100352", disbursement: "70000008" });
  const duesPanel = () => [...c.doc.querySelectorAll(".panel")].find((p) => p.querySelector("h3")?.textContent === "Dues");
  const dueHead = [...duesPanel().querySelectorAll("thead th")].map((th) => th.textContent);
  assert.deepEqual(dueHead, ["Customer No. · Name", "Sanction No. · Name", "Disbursement No.", "Due Date", "Total Due (₹)", "Remaining (₹)", "Status"]);
  // Selecting the due slides its flows in from the right.
  duesPanel().querySelector(".table-link").click();
  await c.until(() => c.doc.querySelector(".rc-drawer"), "flows panel");
  const drawer = () => c.doc.querySelector(".rc-drawer");
  assert.equal(drawer().querySelectorAll("form.rc-flow").length, 2);
  // The receipt to allocate from: the customer's only approved receipt with an amount left, chosen already.
  const receiptPick = drawer().querySelector('select[aria-label="Receipt"]');
  assert.deepEqual([receiptPick.value, receiptPick.options.length], [receiptId, 2]);
  const allocateFlow = (seq) => [...drawer().querySelectorAll("form.rc-flow")].find((f) => f.querySelector(`input[aria-label="Amount for flow ${seq}"]`)).querySelector("button[type=submit]");
  // More than remains of the flow: said, with the maximum, and nothing sent.
  c.type("Amount for flow 2", "1000.01");
  allocateFlow("2").click();
  await c.until(() => /at most 1,000\.00/.test(drawer().textContent), "flow maximum");
  c.type("Amount for flow 2", "1.234");
  await c.until(() => /at most two decimals/.test(drawer().textContent), "decimals");
  assert.equal(c.commands.length, 1);
  // A partial allocation; a double click sends it once.
  c.type("Amount for flow 2", "2");
  await c.pause();
  allocateFlow("2").click();
  allocateFlow("2").click();
  await c.until(() => c.commands.length >= 2 && /Partially allocated/.test(drawer()?.textContent || ""), "partly allocated");
  const allocations = c.commands.filter((x) => x.action === "flowAllocate");
  assert.equal(allocations.length, 1);
  assert.deepEqual([allocations[0].payload.receiptId, allocations[0].payload.flow.ZtransFlow, allocations[0].payload.amount], [receiptId, "2", "2"]);
  assert.match(drawer().textContent, /Remaining \(₹\)998\.00/);
  // The next allocation is limited by what remains of the receipt.
  const left = receiptAmount - 2;
  c.type("Amount for flow 3", (left + 0.01).toFixed(2));
  allocateFlow("3").click();
  await c.until(() => new RegExp(`receipt: at most ${num(left).replace(/[.]/g, "\\.")}`).test(drawer().textContent), "receipt maximum");
  // SAP refusing the write: its error, no success, nothing changed.
  sapFails = true;
  c.type("Amount for flow 3", "1");
  await c.pause();
  allocateFlow("3").click();
  await c.until(() => /Unspecified provider error/.test(drawer().textContent), "SAP's error shown");
  sapFails = false;
  assert.equal(state.receipts.find((r) => r.id === receiptId).allocations.length, 1);
  // What remains of the receipt, exactly: the receipt is fully allocated.
  c.type("Amount for flow 3", left.toFixed(2));
  await c.pause();
  allocateFlow("3").click();
  await c.until(() => state.receipts.find((r) => r.id === receiptId).status === "Allocated", "allocated");
  assert.equal(state.receipts.find((r) => r.id === receiptId).allocations.length, 2);
  // Nothing left of it: the panel has no receipt to allocate from, and none awaits allocation.
  await c.until(() => (drawer()?.textContent || "").includes("No approved receipt with an amount left is linked to this due (customer 700000121, sanction 100352, disbursement 70000008)"), "receipt used up");
  await c.tab("Receipts to be Allocated");
  await c.until(() => /No receipts awaiting allocation/.test(c.doc.body.textContent), "nothing left to allocate");
  assert.equal(c.commands.length, 4); // the approval, the partial, SAP's refusal and the rest

  // ---- The maker sees the same allocation, read-only.
  m2.doc.querySelector('button[aria-label="Refresh workspace"]').click();
  await m2.tab("Allocated");
  await m2.until(() => m2.rows() === 1 && m2.doc.body.textContent.includes(receiptId), "completed");
  assert.match(m2.doc.body.textContent, /by checker/);
  // The maker's tab is its one list, as before: none of the checker's allocation view.
  assert.equal(m2.doc.querySelectorAll(".rc-workflow .panel").length, 1);
  assert.doesNotMatch(m2.doc.body.textContent, /Allocation details|Apply Filters/);
  assert.ok(!m2.button("Refresh") && !m2.button("Allocate"));
  // The checker's page, typed into the address bar by a maker, shows nothing of it.
  m2.dom.window.location.hash = "allocations";
  await m2.until(() => /This page is for checkers/.test(m2.doc.body.textContent), "maker refused");
  assert.doesNotMatch(m2.doc.body.textContent, /Allocation details|Apply Filters/);
  assert.equal(m2.commands.length, 0);

  // ---- The checker's Receipts Allocated (the history): the allocated receipt and its flows, read-only.
  const panels = () => [...c.doc.querySelectorAll(".rc-workflow .panel")];
  const bodyRows = (panel) => [...panel.querySelectorAll("tbody tr")];
  await c.tab("Receipts Allocated");
  await c.until(() => panels().length === 2 && bodyRows(panels()[0]).length === 1, "checker sees it");
  const [summary, details] = panels();
  const cells = [...bodyRows(summary)[0].querySelectorAll("td")].map((td) => td.textContent);
  const head = [...summary.querySelectorAll("thead th")].map((th) => th.textContent);
  const at = (label) => cells[head.findIndex((h) => h.startsWith(label))];
  assert.equal(at("Receipt"), receiptId);
  assert.equal(at("Customer · Company Code"), "Acme Infra Limited0700000121 · Company Code 1000");
  assert.equal(at("Sanction · Disbursement"), "100352Disbursement 70000008");
  assert.equal(at("Receipt Amount"), cells[head.indexOf("Allocated (₹)")]); // wholly allocated
  assert.match(at("Remaining"), /^0(\.00)?$/);
  assert.match(at("Allocation Date"), /by checker/);
  assert.equal(at("Status"), "Allocated");
  assert.ok(!head.includes("Accounting Entries"));
  // One line per flow it was allocated to.
  const lineCells = bodyRows(details).map((tr) => [...tr.querySelectorAll("td")].slice(0, 4).map((td) => td.textContent));
  assert.deepEqual(lineCells, [
    [receiptId, "100352", "Interest Due", "70000008 / 2"],
    [receiptId, "100352", "Final Repayment", "70000008 / 3"],
  ]);
  // No approval on an allocation: no decision or allocation actions anywhere on the tab.
  assert.ok(!c.button("Approve") && !c.button("Reject") && !c.button("Allocate"));
  assert.equal(c.commands.length, 4); // viewing sends nothing

  // The error state: the workspace cannot be read, then Retry reads it.
  stateFails = true;
  c.button("Refresh").click();
  await c.until(() => /The allocations could not be loaded/.test(c.doc.body.textContent), "error state");
  stateFails = false;
  c.button("Retry").click();
  await c.until(() => panels().length === 2 && c.doc.body.textContent.includes(receiptId), "recovered");
});

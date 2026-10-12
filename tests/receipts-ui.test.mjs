import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/db/seed.mjs";
import { command, snapshot, today } from "../server/services/index.mjs";

/*
 * The receipt workflow on Collections & invoicing, in an in-memory DOM: the maker's three
 * tabs and the checker's three, the dependent dropdowns with their fixed code lists,
 * several receipts submitted at once, the checker's review and approval of those same
 * records, and the maker's allocation of an approved one. One shared workspace stands in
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
  state.requests.push({ id: "DRW-1", type: "Drawdown", proposalId: p.id, status: "Approved", amount: 1000000, createdBy: "maker", sapSrNo: "10000035" });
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
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "1000", name: "NIIF IFL" }, { code: "9990", name: "Other Co" }] });
    if (url === "/api/sap/business-partners")
      return ok({ records: [{ partner: "0700000121", name: "Acme Infra Limited", category: "2", customerType: "Organization" }, { partner: "0700000777", name: "No Sanction Ltd", category: "2", customerType: "Organization" }] });
    if (url === "/api/sanctions") return ok({ records: [sanction] });
    if (url === "/api/sap/drawdowns") return ok({ records: [drawdown] });
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      commands.push(b);
      try {
        return ok({ ok: true, ...command(state, user, b.action, b.payload) });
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
  return { dom, doc, commands, pause, until, workflowTabs, trigger, input, cellOf, options, choose, type, button, tab, rows };
}

/* The grid's "N rows • M marked", beside "Create Receipts". */
const pill = (app) => app.doc.querySelector(".rc-pill")?.textContent;

test("the maker creates and submits two receipts; the checker approves one; the maker allocates it", async () => {
  // ---- Maker: three tabs; the Create Receipts grid and Existing Receipts; one submission of two rows.
  const m = await openApp({ username: "maker", role: "maker" });
  await m.until(() => m.workflowTabs().length, "workflow tabs");
  assert.deepEqual(m.workflowTabs().map((b) => b.textContent), ["Create Receipt", "Approved Receipts", "Completed Allocations"]);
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
  // Amounts in crores on request.
  m.button("Crores").click();
  await m.until(() => /Amount \(₹ Cr\)/.test(m.doc.body.textContent), "crores");
  assert.deepEqual(state.receipts.filter((r) => ["utr-one", "UTR-TWO"].includes(r.utrNo)).map((r) => r.status), ["Pending", "Pending"]);
  // Nothing to allocate yet.
  await m.tab("Approved Receipts");
  assert.match(m.doc.body.textContent, /No approved receipts available for allocation/);
  await m.tab("Completed Allocations");
  assert.match(m.doc.body.textContent, /No completed allocations found/);

  // ---- Checker: three tabs; the maker's two receipts await; review one and approve it.
  const c = await openApp({ username: "checker", role: "checker" });
  await c.until(() => c.workflowTabs().length, "checker tabs");
  assert.deepEqual(c.workflowTabs().map((b) => b.textContent), ["Receipt Approval", "Approved Receipts", "Completed Allocations"]);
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
  assert.ok(!c.button("Allocate"));
  c.button("Approve").click();
  await c.until(() => c.commands.length === 1, "approve sent");
  assert.deepEqual([c.commands[0].action, c.commands[0].payload.id], ["receiptApprove", receiptId]);
  await c.until(() => !c.button("Approve"), "decided");
  c.doc.querySelector('button[aria-label="Close dialog"]').click();
  await c.until(() => !c.doc.querySelector("[role=dialog]"), "closed");
  await c.until(() => c.rows() === 1, "one still awaiting");
  await c.tab("Approved Receipts");
  await c.until(() => c.rows() === 1 && c.doc.body.textContent.includes(receiptId), "approved receipt listed");
  // The checker sees it but does not allocate it.
  assert.ok(![...c.doc.querySelectorAll("button")].some((b) => b.textContent.trim() === "Allocate"));

  // ---- Maker again: the approved receipt can be allocated, in one step.
  const m2 = await openApp({ username: "maker", role: "maker" });
  await m2.until(() => m2.workflowTabs().length, "maker tabs");
  await m2.tab("Approved Receipts");
  await m2.until(() => m2.rows() === 1 && m2.doc.body.textContent.includes(receiptId), "approved row");
  m2.button("Allocate").click();
  await m2.until(() => m2.doc.querySelector("[role=dialog]"), "allocate form");
  [...m2.doc.querySelectorAll(".modal-foot button")].find((b) => b.textContent === "Allocate").click();
  await m2.until(() => m2.commands.length === 1, "allocate sent");
  assert.deepEqual([m2.commands[0].action, m2.commands[0].payload.id, m2.commands[0].payload.principal], ["receiptAllocate", receiptId, true]);
  await m2.until(() => /No approved receipts available for allocation/.test(m2.doc.body.textContent), "left the approved list");
  await m2.tab("Completed Allocations");
  await m2.until(() => m2.rows() === 1 && m2.doc.body.textContent.includes(receiptId), "completed");
  assert.match(m2.doc.body.textContent, /Allocated/);
  assert.equal(state.receipts.find((r) => r.id === receiptId).status, "Allocated");

  // ---- The checker sees the same completed allocation, with no approve or reject on it.
  await c.tab("Completed Allocations");
  await c.until(() => c.doc.body.textContent.includes(receiptId) && c.rows() === 1, "checker sees it");
  const link = [...c.doc.querySelectorAll(".table-link")].find((b) => b.textContent === receiptId);
  link.click();
  await c.until(() => c.doc.querySelector("[role=dialog]"), "allocation detail");
  assert.ok(!c.button("Approve") && !c.button("Reject") && !c.button("Allocate"));
});

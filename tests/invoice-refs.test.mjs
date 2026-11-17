import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot } from "../server/services/index.mjs";
import { disbursementInfo, reportSummary, sanctionInfo } from "../src/pages/collections/invoiceRefs.js";

/*
 * The Invoicing screen's hotspots (human, 2026-10-15): a row's Sanction No and
 * Disbursement No open a popup with that sanction's or drawdown's basic details, from the
 * sanctions and drawdowns LAS reads from SAP, and what the report holds for it.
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

/* The workspace as SAP gives it: sanction 100049 in 9990 with two drawdowns, one approved
   (deal 70000010), one pending. */
function workspace() {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-001");
  Object.assign(p, {
    companyCode: "9990",
    partner: "0700000461",
    partnerDesc: "UTI Mutual Fund House",
    sanctionNo: "100049",
    sanction: 500000,
    currency: "INR",
    loanType: "LAS",
    startDate: "2026-10-01",
    endDate: "2027-09-30",
    tenure: 12,
    stage: 80,
    approvedOn: "2026-10-02",
    collateralValue: 900000,
    ltvPercent: 50,
    maxLoanAmount: 450000,
  });
  const terms = { startDate: "2026-10-14", endDate: "2027-04-14", productType: "23A", interestCategory: "Fixed", rate: 3, frequency: "Monthly", interestCalc: "ACT/365", monthEnd: "No" };
  s.requests.push(
    { id: "9990/10000061", type: "Drawdown", proposalId: p.id, amount: 100000, status: "Approved", sapSrNo: "10000061", sapInstrument: { number: "70000010", companyCode: "9990" }, terms, fees: [], createdAt: "2026-10-14", createdBy: "MAKER" },
    { id: "9990/10000070", type: "Drawdown", proposalId: p.id, amount: 25000, status: "Pending", sapSrNo: "10000070", terms, fees: [], createdAt: "2026-10-15", createdBy: "MAKER" },
  );
  return s;
}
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
  row({ id: "b", dueDate: "2026-12-14", amount: 13.5 }),
  row({ id: "c", dueDate: "2026-10-14", amount: 10, invoiced: true, postingStatus: "2" }),
  // A deal LAS holds no drawdown for, on a sanction LAS holds no application for.
  row({ id: "d", sanctionNo: "100777", disbursementNo: "70000020", drawdownNo: "", customer: "700000999", customerName: "Other Ltd", amount: 5 }),
];

test("the report's rows of a sanction or deal: flows, amount, what is left to invoice and when", () => {
  assert.deepEqual(reportSummary(ROWS.slice(0, 3)), { flows: 3, amount: 36.24, toBeInvoiced: 2, toBeInvoicedAmount: 26.24, invoiced: 1, nextDue: "2026-11-14" });
  assert.deepEqual(reportSummary([]), { flows: 0, amount: 0, toBeInvoiced: 0, toBeInvoicedAmount: 0, invoiced: 0, nextDue: "" });
});

test("a Sanction No: LAS's sanction with that number in the row's company code, its drawdowns, and its rows in the report", () => {
  const data = snapshot(workspace());
  const i = sanctionInfo(data, ROWS[0], ROWS);
  assert.equal(i.proposal.id, "P2026-001");
  assert.deepEqual([i.sanctionNo, i.companyCode, i.customer, i.customerName], ["100049", "9990", "700000461", "UTI Mutual Fund House"]);
  assert.deepEqual([i.drawdowns, i.approvedDrawdowns, i.drawn, i.deals], [2, 1, 100000, ["70000010"]]);
  assert.deepEqual([i.report.flows, i.report.toBeInvoiced, i.report.invoiced], [3, 2, 1]);
  // Leading zeros do not matter; another company code's sanction is not this one.
  assert.equal(sanctionInfo(data, { ...ROWS[0], sanctionNo: "0000000100049" }, ROWS).proposal?.id, "P2026-001");
  assert.equal(sanctionInfo(data, { ...ROWS[0], companyCode: "1000" }, ROWS).proposal, null);
  // A number LAS has no sanction for: the row's own values, nothing made up.
  const none = sanctionInfo(data, ROWS[3], ROWS);
  assert.deepEqual([none.proposal, none.drawdowns, none.customerName, none.report.flows], [null, 0, "Other Ltd", 1]);
});

test("a Disbursement No: LAS's drawdown holding that TRM deal, its sanction and terms, and its rows in the report", () => {
  const data = snapshot(workspace());
  const i = disbursementInfo(data, ROWS[0], ROWS);
  assert.equal(i.request.id, "9990/10000061");
  assert.deepEqual([i.deal, i.drawdownNo, i.sanctionNo, i.productType, i.productName, i.currency], ["70000010", "10000061", "100049", "23A", "Loan Txn: LAS", "INR"]);
  assert.equal(i.report.flows, 3);
  const none = disbursementInfo(data, ROWS[3], ROWS);
  assert.deepEqual([none.request, none.deal, none.sanctionNo, none.drawdownNo, none.report.flows], [null, "70000020", "100777", "", 1]);
});

test("Invoicing: Sanction No and Disb No are links; each opens its basic details, read-only", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#invoicing",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const writes = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    if (init?.method === "POST" && url !== "/api/me") writes.push(url);
    if (url === "/api/me") return ok({ user: { username: "checker", role: "checker" } });
    if (url === "/api/state") return ok(snapshot(workspace()));
    if (url.startsWith("/api/sap/invoice-report?")) {
      const q = Object.fromEntries(new URL(url, "http://localhost").searchParams);
      return ok({ source: "sap", ...q, rows: ROWS.filter((r) => r.dueDate >= q.dueFrom && r.dueDate <= q.dueTo), documentsError: "" });
    }
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "9990", name: "NIIF Test" }] });
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  const set = (label, value) => {
    const el = doc.querySelector(`input[aria-label="${label}"]`);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const link = (label) => doc.querySelector(`.inv-data table button.table-link[aria-label="${label}"]`);
  const dialog = () => doc.querySelector("[role=dialog]");
  const fields = () => Object.fromEntries([...dialog().querySelectorAll(".details-grid div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]));
  const close = async () => {
    [...dialog().querySelectorAll("button")].find((b) => b.textContent.trim() === "Close").click();
    await until(() => !dialog(), "closed");
  };

  await until(() => doc.querySelector('[role=combobox][aria-label="Company code"]') && !doc.querySelector('[role=combobox][aria-label="Company code"]').disabled, "Invoicing page");
  // Month pickers (human, 2026-11-12): October to December is 01-10-2026 to 31-12-2026.
  set("Due month from", "2026-10");
  set("Due month to", "2026-12");
  doc.querySelector('[role=combobox][aria-label="Company code"]').click();
  await until(() => doc.querySelector(".combo-panel [role=option]"), "company list");
  [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === "9990").click();
  await until(() => link("Sanction 100049 details"), "rows with links");

  // Sanction No: the sanction's basic details, its drawdowns, its rows in the report.
  link("Sanction 100049 details").click();
  await until(() => dialog(), "sanction popup");
  assert.deepEqual([dialog().querySelector(".modal-head h2").textContent, dialog().querySelector(".modal-head p").textContent], ["Sanction 100049", "700000461 – UTI Mutual Fund House"]);
  let f = fields();
  assert.equal(f["Sanction No"], "100049");
  assert.equal(f["Customer"], "700000461 – UTI Mutual Fund House");
  assert.equal(f["Status"], "Approved");
  assert.equal(f["LAS application"], "P2026-001");
  assert.match(f["Sanctioned amount"], /5,00,000/);
  assert.deepEqual([f["Start date"], f["End date"]], ["01-10-2026", "30-09-2027"]);
  assert.deepEqual([f["Drawdowns"], f["Approved"], f["Disbursement Nos"]], ["2", "1", "70000010"]);
  // The To Be Invoiced tab's rows are the report's (the invoiced one is on the other tab, but counted).
  assert.deepEqual([f["Flows in this report"], f["Invoiced"], f["Next due to invoice"]], ["3", "1", "14-11-2026"]);
  // Read-only: Close is its only button.
  assert.deepEqual([...dialog().querySelectorAll(".modal-foot button")].map((b) => b.textContent.trim()), ["Close"]);
  await close();

  // Disb No: the drawdown's basic details and interest terms.
  link("Disbursement 70000010 details").click();
  await until(() => dialog() && /Disbursement 70000010/.test(dialog().textContent), "disbursement popup");
  f = fields();
  assert.deepEqual([f["Disbursement No"], f["Drawdown Request No"], f["Sanction No"], f["Status"]], ["70000010", "10000061", "100049", "Approved"]);
  assert.match(f["Drawdown amount"], /1,00,000/);
  assert.equal(f["Product type"], "23A – Loan Txn: LAS");
  assert.deepEqual([f["Interest rate"], f["Interest frequency"], f["Interest calculation"]], ["3%", "Monthly", "ACT/365"]);
  await close();

  // A deal LAS holds no drawdown for: said so, with what the row carries.
  link("Disbursement 70000020 details").click();
  await until(() => dialog() && /LAS holds no drawdown for Disbursement No 70000020 in company code 9990/.test(dialog().textContent), "unknown deal");
  f = fields();
  assert.deepEqual([f["Sanction No"], f["Customer"]], ["100777", "700000999 – Other Ltd"]);
  assert.equal(f["Status"], undefined);
  await close();
  link("Sanction 100777 details").click();
  await until(() => dialog() && /LAS holds no sanction with Sanction No 100777/.test(dialog().textContent), "unknown sanction");
  await close();

  assert.deepEqual(writes, []);
  dom.window.close();
});

test("Invoicing: blocked flows say why they cannot be picked; an invoiced group's PDFs show in a viewer, with Download", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#invoicing",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const files = [];
  const saved = [];
  const revoked = [];
  dom.window.URL.createObjectURL = (blob) => (files.push(blob), "blob:pdf-" + files.length);
  dom.window.URL.revokeObjectURL = (url) => revoked.push(url);
  dom.window.HTMLAnchorElement.prototype.click = function () {
    saved.push([this.getAttribute("href"), this.getAttribute("download")]);
  };
  const asked = [];
  // SAP blocks the open flows (reason 3); a due and a fee of October are posted: two invoices.
  const posted = { invoiced: true, postingStatus: "2", documents: [{ accountingDocument: "100000123", fiscalYear: "2026" }] };
  const rows = [
    row({ id: "a", blocked: "3" }),
    row({ id: "b", dueDate: "2026-12-14", blocked: "3" }),
    row({ id: "c", dueDate: "2026-10-14", ...posted }),
    row({ id: "e", dueDate: "2026-10-20", kind: "Fee", flowType: "1901", flowName: "Loan: Processing Fees", amount: 2500, interestRate: null, ...posted }),
  ];
  dom.window.fetch = async (url) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    asked.push(url);
    if (url === "/api/me") return ok({ user: { username: "checker", role: "checker" } });
    if (url === "/api/state") return ok(snapshot(workspace()));
    if (url.startsWith("/api/sap/invoice-report?")) return ok({ source: "sap", rows, documentsError: "" });
    if (url.startsWith("/api/sap/customer-details?")) return ok({ source: "sap", partner: "700000461", name: "UTI Mutual Fund House", address: "101", city: "Mumbai", state: "Maharashtra", postalCode: "400051", country: "IN", gstin: "" });
    if (url === "/api/sap/company-codes") return ok({ records: [{ code: "9990", name: "NIIF Test" }] });
    return ok({ records: [] });
  };
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what) {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  const set = (label, value) => {
    const el = doc.querySelector(`input[aria-label="${label}"]`);
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  await until(() => doc.querySelector('[role=combobox][aria-label="Company code"]') && !doc.querySelector('[role=combobox][aria-label="Company code"]').disabled, "page");
  // Month pickers (human, 2026-11-12): October to December is 01-10-2026 to 31-12-2026.
  set("Due month from", "2026-10");
  set("Due month to", "2026-12");
  doc.querySelector('[role=combobox][aria-label="Company code"]').click();
  await until(() => doc.querySelector(".combo-panel [role=option]"), "company list");
  [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === "9990").click();

  // To Be Invoiced: the checkboxes are disabled, and the screen says why.
  await until(() => /2 flows of 2 cannot be selected: SAP blocks them for posting \(block reason 3/.test(doc.body.textContent), "blocked note");
  assert.ok([...doc.querySelectorAll(".inv-data tbody input[type=checkbox]")].every((c) => c.disabled));
  assert.ok([...doc.querySelectorAll("button")].find((b) => /^Approve Finance/.test(b.textContent.trim())).disabled);

  // Invoiced: PDF shows the group's invoices (its dues; the fee alone) in a viewer, with the
  // customer's details from SAP; nothing is downloaded until Download.
  [...doc.querySelectorAll("[role=tab]")].find((b) => /^Invoiced/.test(b.textContent)).click();
  await until(() => doc.querySelector('button[aria-label^="Invoice PDF"]'), "PDF button");
  assert.equal(doc.querySelectorAll('button[aria-label^="Invoice PDF"]').length, 1, "one PDF button per group");
  doc.querySelector('button[aria-label^="Invoice PDF"]').click();
  const viewer = () => doc.querySelector('[role=dialog][aria-label="Invoice"]');
  await until(() => viewer()?.querySelector("iframe.memo-frame"), "PDF viewer");
  assert.ok(asked.some((u) => u === "/api/sap/customer-details?partner=700000461"));
  assert.equal(files.length, 2);
  assert.ok(files.every((f) => f.type === "application/pdf"));
  assert.deepEqual(saved, []);
  assert.equal(viewer().querySelector("iframe").getAttribute("src"), "blob:pdf-1");
  assert.match(viewer().querySelector(".modal-head").textContent, /700000461 – UTI Mutual Fund House · Oct 2026 · Invoice No\. not issued by SAP yet/);
  // jsdom's Blob has no arrayBuffer(): read it as a browser would.
  const read = (blob) =>
    new Promise((resolve) => {
      const reader = new dom.window.FileReader();
      reader.onload = () => resolve(Buffer.from(reader.result).toString("latin1"));
      reader.readAsArrayBuffer(blob);
    });
  const pdf = await read(files[0]);
  assert.match(pdf, /^%PDF-1\.4/);
  for (const v of ["UTI Mutual Fund House", "700000461", "100049", "70000010", "14-10-2026", "Not issued by SAP yet", "Loan: Interest Due"]) assert.ok(pdf.includes(`(${v})`), v);
  assert.ok(!pdf.includes("(Loan: Processing Fees)"), "the fee is its own invoice");
  assert.ok((await read(files[1])).includes("(Loan: Processing Fees)"));
  const button = (text) => [...viewer().querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  button("Download").click();
  assert.deepEqual(saved, [["blob:pdf-1", "Invoice_700000461_2026-10.pdf"]]);
  // The group's other invoice: picked above the frame, downloaded under its own name.
  const picks = [...viewer().querySelectorAll("[role=tab]")];
  assert.deepEqual(
    picks.map((b) => b.textContent),
    ["Dues · Oct 2026", "1901 – Loan: Processing Fees"],
  );
  picks[1].click();
  await until(() => viewer().querySelector("iframe").getAttribute("src") === "blob:pdf-2", "second invoice");
  button("Download").click();
  assert.deepEqual(saved.at(-1), ["blob:pdf-2", "Invoice_700000461_2026-10_1901.pdf"]);
  // Close: the viewer goes, and with it both files.
  button("Close").click();
  await until(() => !viewer(), "viewer closed");
  assert.deepEqual(revoked.sort(), ["blob:pdf-1", "blob:pdf-2"]);
  dom.window.close();
});

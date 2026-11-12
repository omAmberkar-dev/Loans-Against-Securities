import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot, command } from "../server/services/index.mjs";

/*
 * The changes of 2026-10-28, in an in-memory DOM (not a visual check):
 *  - the shared form: a company code list opens on 9990 (only when the API offers it), and
 *    the Sanction Amount follows the computed total until the user types their own;
 *  - the maker's application review: Edit on a pending application, no Approve, and the
 *    success notice naming SAP's number exactly as SAP sent it.
 */
const omitStyles = { name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) };
const bundle = (options) =>
  build({
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl" },
    plugins: [omitStyles],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
    ...options,
  }).then((r) => r.outputFiles[0].text);

const FORM_ENTRY = `
import React from "react";
import { createRoot } from "react-dom/client";
import { Form } from "./src/components/Form.jsx";
const fields = [
  { name: "companyCode", label: "Company code", default: "9990", load: () => Promise.resolve(window.codes) },
  { name: "max", label: "Max loan", type: "amount" },
  { name: "total", label: "Total", compute: (v) => (v.max == null ? null : v.max * 2), format: String, total: true },
  { name: "requested", label: "Sanction Amount", type: "amount", follow: (v) => v.total },
];
window.sent = [];
createRoot(document.getElementById("root")).render(
  <Form fields={fields} onSubmit={(p) => { window.sent.push(p); }} onClose={() => {}} />,
);
`;

function page(url) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url,
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what = "") {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  // Typed as a user types: React reads the native value setter and an input event.
  const type = (input, value) => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  return { dom, doc, pause, until, type };
}

async function formPage(t, codes) {
  const p = page("http://localhost/");
  t.after(() => p.dom.window.close());
  p.dom.window.codes = codes;
  p.dom.window.eval(await bundle({ stdin: { contents: FORM_ENTRY, resolveDir: process.cwd(), loader: "jsx" } }));
  const field = (name) => p.doc.querySelector(`[data-field="${name}"]`);
  await p.until(() => field("requested"), "form drawn");
  return { ...p, field, input: (name) => field(name).querySelector("input") };
}

test("a company code list opens on 9990 when the API offers it, and on nothing when it does not", async (t) => {
  const offered = await formPage(t, [
    { value: "1000", label: "1000 – Other Ltd" },
    { value: "9990", label: "9990 – LAS Ltd" },
  ]);
  await offered.until(() => /9990 – LAS Ltd/.test(offered.field("companyCode").textContent), "9990 picked");

  const absent = await formPage(t, [{ value: "1000", label: "1000 – Other Ltd" }]);
  await absent.until(() => /1000/.test(absent.doc.body.innerHTML) || absent.field("companyCode").textContent.includes("Select"), "list loaded");
  await absent.pause();
  assert.doesNotMatch(absent.field("companyCode").textContent, /9990/);
});

test("the Sanction Amount follows the total until the user types one; cleared, it follows again", async (t) => {
  const f = await formPage(t, [{ value: "9990", label: "9990" }]);
  // The total is shown on the total colour's class.
  assert.ok(f.field("total").classList.contains("is-total"));
  f.type(f.input("max"), "500000");
  await f.until(() => f.input("requested").value === "10,00,000", "amount follows the total");
  // The user's own figure is kept when the total changes.
  f.type(f.input("requested"), "750000");
  f.type(f.input("max"), "600000");
  await f.pause();
  assert.equal(f.input("requested").value, "750000");
  // Cleared: the total again.
  f.type(f.input("requested"), "");
  await f.until(() => f.input("requested").value === "12,00,000", "follows again once cleared");
});

test("maker: Edit opens the whole saved application, saves to the same record, and the notice names its Request Id", async (t) => {
  const { dom, doc, until, type } = page("http://localhost/#proposals");
  t.after(() => dom.window.close());
  const state = seed();
  const user = { username: "maker", role: "maker" };
  const p = state.proposals.find((x) => x.id === "P2026-006");
  assert.equal(p.stage, 10);
  // As SAP holds it: its serial number with ALPHA zeros, one collateral line and one fee.
  const master = [
    { id: "Stock/400106", entitySet: "Stock", securityClass: "400106", productType: "23C", longName: "LAS Test Equity", isin: "INE040A01034", ltvPercent: 50, lendable: true },
  ];
  Object.assign(p, {
    sapSrNo: "0000100047",
    companyCode: "9990",
    partner: "0700000461",
    partnerDesc: "UTI Mutual Fund House",
    penalCharges: 2,
    collateralLines: [{ productType: "23C", entitySet: "Stock", securityClass: "400106", quantity: 100, unitValue: 1000, value: 100000, ltvPercent: 50, maxLoanAmount: 50000 }],
    collateralValue: 100000,
    maxLoanAmount: 50000,
    requested: 40000,
    sanction: 40000,
    fees: [{ srNo: "0000100047", belongsTo: "SANCTION", flowType: "1901", amount: 2500, date: "2026-11-01", posted: false }],
  });
  const requests = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sap/sanction-collateral-types")
      return ok({ records: [{ code: "23C", name: "Collateral: Equity", category: "10" }, { code: "23B", name: "Collateral: Mutual Funds", category: "20" }] });
    if (url === "/api/sap/collateral-master") return ok({ records: master });
    if (url === "/api/sap/fee-flow-types") return ok({ records: [{ code: "1901", name: "Loan: Processing Fees" }] });
    // The line's collateral value is FSDB's price again on an edit (2026-11-03): 1,000 today too.
    if (url.startsWith("/api/fsdb/rates?"))
      return ok({
        rates: [{ isin: "INE040A01034", symbol: "HDFCBANK", name: "HDFC BANK LTD", price: 1000, time: "2026-11-03T06:30:00Z", timeIst: "2026-11-03 12:00:00", valuationDate: "2026-11-03", source: "FSDB" }],
        unavailable: [],
      });
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      requests.push(b);
      // As the server runs it: the collateral master confirmed against SAP first.
      command(state, user, b.action, b.payload, { collateralMaster: master });
      return ok({ ok: true, id: p.id, srNo: p.sapSrNo, message: `Successfully updated — Request Id ${p.sapSrNo}` });
    }
    return ok({ records: [] });
  };
  dom.window.eval(await bundle({ entryPoints: ["src/main.jsx"] }));
  const dialogs = () => [...doc.querySelectorAll("[role=dialog]")];
  const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  // Shown as SAP's own screens show it: no ALPHA zeros.
  const link = () => [...doc.querySelectorAll(".table-link")].find((b) => b.querySelector("b")?.textContent === "100047");
  // The page opens on All (SAP's sanctions, human 2026-11-09); a saved application is on Pending.
  const pendingTab = () => [...doc.querySelectorAll(".tabs button, [role=tab]")].find((b) => b.textContent.trim().startsWith("Pending"));
  await until(pendingTab, "Pending tab");
  pendingTab().click();
  await until(link, "applications list");
  link().click();
  await until(() => dialogs().length === 1, "review dialog");
  const review = dialogs()[0];
  assert.match(review.textContent, /Application 100047/);
  assert.ok(!button(review, "Approve"), "no Approve for the maker, not even disabled");
  assert.ok(!button(review, "Add collateral"), "no Add collateral beside Edit");
  // The collateral's product type with its description.
  assert.match(review.textContent, /23C – Equity/);
  button(review, "Edit").click();
  await until(() => dialogs().some((d) => /Edit application 100047/.test(d.textContent)), "edit form");
  const form = dialogs().find((d) => /Edit application/.test(d.textContent));
  // The whole form, filled in as saved: the key fields read-only, the rest editable.
  const field = (name) => form.querySelector(`[data-field="${name}"]`);
  assert.equal(field("companyCode").querySelector("input").value, "9990");
  assert.ok(field("companyCode").querySelector("input").readOnly);
  assert.equal(field("partner").querySelector("input").value, "700000461 – UTI Mutual Fund House");
  assert.equal(field("requested").querySelector("input").value, "40,000");
  // The Product Type (human, 2026-11-12), required, from config/product-types.json: this one is a
  // Regular credit line (its LAS product, LAS01); the three products are offered.
  const productType = field("loanType").querySelector("[role=combobox]");
  assert.equal(productType.textContent, "Credit Line – Regular (20A)");
  productType.click();
  await until(() => doc.querySelector(".combo-panel [role=option]"), "product types");
  assert.deepEqual(
    [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => [o.dataset.value, o.textContent]),
    [["20C", "Term Loan (20C)"], ["20A", "Credit Line – Regular (20A)"], ["20B", "Credit Line – Tranche Based (20B)"]],
  );
  doc.querySelector(".combo-panel").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !doc.querySelector(".combo-panel"), "product types closed");
  await until(() => form.querySelector('[aria-label="Quantity, line 1"]')?.value === "100", "collateral line filled in");
  // The max loan, once the collateral master has loaded: 100 × 1,000 × 50%.
  await until(() => field("maxLoanAmount").querySelector("input").value === "50,000", "max loan worked out");
  // On the plain surface, without a "₹" before it: the label names the currency.
  assert.ok(!field("maxLoanAmount").classList.contains("is-total"));
  assert.ok(!field("totalQuantity").classList.contains("is-total"));
  const amount = field("requested").querySelector("input");
  type(amount, "45000");
  button(form, "Save changes").click();
  await until(() => requests.length === 1, "edit sent");
  const { action, payload } = requests[0];
  assert.equal(action, "proposalEdit");
  assert.equal(payload.id, p.id);
  assert.equal(payload.requested, 45000);
  assert.equal(payload.loanType, "20A", "its Product Type's SAP code is sent");
  assert.deepEqual(payload.collateralLines, [{ productType: "23C", entitySet: "Stock", securityClass: "400106", quantity: 100, collateralValue: 1000, ltvPercent: 50 }]);
  assert.deepEqual(payload.fees, [{ flowType: "1901", amount: 2500, date: "2026-11-01" }]);
  assert.equal(payload.companyCode, undefined, "the company code is not sent: it cannot change");
  // The compact notice: the outcome and the Request Id, without ALPHA zeros.
  await until(() => doc.querySelector(".toast-number"), "success notice");
  assert.equal(doc.querySelector(".toast-number").textContent, "100047");
  assert.match(doc.querySelector(".toast").textContent, /^Successfully updated — Request Id 100047$/);
  // The same application, edited in place.
  assert.equal(state.proposals.filter((x) => x.id === p.id).length, 1);
  assert.equal(p.requested, 45000);
});


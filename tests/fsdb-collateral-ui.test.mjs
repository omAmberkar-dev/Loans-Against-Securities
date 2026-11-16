import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";

/*
 * The Sanction Maker form's collateral value is FSDB's price (human, 2026-11-03), in an
 * in-memory DOM: filled read-only when a security is picked, emptied at once and filled
 * again when it changes (a late answer for the old security dropped), FSDB's time shown,
 * "Valuation unavailable" with Retry blocking the save, Refresh rates, and an edit valued
 * again on open with the saved value beside it. Only the loan application form is drawn
 * (workflowForms' own fields in the shared Form); the API is a stubbed fetch.
 */
const omitStyles = { name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) };
const ENTRY = `
import React from "react";
import { createRoot } from "react-dom/client";
import { Form } from "./src/components/Form.jsx";
import { workflowForms } from "./src/forms/workflowForms.js";
let modal;
const none = () => null;
const forms = workflowForms({
  customer: none, data: { proposals: [], securities: [], collateral: [] }, drawableSanctions: () => [],
  facilityOptions: () => [], go: none, options: () => [], product: none, security: none, setModal: none, setTab: none,
  form: (title, action, fields, initial = {}, extra = {}) => { modal = { title, action, fields, initial, extra }; },
});
if (window.existing) forms.editProposal(window.existing);
else forms.newProposal();
window.sent = [];
createRoot(document.getElementById("root")).render(
  <Form fields={modal.fields} initial={modal.initial} onSubmit={(p) => { window.sent.push(p); }} onClose={() => {}} />,
);
`;
let bundled;
const bundle = () =>
  (bundled ||= build({
    stdin: { contents: ENTRY, resolveDir: process.cwd(), loader: "jsx" },
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl" },
    plugins: [omitStyles],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text));

const stock = (securityClass, longName, isin) => ({
  id: `Stock/${securityClass}`, entitySet: "Stock", securityClass, productType: "23C", longName, isin, ltvPercent: 50, lendable: true,
});
const MASTER = [
  stock("400106", "HDFC Bank Eq", "INE040A01034"),
  stock("400107", "Reliance Eq", " ine002a01018 "),
  stock("400108", "Untracked Eq", "INE999Z01011"),
  stock("400109", "Unlisted Eq", ""),
];
const rate = (isin, symbol, price, timeIst = "2026-11-03 12:00:00") => ({
  isin, symbol, name: symbol, price, time: "2026-11-03T06:30:00Z", timeIst, valuationDate: timeIst.slice(0, 10), source: "FSDB",
});

async function formPage(t, { existing } = {}) {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  t.after(() => dom.window.close());
  const doc = dom.window.document;
  // FSDB as the server answers it: by ISIN, unless held (answered by release) or down.
  const fsdb = {
    prices: { INE040A01034: rate("INE040A01034", "HDFCBANK", 721.55), INE002A01018: rate("INE002A01018", "RELIANCE", 1294.5) },
    down: false,
    hold: false,
    held: [],
    asked: [],
  };
  const answer = (isins) => ({
    rates: isins.filter((i) => fsdb.prices[i]).map((i) => fsdb.prices[i]),
    unavailable: isins.filter((i) => !fsdb.prices[i]).map((isin) => ({ isin, error: `Valuation unavailable for ${isin}: FSDB does not track this ISIN.` })),
  });
  dom.window.fetch = async (url) => {
    const ok = (data) => ({ ok: true, status: 200, json: async () => data });
    const u = new URL(url, "http://localhost");
    if (u.pathname === "/api/sap/company-codes") return ok({ records: [{ code: "9990", name: "Test Co" }] });
    if (u.pathname === "/api/sap/business-partners") return ok({ records: [{ partner: "0700000461", name: "UTI", customerType: "Organization" }] });
    if (u.pathname === "/api/sap/sanction-collateral-types")
      return ok({ records: [{ code: "23C", name: "Collateral: Equity" }, { code: "23B", name: "Collateral: Mutual Funds" }] });
    if (u.pathname === "/api/sap/collateral-master") return ok({ records: MASTER });
    if (u.pathname === "/api/sap/fee-flow-types") return ok({ records: [{ code: "1901", name: "Loan: Processing Fees" }] });
    if (u.pathname === "/api/fsdb/rates") {
      const isins = u.searchParams.getAll("isin");
      fsdb.asked.push({ isins, refresh: u.searchParams.get("refresh") === "1", ...(u.searchParams.get("date") && { date: u.searchParams.get("date") }) });
      if (fsdb.down)
        return { ok: false, status: 502, json: async () => ({ error: "FSDB could not be reached (ENOTFOUND), so the market price could not be read. Try again shortly." }) };
      if (fsdb.hold) return new Promise((resolve) => fsdb.held.push({ isins, go: () => resolve(ok(answer(isins))) }));
      return ok(answer(isins));
    }
    return { ok: false, status: 404, json: async () => ({ error: "Unknown API path" }) };
  };
  dom.window.existing = existing;
  dom.window.eval(await bundle());
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what = "") {
    for (let i = 0; i < 200; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 600));
  }
  const line = (what, n = 1) => doc.querySelector(`[aria-label="${what}, line ${n}"]`);
  const value = (n = 1) => line("Collateral value", n)?.value;
  const stamp = () => doc.querySelector('[aria-label="FSDB valuation time"]')?.textContent ?? "";
  const note = (n = 1) => line("Collateral value", n)?.closest("td").querySelector("small")?.textContent ?? "";
  const field = (name) => doc.querySelector(`[data-field="${name}"]`);
  const button = (text, root = doc) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  async function pick(what, n, text) {
    await until(() => line(what, n) && !line(what, n).disabled, `${what} ${n} enabled`);
    line(what, n).click();
    await until(() => doc.querySelector(".combo-panel [role=option]"), `${what} list`);
    // By its text, or for a security by its class in the value (the list shows the name and ticker only, human 2026-11-11).
    const option = [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.textContent.startsWith(text) || o.dataset.value === text || String(o.dataset.value || "").endsWith("/" + text));
    assert.ok(option, `${what}, line ${n}: no option ${text}`);
    option.click();
    await until(() => !doc.querySelector(".combo-panel"), "list closed");
  }
  const type = (input, v) => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(input, v);
    input.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const submit = () => doc.querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  const collateralError = () => field("collateralLines").querySelector(":scope > div > small[role=alert]")?.textContent ?? "";
  return { dom, doc, fsdb, errors, until, pause, line, value, note, stamp, field, button, pick, type, submit, collateralError };
}

test("picking a security fills its FSDB price, read-only with FSDB's time; another security empties it at once", async (t) => {
  const f = await formPage(t);
  // Shown as its name only (human, 2026-11-11); the line saves 23C.
  await f.pick("Collateral type", 1, "Equity");
  await f.pick("Security", 1, "400106");
  await f.until(() => f.value() === "721.55", "HDFC Bank's price");
  assert.ok(f.line("Collateral value").readOnly, "the price cannot be typed over");
  assert.equal(f.stamp(), "Prices as of 03-11-2026 12:00 IST · FSDB");
  assert.equal(f.note(), "", "the time is shown once, not under each line");
  assert.deepEqual(f.fsdb.asked, [{ isins: ["INE040A01034"], refresh: false }]);
  // Total value and max loan from the price: 10 × 721.55, at 50%.
  f.type(f.line("Quantity"), "10");
  await f.until(() => f.line("Total value").textContent === "7,215.5", "total value");
  assert.equal(f.field("maxLoanAmount").querySelector("input").value, "3,607.75");
  // Another security: the old price goes before FSDB answers, and the loader shows.
  f.fsdb.hold = true;
  await f.pick("Security", 1, "400107");
  assert.equal(f.value(), "", "no stale price from the previous security");
  assert.ok(f.line("Collateral value").closest("td").querySelector('[role=status][aria-label="Reading the FSDB price, line 1"]'));
  assert.equal(f.line("Total value").textContent, "—");
  // Back to the first before either answers: the late answer for Reliance is dropped.
  await f.pick("Security", 1, "400106");
  await f.until(() => f.fsdb.held.length === 2, "both asked");
  assert.deepEqual(f.fsdb.held.map((h) => h.isins), [["INE002A01018"], ["INE040A01034"]], "the ISIN trimmed and upper-cased");
  f.fsdb.held[1].go();
  await f.until(() => f.value() === "721.55", "the current security's price");
  f.fsdb.held[0].go();
  await f.pause();
  await f.pause();
  assert.equal(f.value(), "721.55", "the old security's answer is not taken");
  f.fsdb.hold = false;
  await f.pick("Security", 1, "400107");
  await f.until(() => f.value() === "1,294.5", "Reliance's price");
  assert.equal(f.field("maxLoanAmount").querySelector("input").value, "6,472.5");
  // Another type empties the security and its price.
  await f.pick("Collateral type", 1, "23B");
  assert.equal(f.value(), "");
  assert.equal(f.note(), "");
  assert.deepEqual(f.errors, []);
});

test("no valuation (not tracked, no ISIN, FSDB down) says why under the line and blocks the save; Retry reads it again", async (t) => {
  const f = await formPage(t);
  // Shown as its name only (human, 2026-11-11); the line saves 23C.
  await f.pick("Collateral type", 1, "Equity");
  await f.pick("Security", 1, "400108");
  await f.until(() => /Valuation unavailable/.test(f.note()), "untracked");
  assert.equal(f.note(), "Valuation unavailable: FSDB does not track this ISIN.Retry");
  assert.equal(f.value(), "");
  f.type(f.line("Quantity"), "10");
  f.submit();
  await f.until(() => f.collateralError(), "the save refused");
  assert.equal(f.collateralError(), "Line 1: valuation unavailable: FSDB does not track this ISIN.");
  assert.equal(f.dom.window.sent.length, 0);
  // No ISIN in the collateral master: FSDB is not asked, and Retry would not help.
  const asked = f.fsdb.asked.length;
  await f.pick("Security", 1, "400109");
  await f.until(() => /holds no ISIN/.test(f.note()), "no ISIN");
  assert.equal(f.note(), "Valuation unavailable: the collateral master holds no ISIN for security class 400109, so FSDB cannot value it.");
  assert.ok(!f.button("Retry", f.line("Collateral value").closest("td")));
  assert.equal(f.fsdb.asked.length, asked);
  // Submit again: the refusal names the new line problem.
  f.submit();
  await f.until(() => /Line 1: valuation unavailable: the collateral master holds no ISIN/.test(f.collateralError()), "still refused");
  // FSDB down: the server's reason, and Retry once it is back.
  f.fsdb.down = true;
  await f.pick("Security", 1, "400106");
  await f.until(() => /could not be reached/.test(f.note()), "FSDB down");
  assert.match(f.note(), /^Valuation unavailable: FSDB could not be reached \(ENOTFOUND\)/);
  f.fsdb.down = false;
  f.button("Retry", f.line("Collateral value").closest("td")).click();
  await f.until(() => f.value() === "721.55", "valued on Retry");
  assert.equal(f.stamp(), "Prices as of 03-11-2026 12:00 IST · FSDB");
  assert.equal(f.note(), "", "the time is shown once, not under each line");
  await f.until(() => !f.collateralError(), "nothing left to refuse on the line");
  assert.deepEqual(f.errors, []);
});

test("an edit is valued again on open, the saved value beside it, and saves FSDB's price; Refresh rates reads them again", async (t) => {
  const existing = {
    id: "P2026-006",
    sapSrNo: "0000100047",
    companyCode: "9990",
    partner: "0700000461",
    partnerDesc: "UTI",
    customerType: "Organization",
    collateralLines: [{ productType: "23C", entitySet: "Stock", securityClass: "400106", quantity: 100, unitValue: 1000, value: 100000, ltvPercent: 50 }],
    requested: 30000,
    startDate: "2026-11-03",
    endDate: "2027-11-02",
    penalCharges: 2,
    fees: [],
  };
  const f = await formPage(t, { existing });
  await f.until(() => f.value() === "721.55", "FSDB's price of the start date, not the saved one");
  // Priced as of the sanction's start date (human, 2026-11-14), which is before today.
  assert.equal(f.fsdb.asked.at(-1).date, "2026-11-03");
  assert.equal(f.stamp(), "Prices as of 03-11-2026 12:00 IST · FSDB · for the start date 03-11-2026");
  assert.equal(f.note(), "Saved: 1,000");
  assert.equal(f.field("maxLoanAmount").querySelector("input").value, "36,077.5");
  // Refresh rates: one request for every line, today's read again.
  f.fsdb.prices.INE040A01034 = rate("INE040A01034", "HDFCBANK", 722, "2026-11-03 12:05:00");
  f.button("Refresh rates").click();
  await f.until(() => f.value() === "722", "refreshed");
  assert.deepEqual(f.fsdb.asked.at(-1), { isins: ["INE040A01034"], refresh: true, date: "2026-11-03" });
  assert.equal(f.stamp(), "Prices as of 03-11-2026 12:05 IST · FSDB · for the start date 03-11-2026");
  // Another start date values every line again as of that day (human, 2026-11-14).
  const asked = f.fsdb.asked.length;
  f.type(f.field("startDate").querySelector("input"), "2026-11-02");
  await f.until(() => f.fsdb.asked.length > asked, "valued again for the new start date");
  assert.deepEqual(f.fsdb.asked.at(-1), { isins: ["INE040A01034"], refresh: false, date: "2026-11-02" });
  await f.until(() => f.value() === "722", "valued");
  f.type(f.field("startDate").querySelector("input"), "2026-11-03");
  await f.until(() => f.fsdb.asked.at(-1).date === "2026-11-03", "and back");
  await f.until(() => f.value() === "722", "valued");
  assert.equal(f.note(), "Saved: 1,000");
  f.submit();
  await f.until(() => f.dom.window.sent.length === 1, "saved");
  // The SAP mapping is unchanged: the line's collateralValue (T003 CollateralValue) is FSDB's.
  assert.deepEqual(JSON.parse(JSON.stringify(f.dom.window.sent[0].collateralLines)), [
    { productType: "23C", entitySet: "Stock", securityClass: "400106", quantity: 100, collateralValue: 722, ltvPercent: 50 },
  ]);
  assert.deepEqual(f.errors, []);
});

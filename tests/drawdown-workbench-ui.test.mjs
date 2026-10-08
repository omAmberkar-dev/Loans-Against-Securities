import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/db/seed.mjs";
import { command, snapshot } from "../server/services/index.mjs";

/*
 * The Drawdown Workbench's "+ Drawdown" popup, in an in-memory DOM: Basic Details only
 * (no Fee/Charges tab, Month End or Repayment Structure), SAP's loan product types with a
 * loader while they load and a Retry when they fail, the five interest frequencies, the
 * required fields, and one Create Drawdown per click — a real drawdownRequest on the
 * facility's LAS application, as the Loans page's "Request drawdown" made. The loader
 * shows while facilities, product types and the create are under way. Not a visual check.
 */
const appBundle = () =>
  build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl" },
    plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text);

test("Drawdown popup: SAP product types, five frequencies, no removed fields, one real request", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#loans",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const state = seed();
  const user = { username: "maker", role: "maker" };
  // A seeded tranche facility, as the Sanctions feed lists it with its LAS application.
  const p = state.proposals.find((x) => x.id === "P2026-002");
  const sanction = {
    id: "1000/10000024",
    Status: "02",
    ApplicationId: p.id,
    CompanyCode: "1000",
    SanctionNumber: "100449",
    BusinessPartner: "700000461",
    BusinessPartnerDescription: "UTI Mutual Fund House",
    StartDate: p.startDate,
    EndDate: p.endDate,
    LimitAmount: p.sanction,
    Currency: "INR",
    UtilizedAmount: 0,
  };
  const dayBefore = (iso) => new Date(Date.parse(iso) - 86400000).toISOString().slice(0, 10);
  // Held until released: the facilities, the second product type request, the create.
  let releaseSanctions, releaseTypes, releaseCreate;
  const commands = [];
  let typeCalls = 0;
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sanctions") {
      await new Promise((r) => (releaseSanctions = r));
      return ok({ records: [sanction] });
    }
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      commands.push(b);
      await new Promise((r) => (releaseCreate = r));
      try {
        // As the command controller answers: { ok: true, ...the command's result }.
        return ok({ ok: true, ...command(state, user, b.action, b.payload) });
      } catch (e) {
        return { ok: false, json: async () => ({ error: e.message }) };
      }
    }
    if (url === "/api/sap/drawdown-product-types") {
      if (++typeCalls === 1) return { ok: false, json: async () => ({ error: "SAP could not be reached." }) };
      await new Promise((r) => (releaseTypes = r));
      return ok({ records: [{ code: "23A", name: "Loan Txn: LAS", category: "550" }, { code: "23E", name: "Loan Txn: Term Loans", category: "550" }] });
    }
    return ok({ records: [] });
  };
  dom.window.eval(await appBundle());
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what = "") {
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 400));
  }
  const dialog = () => doc.querySelector("[role=dialog]");
  const field = (label) =>
    [...dialog().querySelectorAll(".field")].find((f) => f.querySelector("span").textContent.replace(" *", "") === label);
  const trigger = (label) => field(label).querySelector(".combo-trigger");
  const type = (label, value) => {
    const el = field(label).querySelector("input");
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  const optionsOf = async (label) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=listbox]"), label + " list");
    const shown = [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => [o.dataset.value, o.textContent]);
    doc.querySelector(".combo-panel").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => !doc.querySelector(".combo-panel"), label + " closed");
    return shown;
  };

  // The workbench waits for its facilities behind the loader.
  await until(() => doc.querySelector(".ld-busy .loader") && releaseSanctions, "facilities loader");
  assert.match(doc.body.textContent, /Loading facilities/);
  releaseSanctions();
  await until(() => doc.querySelector(".ld-add"), "workbench row");
  doc.querySelector(".ld-add").click();
  await until(() => dialog(), "popup");

  // Basic details only: none of the removed tab, checkbox or repayment fields.
  const text = dialog().textContent;
  for (const gone of ["Fee/Charges", "Basic Details", "Month End", "Repayment Structure", "Repayment Method"])
    assert.ok(!text.includes(gone), `${gone} is gone`);
  assert.equal(dialog().querySelectorAll('input[type="checkbox"]').length, 0);

  // The first product type request fails: its error and Retry, no values made up.
  await until(() => /SAP could not be reached/.test(field("Product Type").textContent), "product type error");
  assert.ok(trigger("Product Type").disabled);
  const retry = [...field("Product Type").querySelectorAll("button")].find((b) => b.textContent === "Retry");
  retry.click();
  // While SAP answers: the loader, in the logo's four dots.
  await until(() => field("Product Type").querySelector(".loader") && releaseTypes, "loader");
  assert.equal(field("Product Type").querySelectorAll(".loader i").length, 4);
  releaseTypes();
  await until(() => !trigger("Product Type").disabled, "product types loaded");
  assert.equal(typeCalls, 2);
  assert.deepEqual(await optionsOf("Product Type"), [["23A", "23A - Loan Txn: LAS"], ["23E", "23E - Loan Txn: Term Loans"]]);

  // Exactly the five frequencies.
  assert.deepEqual(
    (await optionsOf("Interest Frequency")).map(([v]) => v),
    ["Monthly", "Quarterly", "Annually", "Semi-Annually", "At End of Term"],
  );

  // Required fields and the date and rate rules, before anything is created.
  const submit = () => dialog().querySelector('.modal-foot button[type="submit"]');
  submit().click();
  await pause();
  assert.match(field("Product Type").textContent, /Required/);
  assert.match(field("Drawdown Amount").textContent, /Required/);
  // Drawdown Amount: shorthand becomes the figure on leaving the field or on Enter.
  const amountInput = () => field("Drawdown Amount").querySelector("input");
  const leave = () => amountInput().dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
  const enter = () => amountInput().dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  for (const [typed, shownAs, how] of [["2.5Cr", "2,50,00,000", leave], ["1.5t", "1,500", enter], ["2.25 L", "2,25,000", leave], ["1.5M", "15,00,000", enter], ["1h", "100", leave], ["100000", "1,00,000", leave]]) {
    type("Drawdown Amount", typed);
    await pause();
    how();
    await until(() => amountInput().value === shownAs, `${typed} shown as ${shownAs}`);
  }
  // Invalid input stays as typed, with the error under the field, and blocks the save.
  for (const bad of ["1x", "1T2", "2Cr5", "1.2.3L"]) {
    type("Drawdown Amount", bad);
    await pause();
    leave();
    await until(() => /Enter an amount such as/.test(field("Drawdown Amount").textContent), bad + " error");
    assert.equal(amountInput().value, bad);
  }
  submit().click();
  await pause();
  assert.equal(commands.length, 0, "nothing sent while the amount is invalid");
  type("Start Date", p.startDate);
  type("End Date", dayBefore(p.startDate));
  type("Drawdown Amount", "10K");
  type("Interest Rate (%)", "-1");
  await pause();
  submit().click();
  await pause();
  assert.match(field("End Date").textContent, /Cannot be before the Start Date/);
  assert.match(field("Interest Rate (%)").textContent, /Enter a number/);

  // The interest calculation is the one LAS accrues with; the currency is the facility's.
  assert.equal(trigger("Interest Calculation Method").textContent, "Actual / 365");
  assert.equal(field("Currency").querySelector("input").value, "INR");

  // Corrected: one request, with the loader in the button while it is sent.
  trigger("Product Type").click();
  await until(() => doc.querySelector(".combo-panel [role=option]"), "product list");
  [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === "23A").click();
  type("End Date", p.endDate);
  type("Interest Rate (%)", "8.5");
  await pause();
  submit().click();
  submit().click();
  await until(() => commands.length === 1 && submit().querySelector(".loader"), "create loader");
  assert.ok(submit().disabled);
  await pause();
  assert.equal(commands.length, 1, "a double click sends one request");
  assert.deepEqual(commands[0], {
    action: "drawdownRequest",
    payload: {
      proposalId: p.id,
      productType: "23A",
      startDate: p.startDate,
      endDate: p.endDate,
      amount: 10000,
      interestCategory: "Fixed",
      rate: 8.5,
      frequency: "Monthly",
      interestCalc: "Actual / 365",
    },
  });
  releaseCreate();
  await until(() => !dialog(), "popup closed");
  // A pending request for the checker, as "Request drawdown" made it.
  const r = state.requests.find((x) => x.type === "Drawdown" && x.proposalId === p.id && x.status === "Pending");
  assert.equal(r.status, "Pending");
  assert.deepEqual([r.amount, r.terms.productType, r.terms.frequency, r.terms.rate], [10000, "23A", "Monthly", 8.5]);
  await until(() => new RegExp(`Drawdown request ${r.id} for facility 100449 sent to the checker`).test(doc.body.textContent), "notice");
  dom.window.close();
});

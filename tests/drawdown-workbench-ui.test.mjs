import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { command, snapshot } from "../server/services/index.mjs";

/*
 * The Drawdown Workbench's "+ Drawdown" popup, in an in-memory DOM: Basic Details only
 * (no Repayment Structure; Month End and a Fee/Charges section are back), SAP's loan product types with a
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
    loader: { ".png": "dataurl", ".svg": "dataurl" },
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
    // The configured Fee/Charges flow types, as SAP describes them.
    if (url === "/api/sap/fee-flow-types") return ok({ records: [{ code: "1901", name: "Loan: Processing Fees" }, { code: "1909", name: "Loan: Legal Fees" }] });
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

  // The workbench waits for its facilities behind a skeleton.
  await until(() => doc.querySelector('[role=status][aria-busy=true][aria-label="Loading facilities"]') && releaseSanctions, "facilities skeleton");
  releaseSanctions();
  await until(() => doc.querySelector(".ld-add"), "workbench row");
  // Find the amounts by their headers: record details have their own columns.
  const figures = () => {
    const cells = [...doc.querySelector(".ld-add").closest("tr").querySelectorAll("td")].map((td) => td.textContent);
    const heads = [...doc.querySelectorAll(".ld-table th")].map((th) => th.textContent);
    return [cells[heads.indexOf("Utilised")], cells[heads.indexOf("Available")]];
  };
  const inr = (n) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(n);
  const powerBefore = snapshot(state).drawingPower[p.id];
  assert.equal(figures()[1], inr(powerBefore));
  doc.querySelector(".ld-add").click();
  await until(() => dialog(), "popup");
  const card = [...dialog().querySelectorAll(".ld-facts div")].find((d) => /Available Amount/.test(d.textContent));
  assert.equal(card.querySelector("b").textContent, inr(powerBefore));

  // Basic details only: none of the removed tab or repayment fields.
  const text = dialog().textContent;
  // Two tabs, Basic Details open first (the Principal Repayment Schedule tab was removed, human 2026-11-12).
  const tabs = () => [...dialog().querySelectorAll('[role="tab"]')];
  assert.deepEqual(tabs().map((t) => [t.textContent, t.getAttribute("aria-selected")]), [["Basic Details", "true"], ["Fees & Charges", "false"]]); // no Principal Repayment Schedule tab (human, 2026-11-12)
  // At the sanction form's width, as every data-entry form (Modal wide="form").
  assert.ok(dialog().classList.contains("wide") && dialog().classList.contains("form"));
  for (const gone of ["Repayment Structure", "Repayment Method"])
    assert.ok(!text.includes(gone), `${gone} is gone`);
  // Month End is back (LasDrawdown has it): the one tick box.
  assert.equal(dialog().querySelectorAll('[role="tabpanel"][aria-label="Basic Details"] input[type="checkbox"]').length, 1);
  // Company Code, Business Partner and Facility No: in the header only, not read-only fields in the form.
  const header = [...dialog().querySelectorAll(".ld-facility-id > div")].map((d) => [d.querySelector("dt").textContent, d.querySelector("dd").textContent]);
  assert.deepEqual(header, [
    ["Facility No", "100449"],
    ["Business Partner", "700000461 - UTI Mutual Fund House"],
    ["Company Code", "1000"],
  ]);
  for (const gone of ["Co. Code", "Company Code", "Business Partner", "Facility No"])
    assert.equal(field(gone), undefined, `${gone} is not a field in the form`);

  // The Product Type is picked here, not on the sanction (human, 2026-11-12): the three
  // products; SAP is sent each one's TRM product type (23A / 23E / 23F, human 2026-11-13).
  assert.deepEqual(await optionsOf("Product Type"), [
    ["TERM_LOAN", "Term Loan"],
    ["CREDIT_LINE_REGULAR", "Credit Line – Regular"],
    ["CREDIT_LINE_TRANCHE", "Credit Line – Tranche Based"],
  ]);

  // Interest Frequency is Monthly, shown fixed with no dropdown (human, 2026-11-12); exactly the
  // three calculation methods: labels shown, SAP's codes kept.
  assert.equal(trigger("Interest Frequency"), null);
  assert.equal(field("Interest Frequency").querySelector("input").value, "Monthly");
  assert.ok(field("Interest Frequency").querySelector("input").readOnly);
  assert.deepEqual(await optionsOf("Interest Calculation Method"), [["3", "ACT/365"], ["4", "ACT/366"], ["6", "ACT/ACTY"]]);
  assert.deepEqual(await optionsOf("Interest Category"), [["1", "Fixed"], ["2", "Variable"]]);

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
  // A new drawdown opens with a Start Date (today, or the facility's start if later), so the fee's Date has one to default to (human, 2026-11-05).
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  assert.equal(field("Start Date").querySelector("input").value, p.startDate > local ? p.startDate : local);
  type("Start Date", p.startDate);
  type("End Date", dayBefore(p.startDate));
  type("Drawdown Amount", "10K");
  type("Interest Rate (%)", "-1");
  await pause();
  submit().click();
  await pause();
  assert.match(field("End Date").textContent, /Cannot be before the Start Date/);
  assert.match(field("Interest Rate (%)").textContent, /Enter a number/);

  // Defaults: ACT/365, Monthly, Fixed, no month end; the currency is the facility's.
  assert.equal(trigger("Interest Calculation Method").textContent, "ACT/365");
  assert.equal(dialog().querySelector(".ld-check input").checked, false);
  assert.equal(field("Currency").querySelector("input").value, "INR");
  // ACT/ACTY and Month End: their codes must be what is sent; the frequency is Monthly's.
  const choose = async (label, code) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=option]"), label + " list");
    [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === code).click();
    await until(() => !doc.querySelector(".combo-panel"), label + " closed");
  };
  await choose("Interest Calculation Method", "6");
  dialog().querySelector(".ld-check input").click();

  // Fees & Charges tab: what Basic Details holds stays while it is away.
  const rateBefore = field("Interest Rate (%)").querySelector("input").value;
  tabs()[1].click();
  await until(() => tabs()[1].getAttribute("aria-selected") === "true", "fees tab");
  assert.ok(dialog().querySelector('[role="tabpanel"][aria-label="Basic Details"]').hidden);
  assert.ok(!dialog().querySelector('[role="tabpanel"][aria-label="Fees & Charges"]').hidden);
  // Fee/Charges: one per drawdown (SAP's T005 is keyed by the Drawdown Request ID alone).
  const feeButton = (text) => [...dialog().querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const feeRows = () => [...dialog().querySelectorAll('table[aria-label="Fee/Charges"] tbody tr')].filter((tr) => tr.querySelector("input"));
  // The table opens with one blank entry row (2026-10-29); + Row adds no second while SAP
  // keeps one fee per drawdown.
  await until(() => feeRows().length === 1, "the default entry row");
  // Its Date defaults to the Drawdown Start Date, and follows it while the maker has not chosen one.
  const feeDate = () => dialog().querySelector('[aria-label="Date, fee 1"]').value;
  await until(() => feeDate() === p.startDate, "the fee date defaulted to the start date");
  const startTab = async (i) => {
    tabs()[i].click();
    await until(() => tabs()[i].getAttribute("aria-selected") === "true", `tab ${i}`);
  };
  const nextDay = new Date(Date.parse(p.startDate) + 86400000).toISOString().slice(0, 10);
  await startTab(0);
  type("Start Date", nextDay);
  await startTab(1);
  await until(() => feeDate() === nextDay, "the fee date following the start date");
  await startTab(0);
  type("Start Date", p.startDate);
  await startTab(1);
  await until(() => feeDate() === p.startDate, "the fee date back with the start date");
  feeButton("Row").click();
  await pause();
  assert.equal(feeRows().length, 1);
  assert.ok(feeButton("Row").disabled, "a second fee cannot be added");
  // Mark All / Demark All, then delete the row and add it again.
  feeButton("Mark All").click();
  await pause();
  assert.ok(feeRows().every((tr) => tr.querySelector('input[type="checkbox"]').checked));
  feeButton("Demark All").click();
  await pause();
  assert.ok(feeButton("Delete Marked").disabled, "nothing marked, nothing to delete");
  feeRows()[0].querySelector('input[type="checkbox"]').click();
  await pause();
  // Deleting the only row leaves a blank entry row, never none.
  feeButton("Delete Marked").click();
  await until(() => feeRows().length === 1 && !feeRows()[0].querySelector('input[type="checkbox"]').checked, "row cleared, still there");
  // Only Flow Type, Amount and Date are typed: no direction or currency input.
  const feeHeads = () => [...dialog().querySelectorAll('table[aria-label="Fee/Charges"] th')].map((th) => th.textContent.trim());
  // Rate (%) always (human, 2026-11-11): typed for a percentage fee, worked out for a flat one.
  assert.deepEqual(feeHeads(), ["", "Flow Type *", "Basis", "Rate (%)", "Amount (₹) *", "Date *"]);
  assert.ok(dialog().querySelector('input[aria-label="Calculated rate (%), fee 1"]').readOnly, "a flat fee's rate is worked out");
  const basis = (v) => {
    const el = dialog().querySelector('select[aria-label="Basis, fee 1"]');
    Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, "value").set.call(el, v);
    el.dispatchEvent(new dom.window.Event("change", { bubbles: true }));
  };
  basis("percent");
  await until(() => dialog().querySelector('input[aria-label="Rate (%), fee 1"]'), "the typed rate with a percentage fee");
  basis("flat");
  await until(() => dialog().querySelector('input[aria-label="Calculated rate (%), fee 1"]'), "the worked-out rate with a flat fee");
  // Code and SAP's description shown ("1901 - Loan: Processing Fees"), only the code kept.
  const feeType = (n) => dialog().querySelector(`.combo-trigger[aria-label="Flow Type, fee ${n}"]`);
  await until(() => feeType(1) && !feeType(1).disabled, "fee flow types loaded");
  feeType(1).click();
  await until(() => doc.querySelector(".combo-panel [role=option]"), "flow type list");
  assert.deepEqual(
    [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => [o.dataset.value, o.textContent]),
    [["1901", "1901 - Loan: Processing Fees"], ["1909", "1909 - Loan: Legal Fees"]],
  );
  [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === "1901").click();
  await until(() => !doc.querySelector(".combo-panel"), "list closed");
  const feeInput = (label) => dialog().querySelector(`[aria-label="${label}"]`);
  const typeInto = (el, v) => {
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(el, v);
    el.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  };
  typeInto(feeInput("Amount, fee 1"), "10K");
  feeInput("Amount, fee 1").dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
  typeInto(feeInput("Date, fee 1"), p.startDate);
  await until(() => feeInput("Amount, fee 1").value === "10,000", "fee amount converted");
  // A date the maker typed is theirs: a later change of the start date leaves it.
  typeInto(feeInput("Date, fee 1"), nextDay);
  await until(() => feeDate() === nextDay, "the maker's own date");
  const twoDaysOn = new Date(Date.parse(p.startDate) + 2 * 86400000).toISOString().slice(0, 10);
  await startTab(0);
  type("Start Date", twoDaysOn);
  await startTab(1);
  await pause();
  assert.equal(feeDate(), nextDay, "the maker's date is kept when the start date changes");
  await startTab(0);
  type("Start Date", p.startDate);
  await startTab(1);
  await pause();
  assert.equal(feeDate(), nextDay, "still the maker's date");
  typeInto(feeInput("Date, fee 1"), p.startDate);
  await until(() => feeDate() === p.startDate, "the maker's date set back");
  // Back to Basic Details: its values are still there; the fee rows stay too.
  tabs()[0].click();
  await until(() => tabs()[0].getAttribute("aria-selected") === "true", "basic tab");
  assert.equal(field("Interest Rate (%)").querySelector("input").value, rateBefore);
  assert.equal(field("Interest Frequency").querySelector("input").value, "Monthly");
  tabs()[1].click();
  await pause();
  assert.equal(feeRows().length, 1);
  assert.equal(feeInput("Amount, fee 1").value, "10,000");
  tabs()[0].click();
  await pause();

  // Corrected: one request, with the loader in the button while it is sent.
  trigger("Product Type").click();
  await until(() => doc.querySelector(".combo-panel [role=option]"), "product list");
  [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === "CREDIT_LINE_REGULAR").click();
  type("End Date", p.endDate);
  type("Interest Rate (%)", "8.5");
  // The Principal Repayment Type has no default: Bullet, so no frequency and no schedule.
  trigger("Principal Repayment Type").click();
  await until(() => doc.querySelector(".combo-panel [role=option]"), "repayment type list");
  // The drawdown's Product Type decides (human, 2026-11-12): a credit line takes Bullet only.
  assert.deepEqual(
    [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => [o.dataset.value, o.textContent]),
    [["02", "Bullet"]],
  );
  [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === "02").click();
  await until(() => !doc.querySelector(".combo-panel"), "repayment type picked");
  assert.ok(!field("Principal Repayment Frequency"), "Bullet has no repayment frequency");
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
      productType: "23E",
      drawdownProduct: "CREDIT_LINE_REGULAR",
      startDate: p.startDate,
      endDate: p.endDate,
      amount: 10000,
      interestCategory: "1",
      rate: 8.5,
      frequency: "01",
      interestCalc: "6",
      monthEnd: "01",
      repaymentType: "02",
      repaymentFreq: "",
      // The two rows: SAP's flow type codes, plain amounts, the dates.
      fees: [
        { flowType: "1901", amount: 10000, date: p.startDate },
      ],
    },
  });
  releaseCreate();
  await until(() => !dialog(), "popup closed");
  // A pending request for the checker, as "Request drawdown" made it.
  const r = state.requests.find((x) => x.type === "Drawdown" && x.proposalId === p.id && x.status === "Pending");
  assert.equal(r.status, "Pending");
  assert.deepEqual(
    [r.amount, r.terms.productType, r.terms.frequency, r.terms.interestCalc, r.terms.interestCategory, r.terms.monthEnd, r.terms.rate],
    // Stored as the values; the request above carried the keys.
    [10000, "23E", "Monthly", "ACT/ACTY", "Fixed", "Yes", 8.5],
  );
  // The pending request counts at once: Utilised up by it, Available down by it.
  await until(() => figures()[1] === inr(powerBefore - 10000), "available after the request");
  assert.equal(figures()[1], inr(snapshot(state).drawingPower[p.id]));
  // Simulation: no SAP row, so LAS's request id names it.
  // The compact notice: the outcome and the number (no SAP row here, so LAS's request id).
  await until(() => doc.querySelector(".toast")?.textContent === `Successfully created — LAS request ${r.id}`, "notice");

  /* A further drawdown on the same sanction inherits its Product Type (human, 2026-11-13): filled
     in, not changeable, never reset to the first in the list, with the one repayment type it allows;
     and it is saved as that product. */
  doc.querySelector(".ld-add").click();
  await until(() => dialog(), "second popup");
  assert.match(trigger("Product Type").textContent, /Credit Line – Regular/);
  assert.ok(trigger("Product Type").disabled, "the inherited Product Type cannot be changed");
  assert.match(field("Product Type").textContent, /Same as this sanction's other drawdowns/);
  assert.match(trigger("Principal Repayment Type").textContent, /Bullet/);
  type("End Date", p.endDate);
  type("Interest Rate (%)", "9");
  type("Drawdown Amount", "5000");
  await pause();
  submit().click();
  await until(() => commands.length === 2, "second create");
  assert.equal(commands[1].payload.drawdownProduct, "CREDIT_LINE_REGULAR");
  assert.equal(commands[1].payload.productType, "23E");
  assert.equal(commands[1].payload.repaymentType, "02");
  releaseCreate();
  await until(() => !dialog(), "second popup closed");
  const saved = state.requests.filter((x) => x.type === "Drawdown" && x.proposalId === p.id).map((x) => [x.terms.drawdownProduct, x.terms.productType]);
  assert.deepEqual(saved, [["CREDIT_LINE_REGULAR", "23E"], ["CREDIT_LINE_REGULAR", "23E"]]);
  dom.window.close();
});

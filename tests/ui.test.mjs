import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot, command } from "../server/services/index.mjs";
import { readSanctions } from "./helpers/sample-sanctions.mjs";

/* One esbuild bundle, shared by the tests below: building src/main.jsx twice doubles the
   slowest part of this file for no extra coverage. */
let bundle;
const appBundle = () =>
  (bundle ??= build({
    entryPoints: ["src/main.jsx"],
    bundle: true,
    write: false,
    format: "iife",
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    plugins: [
      {
        name: "omit-styles",
        setup(b) {
          b.onLoad({ filter: /\.css$/ }, () => ({
            contents: "",
            loader: "js",
          }));
        },
      },
    ],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  }).then((r) => r.outputFiles[0].text));

// Component tests in an in-memory DOM, not browser automation or a visual check.
test("React screens render and application form persists through the API boundary", async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    {
      url: "http://localhost/#overview",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: vc,
    },
  );
  const state = seed();
  const user = { username: "maker", role: "maker" };
  /* SAP's two pick lists as /api/sap/* hands them over, and the confirmation
     prepareCommand would make from them before proposalCreate runs. */
  const SAP_CODES = [
    { code: "1000", name: "NIIF IFL" },
    { code: "2000", name: "NIIF Infra" },
  ];
  const SAP_PARTNERS = [
    { partner: "1000000001", name: "Ravi Kumar", category: "1", customerType: "Individual" },
    { partner: "1000000042", name: "Acme Infra Ltd", category: "2", customerType: "Organization" },
    { partner: "0300000123", name: "ABC Infrastructure Pvt. Ltd.", category: "2", customerType: "Organization" },
  ];
  /* The collateral master, as /api/sap/product-types and /api/sap/collateral-master hand
     it to Collateral Master Maintenance: SAP's product types and security classes. Only
     bonds with a ZFS_LAS_WEB_T002 row (an LTV SAP holds) are `lendable`: one bond has
     no row, and the stock's LTV is LAS's own, so neither may be lent against. */
  const SAP_PRODUCT_TYPES = [
    { code: "01A", name: "Stocks", category: "10", entitySet: "Stock", entityLabel: "Stock" },
    { code: "22B", name: "Loan: Debentures", category: "40", entitySet: "Bond", entityLabel: "Bond" },
    { code: "22C", name: "Bonds: NCD", category: "40", entitySet: "Bond", entityLabel: "Bond" },
  ];
  const record = (entitySet, securityClass, productType, longName, isin, ltvPercent) => ({
    id: `${entitySet}/${securityClass}`, entitySet, securityClass, productType, longName, shortName: longName.slice(0, 15), isin, ltvPercent,
    lendable: entitySet === "Bond" && ltvPercent != null,
  });
  const SAP_COLLATERAL = [
    record("Stock", "100010", "01A", "Reliance Industries Ltd", "INE002A01018", 50),
    record("Bond", "200300", "23B", "Prime Industries 8.5% NCD", "INE002A07018", 50),
    record("Bond", "200301", "23B", "Acme Infra 9% NCD", "INE009A07021", 70),
    record("Bond", "200302", "23B", "Unlisted Debenture", "", null),
    record("Bond", "300000", "23C", "SBI 7% NCD 2030", "INE062A08215", 80),
  ];
  state.collateralMaster = SAP_COLLATERAL.map(({ id, ltvPercent }) => ({ id, ltvPercent }));
  // FSDB's price of one unit, by ISIN (server/integrations/fsdb-rates.mjs, stubbed here).
  const FSDB_PRICES = { INE002A07018: 10100, INE009A07021: 10000, INE062A08215: 2000 };
  let sent;
  dom.window.fetch = async (url, init) => {
    let data;
    try {
      if (url === "/api/me") data = { user };
      else if (url === "/api/state") data = snapshot(state);
      else if (url === "/api/sanctions") data = readSanctions(state);
      else if (url === "/api/sap/company-codes") data = { records: SAP_CODES };
      else if (url === "/api/sap/business-partners") data = { records: SAP_PARTNERS };
      else if (url === "/api/sap/product-types") data = { records: SAP_PRODUCT_TYPES };
      // The application's collateral types: SAP categories 10 and 20; the form allows 23C and 23B only.
      else if (url === "/api/sap/sanction-collateral-types")
        data = {
          records: [
            { code: "01A", name: "Stocks", category: "10" },
            { code: "23C", name: "Collateral: Equity", category: "10" },
            { code: "23B", name: "Collateral: Mutual Funds", category: "20" },
            { code: "26B", name: "Inv: Mutual Funds", category: "20" },
          ],
        };
      else if (url === "/api/sap/collateral-master") data = { records: SAP_COLLATERAL };
      // A line's collateral value is FSDB's price of its ISIN (2026-11-03), never typed.
      else if (url.startsWith("/api/fsdb/rates?")) {
        const isins = new URL(url, "http://localhost").searchParams.getAll("isin");
        data = {
          rates: isins.filter((i) => FSDB_PRICES[i]).map((isin) => ({
            isin, symbol: isin, name: isin, price: FSDB_PRICES[isin], time: "2026-11-03T06:30:00Z", timeIst: "2026-11-03 12:00:00", valuationDate: "2026-11-03", source: "FSDB",
          })),
          unavailable: isins.filter((i) => !FSDB_PRICES[i]).map((isin) => ({ isin, error: `Valuation unavailable for ${isin}: FSDB does not track this ISIN.` })),
        };
      }
      // The configured Fee/Charges flow types, as SAP describes them.
      else if (url === "/api/sap/fee-flow-types") data = { records: [{ code: "1901", name: "Loan: Processing Fees" }, { code: "1909", name: "Loan: Legal Fees" }] };
      else if (url === "/api/command") {
        const b = JSON.parse(init.body);
        const next = structuredClone(state);
        const bp = SAP_PARTNERS.find((p) => p.partner === b.payload.partner);
        if (b.action === "proposalCreate") sent = b.payload;
        data = command(next, user, b.action, b.payload, bp && { businessPartner: bp, collateralMaster: SAP_COLLATERAL });
        Object.assign(state, next);
      } else throw new Error("Unknown API path");
      return { ok: true, json: async () => data };
    } catch (e) {
      return { ok: false, json: async () => ({ error: e.message }) };
    }
  };
  dom.window.eval(await appBundle());
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn) {
    for (let i = 0; i < 50; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(
      "DOM state not reached: " +
        dom.window.document.body.textContent.slice(0, 800),
    );
  }
  const doc = dom.window.document;
  await until(() => doc.querySelector(".sidebar"));
  assert.match(doc.body.textContent, /Your lending operations, at a glance/);
  // Tooltips: resting on a sidebar item shows its page's description, which the item
  // is then described by; Esc hides it.
  const navItem = [...doc.querySelectorAll(".sidebar nav button")].find((b) => b.textContent.includes("Collateral master"));
  assert.equal(navItem.getAttribute("title"), null, "no native title as well");
  navItem.dispatchEvent(new dom.window.Event("pointerover", { bubbles: true }));
  await until(() => doc.querySelector("[role=tooltip]"));
  assert.equal(
    doc.querySelector("[role=tooltip]").textContent,
    "Create and maintain the SAP security classes that collateral is recorded against.",
  );
  assert.equal(navItem.getAttribute("aria-describedby"), "app-tooltip");
  doc.dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !doc.querySelector("[role=tooltip]"));
  assert.equal(navItem.getAttribute("aria-describedby"), null);
  for (const hash of [
    "customers",
    "proposals",
    // Collateral is two pages since e9b5f9d: Collateral master maintenance and Collateral pledging.
    "collateralmaster",
    "loans",
    "collections",
    "risk",
    "masterdata",
    "accounting",
    "reports",
    "settings",
    "overview",
  ]) {
    dom.window.location.hash = hash;
    await until(() =>
      doc.querySelector(".sidebar nav button.active")?.textContent.includes(
        {
          customers: "Customer onboarding",
          proposals: "Applications",
          collateralmaster: "Collateral master",
          loans: "Loans",
          collections: "Collections",
          // #risk opens Limit monitoring, a sidebar page of its own (human, 2026-11-04).
          risk: "Limit monitoring",
          masterdata: "Master data",
          accounting: "SAP accounting",
          reports: "Reports",
          settings: "Settings",
          overview: "Overview",
        }[hash],
      ),
    );
    // A page may draw its panels once its own data arrives (the drawdown workbench).
    await until(() => doc.querySelector(".panel, .cq-panel")).catch(() => {});
    assert.ok(doc.querySelector(".panel, .cq-panel"), "Panel rendered on " + hash);
  }
  // Customer onboarding is the approval queue alone: no Customer directory tab, no directory table.
  dom.window.location.hash = "customers";
  await until(() =>
    doc
      .querySelector(".sidebar nav button.active")
      ?.textContent.includes("Customer onboarding"),
  );
  await until(() => doc.querySelector(".sidebar nav button.active")?.textContent.includes("Customer onboarding"));
  await until(() => doc.querySelector(".cq-panel"));
  // The maker keeps the page's own heading, once: the queue adds none of its own.
  assert.deepEqual([...doc.querySelectorAll("h1")].map((h) => h.textContent), ["Customer onboarding"]);
  assert.equal(doc.querySelectorAll(".cq-panel").length, 1, "one queue, rendered once");
  assert.ok(![...doc.querySelectorAll("button")].some((b) => /Customer directory/.test(b.textContent)));
  // Its only tabs are the request queue and the portal's applications (no directory).
  assert.deepEqual(
    [...doc.querySelector(".tabs").children].map((b) => b.textContent.trim()),
    ["Customer requests", "Portal applications"],
  );
  dom.window.location.hash = "reports";
  /* Reports & audit offers the DPD / Ageing Report only for now (human, 2026-10-15): with
     one report there is no rail to choose from, and the report takes the width. */
  await until(() => doc.querySelector('.report-body input[aria-label="Key Date"]'));
  assert.equal(doc.querySelector(".report-tree"), null);
  assert.ok(doc.querySelector(".report-layout.single"));
  assert.equal(doc.querySelector(".report-stats"), null);
  // The mobile drawer closes when navigating.
  doc.querySelector('button[aria-label="Toggle navigation"]').click();
  await until(() => doc.querySelector(".sidebar.open"));
  // New application is on Applications & sanctions (the Overview has none).
  [...doc.querySelectorAll(".sidebar nav button")]
    .find((b) => b.textContent === "Applications & sanctions")
    .click();
  await until(
    () =>
      !doc.querySelector(".sidebar.open") &&
      [...doc.querySelectorAll("button")].some((b) => b.textContent === "New application"),
  );
  const newApp = [...doc.querySelectorAll("button")].find(
    (b) => b.textContent === "New application",
  );
  newApp.click();
  await until(() => doc.querySelector("[role=dialog]"));
  const form = doc.querySelector("[role=dialog] form");
  const set = (el, value) => {
    const proto =
      el.tagName === "SELECT"
        ? dom.window.HTMLSelectElement.prototype
        : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(
      new dom.window.Event(el.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      }),
    );
  };
  const field = (label) =>
    [...form.querySelectorAll(".field")].find(
      (f) => f.querySelector("span").textContent.replace(" *", "") === label,
    );
  const control = (label) => field(label).querySelector("input,select");
  /* A pick list is a Combo: its trigger in the field, its list (with a search box)
     drawn in document.body while open. */
  const trigger = (label) => field(label).querySelector(".combo-trigger");
  const openList = async (label) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=listbox]"));
    return [...doc.querySelectorAll(".combo-panel [role=option]")];
  };
  const closeList = async () => {
    doc.querySelector(".combo-panel").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => !doc.querySelector(".combo-panel"));
  };
  const choose = async (label, value) => {
    const option = (await openList(label)).find((o) => o.dataset.value === value);
    assert.ok(option, `${label}: no option ${value}`);
    option.click();
    await until(() => !doc.querySelector(".combo-panel"));
    await pause();
  };
  // Both lists come from SAP when the form opens; nothing is listed from the local master.
  await until(() => trigger("Company code") && !trigger("Company code").disabled && trigger("Customer") && !trigger("Customer").disabled);
  assert.equal((await openList("Company code")).length, 2);
  await closeList();
  const customers = await openList("Customer");
  assert.deepEqual(
    customers.map((o) => o.dataset.value),
    ["1000000001", "1000000042", "0300000123"],
  );
  // Leading zeros are dropped from what is shown, never from the value.
  assert.equal(customers[2].textContent, "300000123 – ABC Infrastructure Pvt. Ltd.");
  // Every list has a search box, matching the label or the code.
  const search = doc.querySelector(".combo-panel .combo-search input");
  assert.ok(search, "the Customer list has a search box");
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(search, "acme");
  search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await until(() => doc.querySelectorAll(".combo-panel [role=option]").length === 1);
  assert.equal(doc.querySelector(".combo-panel [role=option]").dataset.value, "1000000042");
  await closeList();
  await choose("Customer", "1000000042");
  // Company code leads the form, then the one "Customer" field and its type.
  const labels = [...form.querySelectorAll(".field > span")].map((s) =>
    s.textContent.replace(" *", ""),
  );
  assert.deepEqual(labels.slice(0, 3), ["Company code", "Customer", "Customer type"]);
  // Two tabs: Basic Details (open) with the existing form, Fees & Charges with the fee table.
  const formTabs = [...form.querySelectorAll('[role="tab"]')];
  assert.deepEqual(formTabs.map((t) => [t.textContent, t.getAttribute("aria-selected")]), [["Basic Details", "true"], ["Fees & Charges", "false"]]);
  const panel = (name) => form.querySelector(`[role="tabpanel"][aria-label="${name}"]`);
  assert.ok(!panel("Basic Details").hidden && panel("Fees & Charges").hidden);
  assert.ok(panel("Fees & Charges").querySelector('table[aria-label="Fee/Charges"]'));
  assert.ok(panel("Basic Details").textContent.includes("Company code"));
  assert.equal(formTabs[0].type, "button", "a tab never submits the form");
  // A hidden tab must not be the grid itself: .form-grid's display: grid would override
  // `hidden` and show both tabs at once (the stylesheet is not loaded here, so check the shape).
  for (const name of ["Basic Details", "Fees & Charges"]) {
    assert.ok(!panel(name).classList.contains("form-grid"), `${name}: hidden is on a plain wrapper`);
    assert.ok(panel(name).querySelector(":scope > .form-grid"), `${name}: its grid inside`);
  }
  // Switching shows Fees & Charges and hides Basic Details; the entered customer stays.
  formTabs[1].click();
  await pause();
  assert.ok(panel("Basic Details").hidden && !panel("Fees & Charges").hidden);
  // The fee's Date defaults to the Sanction Start Date (today, by default).
  assert.match(control("Start date").value, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(panel("Fees & Charges").querySelector('[aria-label="Date, fee 1"]').value, control("Start date").value);
  formTabs[0].click();
  await pause();
  assert.ok(!panel("Basic Details").hidden && panel("Fees & Charges").hidden);
  for (const gone of ["Customer ID", "Customer code", "Customer name", "Customer status", "Loan type", "Collateral category"])
    assert.ok(!labels.includes(gone), `${gone} should not be a label`);
  // BP number and name read together; the BP number is the value submitted.
  assert.equal(trigger("Customer").textContent, "1000000042 – Acme Infra Ltd");
  // The customer type follows the business partner's SAP category, read-only.
  assert.equal(control("Customer type").value, "Organization");
  assert.ok(control("Customer type").readOnly);
  await choose("Customer", "1000000001");
  assert.equal(control("Customer type").value, "Individual");
  await choose("Customer", "1000000042");
  // Three fields to a row, in its own grid.
  assert.ok(form.querySelector(".form-grid").classList.contains("cols-3"));
  set(control("Sanction Amount (₹)"), "1L");
  await pause();
  // Leaving the field rewrites the shorthand as the figure, in the field itself.
  control("Sanction Amount (₹)").dispatchEvent(
    new dom.window.FocusEvent("focusout", { bubbles: true }),
  );
  await pause();
  assert.equal(control("Sanction Amount (₹)").value, "1,00,000");
  // Penal interest is a percentage, required, capped at the server's 50%.
  const penal = control("Penal interest (%)");
  set(penal, "60");
  await pause();
  assert.match(field("Penal interest (%)").textContent, /more than 50%/);
  set(penal, "2");
  await pause();
  penal.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
  await pause();
  assert.equal(penal.value, "2%");
  // The three sections, collateral above the loan terms, each holding only its own fields.
  const sections = {};
  let current;
  for (const el of form.querySelector(".form-grid").children)
    if (el.tagName === "H3") sections[(current = el.textContent)] = [];
    else if (el.classList.contains("field"))
      sections[current].push(el.querySelector("span").textContent.replace(" *", ""));
    // A line of fields sharing one row (the amount, the dates and the penal interest).
    else if (el.classList.contains("form-row"))
      for (const f of el.querySelectorAll(".field")) sections[current].push(f.querySelector("span").textContent.replace(" *", ""));
  assert.deepEqual(sections, {
    "Customer and application details": ["Company code", "Customer", "Customer type"],
    // Only the max loan, total quantity and line count: no summed value or LTV.
    "Collateral details": ["Max loan amount (₹)", "Total quantity", "No. of collaterals"],
    "Loan application details": [
      "Sanction Amount (₹)",
      "Start date",
      "End date",
      "Penal interest (%)",
    ],
  });
  assert.deepEqual(
    [...form.querySelectorAll("h3")].map((h) => h.textContent),
    [
      "Customer and application details",
      "Collateral details",
      "Loan application details",
    ],
  );
  assert.equal(form.querySelectorAll(".field").length, 10);
  // Start date, End date and Penal interest on the Sanction Amount's row, the dates narrow.
  const row = form.querySelector(".form-row");
  assert.deepEqual(
    [...row.querySelectorAll(".field > span")].map((x) => x.textContent.replace(" *", "")),
    ["Sanction Amount (₹)", "Start date", "End date", "Penal interest (%)"],
  );
  // Each at its size on the shared scale (utils/fieldSize.js): the dates narrow.
  assert.deepEqual([...row.querySelectorAll(".field")].map((f) => f.dataset.size), ["md", "sm", "sm", "xs"]);
  // At the sanction form's width, the one every data-entry form shares (wide="form").
  assert.ok(form.closest(".modal").classList.contains("form"));
  // No company code is assumed: it starts empty, and each shows with its SAP name.
  assert.equal(trigger("Company code").textContent, "Select…");
  assert.equal((await openList("Company code"))[1].textContent, "2000 – NIIF Infra");
  await closeList();
  await choose("Company code", "2000");
  assert.ok(!field("Proposal date"));
  set(control("Start date"), "2026-09-25");
  set(control("End date"), "2026-09-01");
  await pause();
  assert.match(
    field("End date").textContent,
    /Cannot be before the start date/,
  );
  set(control("End date"), "2029-09-24");
  /* Collateral lines: the collateral type is SAP's product type and the security one
     of the collateral master's records, narrowed to that type; its LTV comes with it. */
  const line = (what, n) =>
    form.querySelector(`[aria-label="${what}, line ${n}"]`);
  const button = (text) =>
    [...form.querySelectorAll("button")].find((b) => b.textContent === text);
  const options = async (what, n) => {
    line(what, n).click();
    await until(() => doc.querySelector(".combo-panel [role=listbox]"));
    const shown = [...doc.querySelectorAll(".combo-panel [role=option]")].map((o) => o.textContent);
    doc.querySelector(".combo-panel").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await until(() => !doc.querySelector(".combo-panel"));
    return shown;
  };
  async function pick(what, n, text) {
    line(what, n).click();
    await until(() => doc.querySelector(".combo-panel [role=listbox]"));
    const option = [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.textContent.startsWith(text));
    assert.ok(option, `${what}, line ${n}: no option ${text}`);
    option.click();
    await until(() => !doc.querySelector(".combo-panel"));
  }
  await until(() => !line("Collateral type", 1).disabled);
  assert.ok(line("Security", 1).disabled);
  // The sanction form offers only Equity (23C) and Mutual Fund (23B), whatever else SAP lists.
  // With the code and its description (2026-10-29).
  assert.deepEqual(await options("Collateral type", 1), ["23C – Equity", "23B – Mutual Fund"]);
  await pick("Collateral type", 1, "23B");
  // That type's securities in the collateral master: class – name – ISIN. 200302 has
  // no LTV, so it is listed but flagged if chosen.
  assert.deepEqual(await options("Security", 1), [
    "200300 – Prime Industries 8.5% NCD – INE002A07018",
    "200301 – Acme Infra 9% NCD – INE009A07021",
    "200302 – Unlisted Debenture",
  ]);
  // No security, no LTV: it is never assumed.
  assert.equal(line("LTV %", 1).value, "");
  await pick("Security", 1, "200300");
  // The security's own LTV, which cannot be typed over.
  assert.equal(line("LTV %", 1).value, "50%");
  assert.ok(line("LTV %", 1).readOnly);
  set(line("Quantity", 1), "1000");
  // The collateral value is FSDB's price of the security's ISIN, and cannot be typed.
  await until(() => line("Collateral value", 1).value === "10,100");
  assert.equal(line("Collateral value", 1).value, "10,100");
  assert.ok(line("Collateral value", 1).readOnly);
  // Total value = quantity × collateral value: 1,000 × 10,100.
  assert.equal(line("Total value", 1).textContent, "1,01,00,000");
  // Max loan = total value × LTV: 1,01,00,000 × 50%.
  assert.equal(control("Max loan amount (₹)").value, "50,50,000");
  // Another security brings its LTV and its own FSDB price, and the max loan follows.
  await pick("Security", 1, "200301");
  assert.equal(line("LTV %", 1).value, "70%");
  await until(() => line("Collateral value", 1).value === "10,000");
  assert.equal(line("Collateral value", 1).value, "10,000");
  assert.equal(control("Max loan amount (₹)").value, "70,00,000");
  // A line without a security has no LTV, and blocks the save.
  button("Add collateral").click();
  await pause();
  await pick("Collateral type", 2, "23B");
  await pick("Security", 2, "200300");
  assert.equal(line("LTV %", 2).value, "50%");
  await until(() => line("Collateral value", 2).value === "10,100");
  // Another type empties the security, its LTV and its price: the old one is not of that type.
  await pick("Collateral type", 2, "23C");
  assert.equal(line("Security", 2).textContent, "Select…");
  assert.equal(line("LTV %", 2).value, "");
  assert.equal(line("Collateral value", 2).value, "");
  assert.equal(control("Max loan amount (₹)").value, "");
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => form.querySelector(".error")?.textContent.includes("Line 2"));
  assert.equal(state.proposals.length, 6);
  assert.deepEqual(await options("Security", 2), ["300000 – SBI 7% NCD 2030 – INE062A08215"]);
  await pick("Security", 2, "300000");
  assert.equal(line("LTV %", 2).value, "80%");
  await until(() => line("Collateral value", 2).value === "2,000");
  // The quantity is required on every line.
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => /Line 2: enter a quantity/.test(form.querySelector(".modal-body > .error")?.textContent));
  assert.equal(state.proposals.length, 6);
  set(line("Quantity", 2), "250.5");
  await pause();
  // A third line is added and then deleted by its checkbox.
  button("Add collateral").click();
  await pause();
  form.querySelector('[aria-label="Select collateral line 3"]').click();
  await pause();
  button("Delete selected").click();
  await pause();
  assert.ok(!line("Collateral type", 3));
  // The max loan is 1,000 × 10,000 × 70% + 250.5 × 2,000 × 80%; 1,250.5 units.
  assert.equal(control("Max loan amount (₹)").value, "74,00,800");
  assert.equal(control("Total quantity").value, "1,250.5");
  assert.equal(control("No. of collaterals").value, "2");
  for (const label of ["Max loan amount (₹)", "Total quantity", "No. of collaterals"])
    assert.ok(control(label).readOnly, label);
  // The collateral value and LTV totals are no longer shown.
  assert.ok(!field("Collateral value (₹)") && !field("LTV (%)"));
  form.dispatchEvent(
    new dom.window.Event("submit", { bubbles: true, cancelable: true }),
  );
  // Save and Initiate Pledging asks first (human, 2026-11-03): nothing is sent until confirmed.
  const confirmButton = () => [...doc.querySelectorAll("[role=dialog] button")].find((b) => b.textContent.trim() === "Confirm and Initiate Pledging");
  await until(() => confirmButton());
  assert.equal(sent, undefined);
  confirmButton().click();
  await until(() => state.proposals.length === 7);
  assert.equal(sent.initiatePledging, true);
  // The BP number, never its name, and loan type LAS with no loan type input.
  assert.equal(sent.partner, "1000000042");
  assert.equal(sent.loanType, "LAS");
  assert.equal(sent.customerId, undefined);
  assert.equal(sent.productId, undefined);
  // The untouched entry row, holding only its default date, is no fee: nothing sent, no block.
  assert.deepEqual(sent.fees, []);
  // Each security by its SAP key, with the master's LTV and FSDB's price as its value.
  assert.deepEqual(sent.collateralLines, [
    // SAP's codes are what a line saves: Mutual Fund is 23B, Equity is 23C.
    { productType: "23B", entitySet: "Bond", securityClass: "200301", quantity: 1000, collateralValue: 10000, ltvPercent: 70 },
    { productType: "23C", entitySet: "Bond", securityClass: "300000", quantity: 250.5, collateralValue: 2000, ltvPercent: 80 },
  ]);
  assert.equal(state.proposals[0].partner, "1000000042");
  assert.equal(state.proposals[0].partnerDesc, "Acme Infra Ltd");
  assert.equal(state.proposals[0].customerType, "Organization");
  assert.equal(state.proposals[0].loanType, "LAS");
  assert.equal(state.proposals[0].productId, "LAS01");
  // An unlinked partner becomes a draft LAS customer carrying the BP number.
  const linked = state.customers.find((c) => c.id === state.proposals[0].customerId);
  assert.equal(linked.sapCustomer, "1000000042");
  assert.equal(linked.type, "Corporate");
  assert.equal(linked.status, "Draft");
  // Only plain numbers reach the API.
  assert.equal(typeof sent.requested, "number");
  assert.equal(state.proposals[0].requested, 100000);
  assert.equal(state.proposals[0].companyCode, "2000");
  assert.equal(state.proposals[0].penalCharges, 2);
  assert.equal(state.proposals[0].collateralValue, 10501000);
  // The application's LTV is the blend: 74,00,800 ÷ 1,05,01,000.
  assert.equal(state.proposals[0].ltvPercent, 70.48);
  assert.equal(state.proposals[0].maxLoanAmount, 7400800);
  assert.deepEqual(
    state.proposals[0].collateralLines.map((l) => [
      l.securityClass,
      l.quantity,
      l.name,
      l.value,
      l.ltvPercent,
      l.maxLoanAmount,
    ]),
    [
      ["200301", 1000, "Acme Infra 9% NCD", 10000000, 70, 7000000],
      ["300000", 250.5, "SBI 7% NCD 2030", 501000, 80, 400800],
    ],
  );
  // Rate from the loan type's loan master entry, tenure from the dates.
  assert.equal(state.proposals[0].rate, 12);
  assert.equal(state.proposals[0].tenure, 36);
  assert.equal(state.proposals[0].stage, 10);
  // Saving opens the new application by its Application ID. It has no Sanction No
  // until the checker approves it (SAP's facility number).
  assert.equal(state.proposals[0].sanctionNo, "");
  await until(() =>
    doc
      .querySelector("[role=dialog]")
      ?.textContent.includes(state.proposals[0].id),
  );
  assert.match(doc.querySelector("[role=dialog]").textContent, /Pending sanction approval/);
  assert.ok(!doc.querySelector("[role=dialog] form"));
  doc.querySelector('button[aria-label="Close dialog"]').click();
  await until(() => !doc.querySelector("[role=dialog]"));
  dom.window.location.hash = "proposals";
  await until(() =>
    doc
      .querySelector(".sidebar nav button.active")
      ?.textContent.includes("Applications"),
  );
  [...doc.querySelectorAll(".table-link")]
    .find((b) => b.querySelector("b")?.textContent === state.proposals[0].id)
    .click();
  await until(() => doc.querySelector("[role=dialog]"));
  // No Approve for the maker, not even disabled (2026-10-28), and no Reject or Return; Edit instead.
  assert.ok(![...doc.querySelectorAll("[role=dialog] button")].some((b) => b.textContent.trim() === "Approve"), "no Approve for the maker");
  assert.ok([...doc.querySelectorAll("[role=dialog] button")].some((b) => b.textContent.trim() === "Edit"), "Edit on the pending application");
  assert.ok(![...doc.querySelectorAll("[role=dialog] button")].some((b) => /^(Reject|Pushback)$/.test(b.textContent.trim())));
  // The detail shows only what the Maker entered, in titled sections, in the form's order
  // (collateral above the loan terms); fields with no value are left out.
  const detail = doc.querySelector("[role=dialog]").textContent;
  assert.deepEqual(
    [...doc.querySelectorAll("[role=dialog] .detail-section > h3")].map((h) => h.textContent),
    ["Application", "Customer", "Collateral", "Loan terms"],
  );
  assert.ok(![...doc.querySelectorAll("[role=dialog] .details-grid dd")].some((d) => d.textContent.trim() === "—"), "no empty fields");
  // A few collateral lines: no search, export or pager inside the pop-up.
  assert.ok(!doc.querySelector("[role=dialog] .detail-section .table-tools"));
  // Each security with its SAP class and ISIN in their own columns, under the product type chosen.
  // The product type by its description alone (2026-11-12).
  assert.match(detail, /Mutual FundAcme Infra 9% NCD200301INE009A070211,000\.00/);
  assert.match(detail, /EquitySBI 7% NCD 2030300000INE062A08215/);
  assert.doesNotMatch(
    detail,
    /Sanction limit|Confirmed drawing power|Outstanding|Available to draw|Repayment schedule|Facility activity/,
  );
  doc.querySelector('button[aria-label="Close dialog"]').click();
  await until(() => !doc.querySelector("[role=dialog]"));
  // The Approved tab lists the sample sanction records; the new application is not sanctioned yet.
  [...doc.querySelectorAll(".tabs button")]
    .find((b) => b.textContent.startsWith("Approved"))
    .click();
  await until(() =>
    // Only approved sanctions: the five sample records. Applications not yet approved
    // (seed P2026-004/005/006 and the one just raised) stay on the Applications tab.
    doc.querySelector(".table-count")?.textContent.includes("5 Records"),
  );
  // No source notice above the table (removed 2026-10-28: it took space and said nothing to act on).
  assert.doesNotMatch(doc.body.textContent, /Sample sanction records/);
  [...doc.querySelectorAll(".table-link")]
    // A sample sanction.
    .find((b) => b.textContent.startsWith("SAN-2026-"))
    .click();
  await until(() =>
    doc
      .querySelector("[role=dialog]")
      ?.textContent.includes("Interest / security details"),
  );
  assert.deepEqual(errors, []);
  dom.window.close();
});

/*
 * Spec §5.3 from the operator's side: an operations user must be able to finish onboarding
 * from the customer detail modal. Before this, the tiles and the filter told operations
 * which customers were waiting and the modal offered them nothing to do about it.
 */
/* Skipped while Reports & audit shows the DPD / Ageing Report only (human, 2026-10-15):
   the customer modal opens from the List of customers report, the one way to it, and the
   human accepted losing that way until the other reports return. Unskip with them. */
test.skip("operations approves and rejects a verified customer from the customer modal", async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  vc.on("error", (e) => errors.push(String(e)));
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    {
      url: "http://localhost/#customers",
      runScripts: "outside-only",
      pretendToBeVisual: true,
      virtualConsole: vc,
    },
  );
  const state = seed();
  // A customer walked to "Verified" by a different maker and checker, so the four-eyes
  // rule on the operations gate is satisfied.
  const maker = { username: "maker", role: "maker" };
  const checker = { username: "checker", role: "checker" };
  const created = command(state, maker, "customerCreate", {
    name: "Operations Gate Ltd",
    pan: "AAACG1234Q",
    type: "Corporate",
    email: "ops-gate@example.com",
    phone: "9876500066",
    address: "5 Gate Road",
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400005",
    dematBank: "Wire Bank",
    dpId: "IN300066",
    dematId: "10000066",
  });
  command(state, maker, "customerDedupe", { id: created.id });
  for (const type of ["PAN", "Address proof", "COI", "MOA"])
    command(state, maker, "documentAdd", {
      id: created.id,
      name: `${type}.pdf`,
      type,
      mime: "application/pdf",
      content: Buffer.from("%PDF-1.4 test").toString("base64"),
    });
  command(state, maker, "customerSubmit", { id: created.id });
  command(state, checker, "customerApprove", { id: created.id });
  const customer = () => state.customers.find((c) => c.id === created.id);
  assert.equal(customer().status, "Verified");

  const user = { username: "operations", role: "operations" };
  dom.window.fetch = async (url, init) => {
    let data;
    try {
      if (url === "/api/me") data = { user };
      else if (url === "/api/state") data = snapshot(state);
      else if (url === "/api/sanctions") data = readSanctions(state);
      else if (url === "/api/command") {
        const b = JSON.parse(init.body);
        const next = structuredClone(state);
        // The business partner SAP creates on an operations approval, as prepareCommand passes it.
        const pre = b.action === "customerOpsApprove" ? { sapCustomer: "0700000999" } : undefined;
        data = command(next, user, b.action, b.payload, pre);
        Object.assign(state, next);
      } else throw new Error("Unknown API path");
      return { ok: true, json: async () => data };
    } catch (e) {
      return { ok: false, json: async () => ({ error: e.message }) };
    }
  };
  dom.window.eval(await appBundle());
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn) {
    for (let i = 0; i < 50; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(
      "DOM state not reached: " +
        dom.window.document.body.textContent.slice(0, 800),
    );
  }
  const doc = dom.window.document;
  const openCustomer = async () => {
    // Customer onboarding is the approval queue now; a customer record opens from the report.
    dom.window.location.hash = "reports";
    await until(() =>
      doc
        .querySelector(".sidebar nav button.active")
        ?.textContent.includes("Reports"),
    );
    await until(() =>
      [...doc.querySelectorAll(".table-link")].some(
        (b) => b.textContent === created.id,
      ),
    );
    [...doc.querySelectorAll(".table-link")]
      .find((b) => b.textContent === created.id)
      .click();
    await until(() => doc.querySelector("[role=dialog]"));
  };
  const button = (label) =>
    [...doc.querySelectorAll("[role=dialog] button")].find(
      (b) => b.textContent === label,
    );

  await until(() => doc.querySelector(".sidebar"));
  await openCustomer();
  assert.ok(button("Approve for operations"), "no operations approval action");
  assert.ok(button("Reject for operations"), "no operations rejection action");

  // A rejection reason shorter than five characters is refused, and the server's own
  // sentence is what the operator is shown.
  button("Reject for operations").click();
  await until(() => doc.querySelector("[role=dialog] form"));
  // The remarks are a multi-line box.
  const reason = doc.querySelector("[role=dialog] form textarea");
  assert.ok(reason, "no remarks box");
  assert.match(doc.querySelector("[role=dialog] form").textContent, /Rejection remarks/);
  Object.getOwnPropertyDescriptor(
    dom.window.HTMLTextAreaElement.prototype,
    "value",
  ).set.call(reason, "no");
  reason.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await pause();
  doc
    .querySelector("[role=dialog] form")
    .dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
  await until(() =>
    /at least five characters/i.test(
      doc.querySelector("[role=dialog] .error")?.textContent || "",
    ),
  );
  assert.equal(
    customer().status,
    "Verified",
    "a refused rejection must not move the customer",
  );

  // The same form with a real reason returns the customer to the maker.
  Object.getOwnPropertyDescriptor(
    dom.window.HTMLTextAreaElement.prototype,
    "value",
  ).set.call(reason, "documents do not match PAN");
  reason.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await pause();
  doc
    .querySelector("[role=dialog] form")
    .dispatchEvent(
      new dom.window.Event("submit", { bubbles: true, cancelable: true }),
    );
  await until(() => customer().status === "Draft");
  assert.equal(customer().verifiedBy, "");
  // The remarks are kept on the customer for the maker, with who and when.
  assert.deepEqual(
    [customer().opsRejectionReason, customer().opsRejectedBy],
    ["documents do not match PAN", "operations"],
  );

  // Walk it back to Verified and approve it through the modal instead.
  command(state, maker, "customerDedupe", { id: created.id });
  command(state, maker, "customerSubmit", { id: created.id });
  command(state, checker, "customerApprove", { id: created.id });
  await until(() => !doc.querySelector("[role=dialog]"));
  await openCustomer();
  button("Approve for operations").click();
  await until(() => customer().status === "Ops approved");
  assert.equal(customer().opsApprovedBy, "operations");
  // The business partner SAP created (prepareCommand's answer).
  assert.equal(customer().sapCustomer, "0700000999");
  assert.deepEqual(errors, []);
  dom.window.close();
});

/* No fallback list: when SAP cannot answer, the form says why and will not save. */
test("the application form shows an SAP list failure and refuses to save", async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => errors.push(e.message));
  const dom = new JSDOM(
    '<!doctype html><html><body><div id="root"></div></body></html>',
    { url: "http://localhost/#overview", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc },
  );
  const state = seed();
  const user = { username: "maker", role: "maker" };
  const commands = [];
  dom.window.fetch = async (url) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sanctions") return ok(readSanctions(state));
    if (url === "/api/sap/company-codes") return ok({ records: [] });
    if (url === "/api/sap/business-partners")
      return { ok: false, json: async () => ({ error: "SAP could not be reached, so the customer list could not be loaded." }) };
    if (url === "/api/sap/product-types") return ok({ records: [{ code: "01A", name: "Stocks" }] });
    if (url === "/api/sap/collateral-master")
      return { ok: false, json: async () => ({ error: "SAP could not be reached, so the Bond list could not be loaded." }) };
    if (url === "/api/command") commands.push(url);
    return { ok: false, json: async () => ({ error: "Unknown API path" }) };
  };
  dom.window.eval(await appBundle());
  const doc = dom.window.document;
  const until = async (fn) => {
    for (let i = 0; i < 50; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 30));
    }
    throw new Error("DOM state not reached: " + doc.body.textContent.slice(0, 500));
  };
  // New application is on Applications & sanctions (the Overview has none).
  await until(() => [...doc.querySelectorAll(".sidebar nav button")].some((b) => b.textContent === "Applications & sanctions"));
  [...doc.querySelectorAll(".sidebar nav button")].find((b) => b.textContent === "Applications & sanctions").click();
  await until(() => [...doc.querySelectorAll("button")].some((b) => b.textContent === "New application"));
  [...doc.querySelectorAll("button")].find((b) => b.textContent === "New application").click();
  await until(() => doc.querySelector("[role=dialog] form"));
  const form = doc.querySelector("[role=dialog] form");
  const field = (label) =>
    [...form.querySelectorAll(".field")].find((f) => f.querySelector("span").textContent.replace(" *", "") === label);
  await until(() => /could not be reached/.test(field("Customer").textContent));
  assert.match(field("Company code").textContent, /SAP returned no company codes/);
  assert.ok(field("Customer").querySelector(".combo-trigger").disabled, "no fallback customers");
  // The collateral master failed too: it says so, and no security can be chosen.
  await until(() => /the Bond list could not be loaded/.test(form.textContent));
  const security = form.querySelector('[aria-label="Security, line 1"]');
  assert.ok(security.disabled);
  assert.equal(security.textContent, "Unavailable");
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
  await until(() => form.querySelector(".modal-body > .error"));
  assert.match(form.querySelector(".modal-body > .error").textContent, /Company code: SAP returned no company codes/);
  assert.equal(commands.length, 0);
  assert.deepEqual(errors, []);
  dom.window.close();
});

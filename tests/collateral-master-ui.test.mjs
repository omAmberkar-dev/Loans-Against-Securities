import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "./helpers/sample-workspace.mjs";
import { snapshot, command } from "../server/services/index.mjs";
import { ENTITY_LIMITS } from "../server/integrations/sap/security-class.mjs";

/*
 * The Collateral master maintenance tab in an in-memory DOM: where it sits, its list with
 * the form in the shared dialog (as "New application"), and create → search → filter →
 * edit → delete through the API boundary, with
 * SAP stood in for by the fetch stub below. Not a visual check.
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

test("collateral master: tab placement, dialog form, ISIN check, create, search, filter, edit and delete", async () => {
  const vc = new VirtualConsole();
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#overview",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: vc,
  });
  const state = seed();
  const user = { username: "maker", role: "maker" };
  // SAP's security classes, as GET /api/sap/collateral-master shapes them.
  const sap = [
    { id: "InvestmentCertificate/300000", entitySet: "InvestmentCertificate", entityLabel: "Investment certificate", securityClass: "300000", productType: "23B", shortName: "SBI Overnight F", longName: "SBI Overnight Fund", issuer: "0700000456", issuerName: "ABC PVT.LTD", issueStart: "2026-04-20", nominalValue: 1000000, currency: "INR", status: "1", isin: "", ltvPercent: null },
  ];
  const commands = [];
  let release;
  dom.window.fetch = async (url, init) => {
    let data;
    try {
      if (url === "/api/me") data = { user };
      else if (url === "/api/state") data = snapshot(state);
      else if (url === "/api/sap/product-types")
        data = { records: [{ code: "23C", name: "Collateral: Equity", label: "Equity", creatable: true, entitySet: "Stock", entityLabel: "Stock" }, { code: "23B", name: "Collateral: Mutual Funds", label: "Mutual Fund", creatable: true, entitySet: "InvestmentCertificate", entityLabel: "Investment certificate" }] };
      else if (url === "/api/sap/business-partners")
        data = { records: [{ partner: "0700000046", name: "Motherson Group LTD", category: "2", customerType: "Organization" }] };
      else if (url === "/api/sap/collateral-master") data = { records: structuredClone(sap) };
      else if (url === "/api/command") {
        const b = JSON.parse(init.body);
        commands.push(b);
        // SAP takes a moment on a create, long enough for a second click to land.
        if (b.action === "collateralMasterCreate") await new Promise((r) => (release = r));
        const record =
          b.action === "collateralMasterCreate"
            ? { entitySet: "Stock", securityClass: "200300" }
            : { entitySet: b.payload.entitySet, securityClass: b.payload.securityClass };
        const next = structuredClone(state);
        const r = command(next, user, b.action, b.payload, { record, limits: ENTITY_LIMITS[record.entitySet] });
        Object.assign(state, next);
        const own = state.collateralMaster?.find((x) => x.id === r.id);
        if (b.action === "collateralMasterDelete") sap.splice(sap.findIndex((x) => x.id === r.id), 1);
        else {
          const row = { id: r.id, entitySet: record.entitySet, entityLabel: "Stock", securityClass: record.securityClass, productType: b.payload.productType, shortName: b.payload.longName.slice(0, 15), longName: b.payload.longName, issuer: b.payload.issuer, issuerName: "Motherson Group LTD", issueStart: b.payload.issueStart, nominalValue: b.payload.nominalValue, currency: "INR", status: "0", isin: own.isin, ltvPercent: own.ltvPercent };
          const i = sap.findIndex((x) => x.id === r.id);
          if (i >= 0) sap[i] = row;
          else sap.push(row);
        }
        data = { ok: true, ...r, securityClass: record.securityClass, message: `Collateral created in SAP: security class ${record.securityClass} (Stock, 23C).` };
      } else throw new Error("Unknown API path " + url);
      return { ok: true, json: async () => data };
    } catch (e) {
      return { ok: false, json: async () => ({ error: e.message }) };
    }
  };
  dom.window.eval(await appBundle());
  const doc = dom.window.document;
  const pause = () => new Promise((r) => setTimeout(r, 30));
  async function until(fn, what = "") {
    // Generous: the suite builds several bundles in parallel.
    for (let i = 0; i < 250; i++) {
      if (fn()) return;
      await pause();
    }
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 600));
  }
  const setValue = (el, value) => {
    const proto = el.tagName === "SELECT" ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new dom.window.Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  };
  const dialog = () => doc.querySelector("[role=dialog]");
  const field = (label) =>
    [...(dialog()?.querySelectorAll(".field") || [])].find((f) => f.querySelector("span").textContent.replace(" *", "") === label)?.querySelector("input,select");
  /* A Combo: its trigger in the field, its list drawn in document.body. */
  const combo = (label) =>
    [...(dialog()?.querySelectorAll(".field") || [])]
      .find((f) => f.querySelector("span").textContent.replace(" *", "") === label)
      ?.querySelector(".combo-trigger");
  async function pick(label, text) {
    combo(label).click();
    await until(() => doc.querySelector(".combo-panel [role=listbox]"), label + " list");
    const option = [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.textContent.startsWith(text));
    assert.ok(option, label + ": no option " + text);
    option.click();
    await until(() => !doc.querySelector(".combo-panel"), label + " list closed");
  }
  const list = () => doc.querySelector(".panel");
  const tableText = () => list()?.querySelector("tbody")?.textContent || "";
  const buttonNamed = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const submitDialog = () =>
    dialog().querySelector("form").dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));

  // The tab comes straight after Customer onboarding.
  await until(() => doc.querySelector(".sidebar nav"), "sidebar");
  const nav = [...doc.querySelectorAll(".sidebar nav button")].map((b) => b.textContent.trim());
  const at = nav.findIndex((t) => t.includes("Customer onboarding"));
  assert.ok(nav[at + 1].includes("Collateral master maintenance"), nav.join(" | "));

  dom.window.location.hash = "collateralmaster";
  await until(() => tableText().includes("300000"), "SAP list");
  // The page is the list; the form opens in the dialog, as "New application" does.
  assert.equal(doc.querySelectorAll(".panel").length, 1);
  assert.equal(list().querySelector("h3").textContent, "Collateral master records");
  assert.ok(list().querySelector(".data-table"));
  assert.equal(dialog(), null);
  assert.doesNotMatch(doc.querySelector("main").textContent, /Approve|Checker|Pending approval|Submit for approval/);
  // The security class is a hotspot: it opens the record's details.
  const hotspot = list().querySelector("tbody tr .table-link");
  assert.equal(hotspot.textContent, "300000");
  hotspot.click();
  await until(() => dialog()?.textContent.includes("Security class 300000"), "details dialog");
  const detail = dialog().textContent;
  for (const shown of ["SBI Overnight Fund", "23B – Mutual Fund", "Investment certificate", "700000456 – ABC PVT.LTD", "20-04-2026", "10,00,000.00 INR"])
    assert.ok(detail.includes(shown), shown);
  // No ISIN or LTV kept yet: "Not set", never an assumed value.
  assert.match(detail, /ISINNot setLTV \(%\)Not set/);
  assert.equal(dialog().querySelector("form"), null);
  // Read-only: Edit and Delete stay on the row, and SAP's status code is not shown.
  assert.deepEqual([...dialog().querySelectorAll("button")].map((b) => b.textContent.trim()), ["", "700000456", "Close"]);
  assert.doesNotMatch(detail, /Status/);
  // The hotspot and the row actions say what they do.
  assert.equal(hotspot.dataset.tip, "Open details");
  buttonNamed(dialog(), "Close").click();
  await until(() => !dialog(), "details closed");
  // Empty columns are left out (no row has an ISIN or LTV yet); the actions column stays.
  const heads = [...list().querySelectorAll("thead th")].map((th) => th.textContent);
  assert.ok(!heads.includes("ISIN") && !heads.includes("LTV (%)"), heads.join());
  assert.ok(heads.includes("Actions"), heads.join());
  assert.equal(buttonNamed(list(), "Edit").dataset.tip, "Change this security class in SAP");
  assert.equal(buttonNamed(list(), "Delete").dataset.tip, "Flag this security class for deletion in SAP");
  buttonNamed(list(), "New collateral").click();
  await until(() => dialog()?.querySelector("form"), "dialog form");
  assert.ok(dialog().textContent.includes("New collateral"));
  assert.deepEqual(
    [...dialog().querySelectorAll(".field > span")].map((s) => s.textContent.replace(" *", "")),
    ["Product type", "ISIN", "Nominal value (₹)", "Issuer", "Issue start", "Long name", "LTV (%)"],
  );
  // Three to a row: the issuer above the long name, each across two columns; the long name at SAP's length.
  assert.ok(combo("Issuer").closest(".field").classList.contains("span-2"));
  assert.ok(field("Long name").closest(".field").classList.contains("span-2"));
  assert.equal(field("Long name").maxLength, 60);

  // Create, with the shorthand amount; a double submit sends one request.
  await until(() => combo("Product type") && !combo("Product type").disabled && !combo("Issuer").disabled, "pick lists");
  // The list opens under the field, outside the dialog's <label>, and closes on Esc
  // without closing the dialog.
  combo("Product type").click();
  await until(() => doc.querySelector(".combo-panel"), "product type list");
  assert.ok(!dialog().contains(doc.querySelector(".combo-panel")), "the list is drawn in document.body");
  assert.equal(combo("Product type").getAttribute("aria-expanded"), "true");
  doc.querySelector(".combo-panel").dispatchEvent(new dom.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !doc.querySelector(".combo-panel"), "list closed on Esc");
  assert.ok(dialog(), "Esc closed the list, not the dialog");
  // Submitting with nothing picked names the empty list.
  submitDialog();
  await pause();
  assert.match(dialog().querySelector(".error").textContent, /Product type: Select one/);
  await pick("Product type", "23C");
  setValue(field("Nominal value (₹)"), "2.5Cr");
  setValue(field("Long name"), "Prime Industries 8.5% NCD 2029");
  await pick("Issuer", "700000046");
  setValue(field("Issue start"), "2026-10-01");
  setValue(field("LTV (%)"), "50");
  // A letter as the check digit blocks the save; its error shows once Submit is clicked
  // (human, 2026-11-03: not while typing), and goes as soon as the ISIN is entered again.
  setValue(field("ISIN"), "INE002A0104T");
  await pause();
  assert.equal(field("ISIN").closest(".field").querySelector("[role=alert]"), null);
  submitDialog();
  await pause();
  assert.match(field("ISIN").closest(".field").querySelector("[role=alert]").textContent, /check digit and must be a number/);
  assert.equal(commands.length, 0);
  assert.match(dialog().querySelector(".error").textContent, /ISIN/);
  // A check digit that differs from the standard's: a red caution once the field is left
  // (2026-10-29), which does not block the save.
  const leave = () => field("ISIN").dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
  setValue(field("ISIN"), "INE002A01045");
  leave();
  await pause();
  const isinNotes = () => [...field("ISIN").closest(".field").querySelectorAll("small")].map((x) => [x.className, x.textContent]);
  assert.deepEqual(isinNotes().map(([c]) => c), ["warn-text"]);
  assert.match(isinNotes()[0][1], /gives 2 for INE002A0104/);
  // A valid ISIN no other class holds: nothing at all under the field.
  setValue(field("ISIN"), "INE002A01018");
  leave();
  await pause();
  assert.deepEqual(isinNotes(), []);
  await pause();
  // The product type shows with SAP's name.
  assert.equal(combo("Product type").textContent, "23C – Equity");
  assert.equal(combo("Issuer").textContent, "700000046 – Motherson Group LTD");
  const form = dialog().querySelector("form");
  submitDialog();
  submitDialog();
  await until(() => commands.length === 1 && release, "create request");
  await pause();
  assert.equal(commands.length, 1, "one create request for two submits");
  assert.equal(form.querySelector("button:not([type=button])").textContent, "Saving…");
  // While SAP has not answered, the footer says what the dialog is waiting for.
  assert.match(form.querySelector(".modal-foot [role=status]").textContent, /Waiting for SAP/);
  assert.deepEqual(commands[0], {
    action: "collateralMasterCreate",
    payload: { productType: "23C", nominalValue: 25000000, longName: "Prime Industries 8.5% NCD 2029", issuer: "0700000046", issueStart: "2026-10-01", isin: "INE002A01018", ltvPercent: 50 },
  });
  release();
  // SAP answered: the dialog closes, the toast names the class, and it is listed first.
  await until(() => !dialog() && tableText().includes("200300"), "new row");
  assert.match(doc.querySelector(".toast").textContent, /security class 200300/);
  await until(() => /200300/.test(list().querySelector("tbody tr").textContent), "listed first");
  assert.match(tableText(), /INE002A01018/);
  // A fresh "New collateral" opens empty.
  buttonNamed(list(), "New collateral").click();
  await until(() => field("Long name"), "empty dialog");
  assert.equal(field("Long name").value, "");
  buttonNamed(dialog(), "Cancel").click();
  await until(() => !dialog(), "dialog closed");

  // Search (ISIN is LAS's, so this is the table's own search), filter and reset.
  setValue(list().querySelector(".search input"), "ine002");
  await pause();
  assert.equal(list().querySelectorAll("tbody tr").length, 1);
  setValue(list().querySelector(".search input"), "");
  setValue(list().querySelector("select[aria-label='Filter product types']"), "23B");
  await pause();
  assert.deepEqual([...list().querySelectorAll("tbody tr")].map((r) => r.querySelector("b").textContent), ["300000"]);
  buttonNamed(list(), "Clear filters").click();
  await pause();
  assert.equal(list().querySelectorAll("tbody tr").length, 2);

  // Edit opens the same form, loaded with the record; the product type is fixed.
  const rowButton = (securityClass, label) =>
    [...list().querySelectorAll("tbody tr")].find((r) => r.textContent.includes(securityClass)).querySelector(`.row-actions button:${label === "Edit" ? "first" : "last"}-child`);
  rowButton("200300", "Edit").click();
  await until(() => dialog()?.textContent.includes("Edit security class 200300") && field("ISIN"), "edit dialog");
  assert.equal(field("Product type").readOnly, true);
  // Fixed on edit, shown with its description (2026-10-29).
  assert.equal(field("Product type").value, "23C – Equity");
  assert.equal(field("ISIN").value, "INE002A01018");
  setValue(field("LTV (%)"), "45");
  await pause();
  assert.ok(buttonNamed(dialog(), "Update collateral"));
  submitDialog();
  await until(() => commands.length === 2, "update request");
  assert.equal(commands[1].action, "collateralMasterUpdate");
  assert.equal(commands[1].payload.securityClass, "200300");
  assert.equal(commands[1].payload.entitySet, "Stock");
  assert.equal(commands[1].payload.ltvPercent, 45);
  await until(() => !dialog(), "edit dialog closed");

  // Delete asks first, then the row leaves the list.
  rowButton("200300", "Delete").click();
  await until(() => dialog(), "confirmation");
  [...dialog().querySelectorAll("button")].find((b) => b.textContent.includes("Delete collateral")).click();
  await until(() => commands.length === 3 && !tableText().includes("200300"), "deleted");
  assert.deepEqual(commands[2], { action: "collateralMasterDelete", payload: { entitySet: "Stock", securityClass: "200300" } });
  dom.window.close();
});

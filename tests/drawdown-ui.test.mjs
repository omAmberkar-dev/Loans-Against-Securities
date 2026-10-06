import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { seed } from "../server/db/seed.mjs";
import { snapshot, command } from "../server/services/index.mjs";

/*
 * "Request drawdown" on Loans & Drawdowns, in an in-memory DOM: the popup narrows
 * company code → product category → customer → sanction, fills the drawdown terms from
 * the sanction, shows its collateral from the collateral master, caps the amount at what
 * the sanction may still draw, and sends one drawdownRequest. Not a visual check.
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

const today = new Date().toISOString().slice(0, 10);
const nextYear = `${Number(today.slice(0, 4)) + 1}${today.slice(4)}`;

test("Request drawdown: an approved SAP sanction, its terms and collateral, one request", async () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/#loans",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  const state = seed();
  const user = { username: "maker", role: "maker" };
  /* An application the checker approved in live mode (stage 31): SAP's company code,
     business partner and Sanction No, and one collateral line from the collateral
     master — 12 units at ₹400 and 50% LTV, a max loan of ₹2,400. Nothing pledged yet. */
  const p = state.proposals.find((x) => x.id === "P2026-004");
  Object.assign(p, {
    stage: 31,
    companyCode: "1000",
    partner: "0700000461",
    partnerDesc: "UTI Mutual Fund House",
    sanctionNo: "100447",
    sanctionName: "UTI line",
    sanction: 2000,
    requested: 2000,
    rate: 9,
    frequency: "Quarterly",
    repayment: "Bullet",
    startDate: today,
    endDate: nextYear,
    approvedBy: "checker",
    collateralLines: [
      { productType: "26B", entitySet: "InvestmentCertificate", securityClass: "300065", quantity: 12, unitValue: 400, value: 4800, ltvPercent: 50, maxLoanAmount: 2400 },
    ],
  });
  state.collateral = state.collateral.filter((c) => c.proposalId !== p.id);
  const requests = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/sap/collateral-master")
      return ok({
        records: [
          { id: "InvestmentCertificate/300065", entitySet: "InvestmentCertificate", securityClass: "300065", productType: "26B", longName: "UTI NEW MF", isin: "EU002A010235", issuer: "0700000461", issuerName: "UTI Mutual Fund House", ltvPercent: 50, lendable: true },
        ],
      });
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      requests.push(b);
      try {
        const id = command(state, user, b.action, b.payload);
        return ok({ ok: true, id });
      } catch (e) {
        return { ok: false, json: async () => ({ error: e.message }) };
      }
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
    throw new Error(`Not reached ${what}: ` + doc.body.textContent.slice(0, 500));
  }
  const dialog = () => doc.querySelector("[role=dialog]");
  const field = (label) =>
    [...dialog().querySelectorAll(".field")].find((f) => f.querySelector("span").textContent.replace(" *", "") === label);
  const trigger = (label) => field(label).querySelector(".combo-trigger");
  const input = (label) => field(label).querySelector("input");
  const type = (label, value) => {
    const el = input(label);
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
  const choose = async (label, value) => {
    trigger(label).click();
    await until(() => doc.querySelector(".combo-panel [role=listbox]"), label + " list");
    const option = [...doc.querySelectorAll(".combo-panel [role=option]")].find((o) => o.dataset.value === value);
    assert.ok(option, `${label}: no option ${value}`);
    option.click();
    await until(() => !doc.querySelector(".combo-panel"), label + " closed");
    await pause();
  };

  // The button on the Loans & tranches panel opens the popup over the page.
  await until(() => [...doc.querySelectorAll("button")].some((b) => b.textContent === "Request drawdown"), "Request drawdown button");
  [...doc.querySelectorAll("button")].find((b) => b.textContent === "Request drawdown").click();
  await until(() => dialog(), "drawdown popup");
  assert.match(dialog().textContent, /Request a drawdown/);
  assert.ok(doc.querySelector(".page-title, h1"), "the page stays behind the popup");

  // Each list narrows on the pick above it; picking a company code clears what was below.
  const codes = await optionsOf("Company code");
  assert.ok(codes.some(([v, t]) => v === "1000" && t === "1000"));
  assert.ok(trigger("Product category").disabled || (await optionsOf("Product category")).length === 0);
  await choose("Company code", "1000");
  assert.deepEqual(await optionsOf("Product category"), [["LAS01", "Credit Line · Regular"]]);
  await choose("Product category", "LAS01");
  assert.deepEqual(await optionsOf("Customer details"), [[p.customerId, "700000461 – UTI Mutual Fund House"]]);
  await choose("Customer details", p.customerId);
  assert.deepEqual(await optionsOf("Sanction details"), [[p.id, "100447 – UTI line"]]);
  await choose("Sanction details", p.id);

  // The sanction's terms fill the drawdown details; each can still be changed.
  assert.equal(input("Drawdown start date").value, today);
  assert.equal(input("Drawdown end date").value, nextYear);
  assert.equal(input("Interest rate (%)").value, "9%");
  assert.equal(trigger("Frequency").textContent, "Quarterly");
  assert.equal(trigger("Interest calc. method").textContent, "Actual / 365");
  assert.equal(trigger("Repayment type").textContent, "Bullet");
  assert.equal(trigger("Interest category").textContent, "Fixed");

  // Its collateral, from the collateral master and the saved line, read-only.
  const table = dialog().querySelector('table[aria-label="Sanction collateral"]');
  const cells = [...table.querySelectorAll("tbody td")].map((td) => td.textContent);
  assert.deepEqual(cells, ["300065 – UTI NEW MF", "26B", "EU002A010235", "UTI Mutual Fund House", "12", "400", "4,800", "50%", "2,400"]);
  assert.equal(table.querySelectorAll("input").length, 0, "nothing in it can be typed");
  // 12 × 400 = 4,800 at 50% → 2,400; the sanction (2,000) is lower, so 2,000 can be drawn.
  assert.equal(input("Total collateral value (₹)").value, "₹4,800");
  assert.equal(input("Max eligible loan amount (₹)").value, "₹2,400");
  assert.equal(input("Available to draw (₹)").value, "₹2,000");
  assert.ok(input("Max eligible loan amount (₹)").readOnly);

  // Validation: an end before the start, a rate of 0, an amount above what is available.
  type("Drawdown end date", "2000-01-01");
  await pause();
  assert.match(field("Drawdown end date").textContent, /Cannot be before the start date/);
  type("Drawdown end date", nextYear);
  type("Interest rate (%)", "0");
  await pause();
  assert.match(field("Interest rate (%)").textContent, /Must be above 0%/);
  type("Interest rate (%)", "9");
  type("Drawdown amount (₹)", "2.5K");
  await pause();
  assert.match(field("Drawdown amount (₹)").textContent, /Cannot exceed the ₹2,000 this sanction may still draw/);
  const submit = [...dialog().querySelectorAll("button")].find((b) => b.textContent === "Create drawdown");
  submit.click();
  await pause();
  assert.equal(requests.length, 0, "nothing is sent while a field is wrong");

  // "1.5K" is ₹1,500: one request, with the terms and no collateral (the server has it).
  type("Drawdown amount (₹)", "1.5K");
  type("Beneficiary / bank reference", "UTR-1");
  await pause();
  submit.click();
  submit.click();
  await until(() => requests.length === 1 && !dialog(), "request sent and popup closed");
  await pause();
  assert.equal(requests.length, 1, "a double click sends one request");
  assert.deepEqual(requests[0], {
    action: "drawdownRequest",
    payload: {
      companyCode: "1000",
      productId: "LAS01",
      customerId: p.customerId,
      proposalId: p.id,
      startDate: today,
      endDate: nextYear,
      amount: 1500,
      interestCategory: "Fixed",
      rate: 9,
      frequency: "Quarterly",
      interestCalc: "Actual / 365",
      repayment: "Bullet",
      reference: "UTR-1",
    },
  });
  const r = state.requests.find((x) => x.type === "Drawdown" && x.proposalId === p.id);
  assert.equal(r.status, "Pending");
  assert.equal(r.terms.rate, 9);
  await until(() => /Saved successfully/.test(doc.body.textContent), "success notice");
  dom.window.close();
});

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

test("maker: a pending application has Edit and no Approve; the save names SAP's number as sent", async (t) => {
  const { dom, doc, until, type } = page("http://localhost/#proposals");
  t.after(() => dom.window.close());
  const state = seed();
  const user = { username: "maker", role: "maker" };
  const p = state.proposals.find((x) => x.id === "P2026-006");
  assert.equal(p.stage, 10);
  // SAP's serial number, leading zeros and all.
  Object.assign(p, { sapSrNo: "0000100047", companyCode: "9990" });
  const requests = [];
  dom.window.fetch = async (url, init) => {
    const ok = (data) => ({ ok: true, json: async () => data });
    if (url === "/api/me") return ok({ user });
    if (url === "/api/state") return ok(snapshot(state));
    if (url === "/api/command") {
      const b = JSON.parse(init.body);
      requests.push(b);
      command(state, user, b.action, b.payload);
      return ok({
        ok: true,
        id: p.id,
        srNo: p.sapSrNo,
        message: `Application updated successfully. SAP Sanction Request No.: ${p.sapSrNo}. It is still waiting for the checker's approval.`,
      });
    }
    return ok({ records: [] });
  };
  dom.window.eval(await bundle({ entryPoints: ["src/main.jsx"] }));
  const dialogs = () => [...doc.querySelectorAll("[role=dialog]")];
  const button = (root, text) => [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === text);
  const link = () => [...doc.querySelectorAll(".table-link")].find((b) => b.querySelector("b")?.textContent === p.sapSrNo);
  await until(link, "applications list");
  link().click();
  await until(() => dialogs().length === 1, "review dialog");
  const review = dialogs()[0];
  assert.ok(!button(review, "Approve"), "no Approve for the maker, not even disabled");
  const edit = button(review, "Edit");
  assert.ok(edit, "Edit on a pending application");
  edit.click();
  await until(() => dialogs().some((d) => /Edit application 0000100047/.test(d.textContent)), "edit form");
  const form = dialogs().find((d) => /Edit application/.test(d.textContent));
  const amount = form.querySelector('[data-field="requested"] input');
  // Opened with the saved values.
  assert.equal(amount.value, p.requested.toLocaleString("en-IN"));
  type(amount, "90000");
  button(form, "Save changes").click();
  await until(() => requests.length === 1, "edit sent");
  assert.equal(requests[0].action, "proposalEdit");
  assert.equal(requests[0].payload.id, p.id);
  assert.equal(requests[0].payload.requested, 90000);
  // The notice: SAP's number exactly as SAP sent it, set apart.
  await until(() => doc.querySelector(".toast-number"), "success notice");
  assert.equal(doc.querySelector(".toast-number").textContent, "0000100047");
  assert.match(doc.querySelector(".toast").textContent, /Application updated successfully/);
  // The same application, edited in place.
  assert.equal(state.proposals.filter((x) => x.id === p.id).length, 1);
  assert.equal(p.requested, 90000);
});

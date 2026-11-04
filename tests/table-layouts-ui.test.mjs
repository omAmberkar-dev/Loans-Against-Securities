import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM, VirtualConsole } from "jsdom";

const bundle = build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import {Table} from './src/components/Table.jsx';
  const cols=[{key:'id',label:'Reference'},{key:'customer',label:'Customer'},{key:'currency',label:'Currency'},{key:'amount',label:'Amount (₹)',render:r=>r.amount.toLocaleString('en-IN')}];
  createRoot(document.getElementById('root')).render(<Table name="Finance" rows={window.records} cols={cols} onRow={r=>window.opened=r.id}/>);`,
    resolveDir: process.cwd(),
    loader: "jsx",
  },
  bundle: true,
  write: false,
  format: "iife",
  plugins: [
    {
      name: "no-css",
      setup: (b) =>
        b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })),
    },
  ],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

async function mount(saved = []) {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => errors.push(e));
  const dom = new JSDOM('<div id="root"></div>', {
    url: "http://localhost/#reports",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole,
  });
  const { window: w } = dom;
  w.records = Array.from({ length: 12 }, (_, i) => ({
    id: `R${i + 1}`,
    customer: i < 9 ? "Confidential client" : "Other client",
    currency: i < 9 ? "INR" : "USD",
    amount: (i + 1) * 100000,
  }));
  for (const [k, v] of saved) w.localStorage.setItem(k, v);
  const doc = w.document;
  const until = async (fn, label) => {
    for (let i = 0; i < 180; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("Timed out: " + label);
  };
  const button = (text, root = doc) =>
    [...root.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === text,
    );
  const click = async (text, root = doc) => {
    const b = button(text, root);
    assert.ok(b, `button ${text}`);
    b.click();
    await new Promise((r) => setTimeout(r, 20));
  };
  const input = (label, value) => {
    const el = doc.querySelector(`[aria-label="${label}"]`);
    assert.ok(el, label);
    const proto =
      el.tagName === "SELECT"
        ? w.HTMLSelectElement.prototype
        : w.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(
      new w.Event(el.tagName === "SELECT" ? "change" : "input", {
        bubbles: true,
      }),
    );
  };
  w.eval(await bundle);
  await until(() => doc.querySelector("table tfoot"), "table");
  return { dom, w, doc, errors, until, click, input, button };
}

test("amount totals span all filtered pages; layouts apply, save as default, reload and delete", async (t) => {
  const a = await mount();
  t.after(() => a.dom.window.close());
  assert.equal(a.doc.querySelectorAll("tbody tr").length, 8);
  assert.match(
    a.doc.querySelector("tfoot").textContent,
    /INR 45,00,000.00 · USD 33,00,000.00/,
  );
  a.input("Search Finance", "Other client");
  await a.until(
    () => a.doc.querySelectorAll("tbody tr").length === 3,
    "filter",
  );
  assert.match(a.doc.querySelector("tfoot").textContent, /USD 33,00,000.00/);
  assert.doesNotMatch(a.doc.querySelector("tfoot").textContent, /INR/);
  a.input("Search Finance", "");
  await a.click("Change Layout");
  const hidden = [
    ...a.doc.querySelectorAll('[aria-label="Displayed Columns"] label'),
  ]
    .find((l) => l.textContent === "Reference")
    .querySelector("input");
  hidden.click();
  await a.click("Headers");
  a.input("Heading for Amount (₹)", "Exposure");
  await a.click("Sort Order");
  await a.click("Add sort field");
  a.input("Sort field 1", "amount");
  a.input("Sort direction 1", "desc");
  await a.click("Apply");
  await a.until(
    () => a.doc.querySelector("thead").textContent.includes("Exposure"),
    "custom heading",
  );
  assert.ok(!a.doc.querySelector("thead").textContent.includes("Reference"));
  assert.equal(a.doc.querySelector("tbody tr td").textContent, "Other client");
  assert.match(a.doc.querySelector("tfoot").textContent, /45,00,000/);
  a.doc.querySelector(".table-link").click();
  assert.equal(a.w.opened, "R12");
  await a.click("Save Layout");
  a.input("Layout name", "My finance view");
  [...a.doc.querySelectorAll("label")]
    .find((l) => l.textContent.includes("Use as default layout"))
    .querySelector("input")
    .click();
  await a.click("Save Layout", a.doc.querySelector('[role="dialog"]'));
  await a.until(() => !a.doc.querySelector('[role="dialog"]'), "save closed");
  const saved = Object.entries(a.w.localStorage);
  assert.doesNotMatch(
    JSON.stringify(saved),
    /Confidential client|3300000|4500000/,
  );
  const b = await mount(saved);
  t.after(() => b.dom.window.close());
  assert.equal(
    b.doc.querySelector('[aria-label="Saved layout"]').value,
    "My finance view",
  );
  assert.match(b.doc.querySelector("thead").textContent, /Exposure/);
  assert.ok(!b.doc.querySelector("thead").textContent.includes("Reference"));
  b.doc.querySelector('[aria-label="Delete layout"]').click();
  await b.until(
    () => b.doc.querySelector('[role="dialog"]'),
    "delete confirmation",
  );
  await b.click("Delete layout", b.doc.querySelector('[role="dialog"]'));
  await b.until(
    () => b.doc.querySelector("thead").textContent.includes("Reference"),
    "standard restored",
  );
  assert.equal(b.doc.querySelector('[aria-label="Saved layout"]').value, "");
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

test("subtotal groups are complete across pages; units, collapse and CSV follow the layout", async (t) => {
  const a = await mount();
  t.after(() => a.dom.window.close());
  await a.click("Change Layout");
  await a.click("Subtotals");
  await a.click("Add subtotal field");
  a.input("Subtotal field 1", "currency");
  await a.click("Display");
  a.input("Amount unit", "lakhs");
  await a.click("Apply");
  await a.until(
    () => a.doc.querySelectorAll(".table-subtotal").length === 2,
    "groups",
  );
  assert.match(
    a.doc.querySelectorAll(".table-subtotal")[0].textContent,
    /INR subtotals*45.00/,
  );
  assert.equal(
    a.doc.querySelectorAll("tbody tr:not(.table-group):not(.table-subtotal)")
      .length,
    12,
  );
  const group = a.doc.querySelector(".table-group button");
  group.click();
  await a.until(
    () => group.getAttribute("aria-expanded") === "false",
    "collapsed group",
  );
  assert.match(
    a.doc.querySelector("tfoot").textContent,
    /INR 45.00 · USD 33.00/,
  );
  let exported;
  a.w.Blob = Blob;
  a.w.URL.createObjectURL = (blob) => {
    exported = blob;
    return "blob:test";
  };
  a.w.URL.revokeObjectURL = () => {};
  a.doc.addEventListener("click", (e) => {
    if (e.target.tagName === "A") e.preventDefault();
  });
  a.doc.querySelector('[aria-label="Export Finance"]').click();
  const csv = await exported.text();
  assert.match(csv, /Amount \(₹\) \(lakhs\)/);
  assert.match(csv, /INR subtotal/);
  assert.match(csv, /Filtered total/);
  assert.match(csv, /INR 45.00 · USD 33.00/);
  assert.equal(csv.split("\r\n").length, 16);
  assert.deepEqual(a.errors, []);
});

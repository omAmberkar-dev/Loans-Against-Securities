import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { drawdownKey, sanctionKey, treeGroups } from "../src/tables/tree.js";

/*
 * Allocations under their Sanction (human, 2026-11-12): Table's `tree` (tables/tree.jsx), as the
 * Allocated tabs and the Allocation List use it, after the Limit Monitoring tree. Five allocation
 * lines: three on sanction 100352 (one written with SAP's zeros), one on 100360 in another company
 * code, one with no sanction. Each sanction is one parent row; its lines are its leaves.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const bundle = build({
  stdin: {
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { Table } from "./components/Table.jsx";
      import { drawdownTree, sanctionTree } from "./tables/tree.jsx";
      import { num } from "./utils/format.js";
      const tree = sanctionTree({ dateOf: (r) => r.allocDate, repeat: ["customerName", "sanctionNo"] });
      // The Allocations page's Allocated tab (human, 2026-11-13): each Drawdown its own parent.
      const byDrawdown = drawdownTree({
        dateOf: (r) => r.allocDate,
        drawdownLink: (n, code) => <button type="button" className="dd-link" data-code={code}>{n}</button>,
        repeat: ["customerName", "sanctionNo", "disbursementNo"],
      });
      createRoot(document.getElementById("root")).render(
        <Table
          refresh={false}
          name="Allocated"
          rows={window.TEST_ROWS}
          onRow={(r) => (window.OPENED = r.id)}
          tree={window.TEST_TREE === false ? null : window.TEST_TREE === "drawdown" ? byDrawdown : tree}
          cols={[
            { key: "customerName", label: "Customer" },
            { key: "sanctionNo", label: "Sanction Number" },
            { key: "disbursementNo", label: "Disb No" },
            { key: "flowText", label: "Flow Type", link: true },
            { key: "allocDate", label: "Allocation Date" },
            { key: "allocated", label: "Allocated Amount (₹)", numeric: true, render: (r) => num(r.allocated), export: (r) => r.allocated },
          ]}
        />,
      );`,
    resolveDir: SRC,
    loader: "jsx",
  },
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".png": "dataurl", ".svg": "dataurl" },
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  define: { "process.env.NODE_ENV": '"test"' },
  logLevel: "silent",
}).then((r) => r.outputFiles[0].text);

const line = (id, companyCode, sanctionNo, disbursementNo, flowText, allocDate, allocated) => ({
  id, companyCode, customerName: "Acme Infra Limited", customerCode: "700000121", sanctionNo, disbursementNo, flowText, allocDate, allocated,
});
const ROWS = [
  line("L1", "1000", "100352", "70000008", "1200 - Interest", "2026-11-01", 1000),
  line("L2", "1000", "100360", "70000010", "1200 - Interest", "2026-11-02", 200),
  line("L3", "1000", "0000100352", "70000009", "1120 - Final Repayment", "2026-11-05", 5000),
  line("L4", "9990", "100360", "70000011", "1901 - Processing Fees", "2026-11-03", 50),
  line("L5", "1000", "", "", "1200 - Interest", "2026-11-04", 75),
  line("L6", "1000", "100352", "70000008", "1901 - Processing Fees", "2026-11-06", 25),
];

async function render(rows, tree = true) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  dom.window.TEST_ROWS = rows;
  dom.window.TEST_TREE = tree;
  dom.window.eval(await bundle);
  const doc = dom.window.document;
  const until = async (fn, what) => {
    for (let i = 0; i < 200; i++) {
      if (fn()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("Not reached " + what + ": " + doc.body.textContent.slice(0, 300));
  };
  await until(() => doc.querySelector("table tbody"), "table");
  return { dom, doc, until };
}
const parents = (doc) => [...doc.querySelectorAll("tr.table-tree-parent")];
const leaves = (doc) => [...doc.querySelectorAll("tr.lm-line")];
const cells = (tr) => [...tr.cells].map((td) => td.textContent.trim());

test("treeGroups keeps the list's order and never mixes keys; a sanction's key ignores SAP's zeros", () => {
  const groups = treeGroups(ROWS, (r) => sanctionKey(r.companyCode, r.sanctionNo));
  assert.deepEqual(
    groups.map((g) => [g.key, g.rows.map((r) => r.id)]),
    [
      ["1000|100352", ["L1", "L3", "L6"]],
      ["1000|100360", ["L2"]],
      // The same number in another company code is another sanction.
      ["9990|100360", ["L4"]],
      ["1000|", ["L5"]],
    ],
  );
  assert.equal(sanctionKey("1000", "0000100352"), sanctionKey("1000", "100352"));
  assert.equal(sanctionKey("1000", "  "), "1000|");
});

test("allocations under their Sanction: one parent per sanction with its count and total, toggled one by one or all at once", async () => {
  const { dom, doc, until } = await render(ROWS);
  // One parent per sanction (company code + number), never the same sanction twice.
  assert.equal(parents(doc).length, 4);
  const first = parents(doc)[0];
  assert.match(first.textContent, /100352 · 3 allocations/);
  assert.match(first.textContent, /Acme Infra Limited \(700000121\) · Company 1000 · Latest 06-11-2026/);
  // The parent's total of its lines, in the amount column.
  assert.equal(cells(first).at(-1), "6,025.00");
  assert.match(parents(doc)[3].textContent, /No sanction · 1 allocation/);
  // The toolbar: lines and sanctions; every parent open at first.
  assert.match(doc.querySelector(".table-count").textContent, /6 Records · 4 sanctions/);
  assert.equal(leaves(doc).length, 6);
  // A leaf leaves the customer and sanction to its parent; its own columns stay.
  const leaf = leaves(doc)[0];
  assert.deepEqual(cells(leaf), ["", "", "", "70000008", "1200 - Interest", "01-11-2026", "1,000.00"]);
  // Its link still opens the allocation.
  leaf.querySelector(".table-link").click();
  assert.equal(dom.window.OPENED, "L1");

  // Close one sanction: its three lines go, the others stay.
  const toggle = first.querySelector("button[aria-expanded]");
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  toggle.click();
  await until(() => leaves(doc).length === 3, "one closed");
  assert.equal(parents(doc)[0].querySelector("button[aria-expanded]").getAttribute("aria-expanded"), "false");
  // With one closed the button offers Expand all (as Limit Monitoring's); then Collapse all.
  const button = (t) => [...doc.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
  button("Expand all").click();
  await until(() => leaves(doc).length === 6, "all open");
  button("Collapse all").click();
  await until(() => leaves(doc).length === 0, "all closed");
  assert.equal(parents(doc).length, 4);
  button("Expand all").click();
  await until(() => leaves(doc).length === 6, "open again");
});

test("search and sorting still work on the lines: a group shows its matching lines, in the sort's order", async () => {
  const { dom, doc, until } = await render(ROWS);
  const search = doc.querySelector('input[aria-label="Search Allocated"]');
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(search, "processing");
  search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await until(() => leaves(doc).length === 2, "search");
  // In the list's order: L4 (9990's 100360) comes before L6 (1000's 100352).
  assert.deepEqual(parents(doc).map((p) => p.textContent.match(/(\d{6}|No sanction) · \d+/)[0]), ["100360 · 1", "100352 · 1"]);
  assert.match(doc.querySelector(".table-count").textContent, /2 Records · 2 sanctions/);
  // Clear it, then sort by amount: the largest line's sanction comes first, its lines in order.
  Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, "value").set.call(search, "");
  search.dispatchEvent(new dom.window.Event("input", { bubbles: true }));
  await until(() => leaves(doc).length === 6, "cleared");
  const sortBy = (label) => [...doc.querySelectorAll("thead button")].find((b) => b.textContent.startsWith(label)).click();
  sortBy("Allocated Amount");
  await until(() => cells(leaves(doc)[0]).at(-1) === "25.00", "ascending");
  assert.deepEqual(leaves(doc).slice(0, 3).map((tr) => cells(tr).at(-1)), ["25.00", "1,000.00", "5,000.00"]);
  dom.window.close();
});

test("a drawdown's key: company code, sanction and deal number, SAP's zeros aside; never shared across drawdowns", () => {
  const groups = treeGroups(ROWS, (r) => drawdownKey(r.companyCode, r.sanctionNo, r.disbursementNo));
  assert.deepEqual(
    groups.map((g) => [g.key, g.rows.map((r) => r.id)]),
    [
      // Two lines of one drawdown share it; another drawdown of the same sanction does not.
      ["1000|100352|70000008", ["L1", "L6"]],
      ["1000|100360|70000010", ["L2"]],
      ["1000|100352|70000009", ["L3"]],
      ["9990|100360|70000011", ["L4"]],
      ["1000||", ["L5"]],
    ],
  );
  assert.equal(drawdownKey("1000", "0000100352", "0070000008"), drawdownKey("1000", "100352", "70000008"));
  // The same deal number in another company code, or under another sanction, is another parent.
  assert.notEqual(drawdownKey("1000", "100352", "70000008"), drawdownKey("9990", "100352", "70000008"));
  assert.notEqual(drawdownKey("1000", "100352", "70000008"), drawdownKey("1000", "100360", "70000008"));
  // Every line falls under exactly one parent: none lost, none twice.
  assert.deepEqual(groups.flatMap((g) => g.rows.map((r) => r.id)).sort(), ROWS.map((r) => r.id).sort());
});

test("allocations under their Drawdown: one expandable parent per drawdown, its allocations as its children", async () => {
  const { dom, doc, until } = await render(ROWS, "drawdown");
  assert.equal(parents(doc).length, 5);
  const first = parents(doc)[0];
  // The parent names the drawdown (its deal link), its count, sanction, customer, company and latest date.
  assert.match(first.textContent, /Drawdown 70000008 · 2 allocations/);
  assert.match(first.textContent, /Sanction 100352 · Acme Infra Limited \(700000121\) · Company 1000 · Latest 06-11-2026/);
  assert.equal(first.querySelector(".dd-link").dataset.code, "1000");
  // Its total is of its own two lines only (1,000 + 25), not the sanction's 6,025.
  assert.equal(cells(first).at(-1), "1,025.00");
  assert.match(parents(doc)[4].textContent, /No drawdown · 1 allocation/);
  assert.match(parents(doc)[4].textContent, /No sanction/);
  assert.match(doc.querySelector(".table-count").textContent, /6 Records · 5 drawdowns/);
  // A child leaves the customer, sanction and drawdown to its parent; its own columns stay.
  assert.deepEqual(cells(leaves(doc)[0]), ["", "", "", "", "1200 - Interest", "01-11-2026", "1,000.00"]);
  // Each child sits under its own parent, in order: parent, its children, the next parent …
  const order = [...doc.querySelectorAll("tbody tr")].map((tr) => (tr.classList.contains("table-tree-parent") ? "P" : cells(tr).at(-1)));
  assert.deepEqual(order, ["P", "1,000.00", "25.00", "P", "200.00", "P", "5,000.00", "P", "50.00", "P", "75.00"]);
  // Collapse one drawdown: only its two children go.
  first.querySelector("button[aria-expanded]").click();
  await until(() => leaves(doc).length === 4, "one drawdown closed");
  assert.equal(parents(doc)[0].querySelector("button[aria-expanded]").getAttribute("aria-expanded"), "false");
  first.querySelector("button[aria-expanded]").click();
  await until(() => leaves(doc).length === 6, "open again");
  // Its child still opens the allocation.
  leaves(doc)[1].querySelector(".table-link").click();
  assert.equal(dom.window.OPENED, "L6");
  dom.window.close();
});

test("without `tree` the table is as it was: one row per line, no parent rows, no extra column", async () => {
  const { dom, doc } = await render(ROWS, false);
  assert.equal(parents(doc).length, 0);
  assert.equal(doc.querySelectorAll("tbody tr").length, 6);
  assert.equal(doc.querySelectorAll("thead th").length, 6);
  assert.doesNotMatch(doc.querySelector(".table-count").textContent, /sanction/);
  dom.window.close();
});

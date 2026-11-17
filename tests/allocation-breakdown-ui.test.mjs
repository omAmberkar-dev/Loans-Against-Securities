import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM, VirtualConsole } from "jsdom";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

/*
 * A receipt's allocation breakdown (src/modals/details/receiptAllocation.jsx,
 * AllocationBreakdown; human, 2026-11-02): one receipt of ₹1,00,000 that paid two dues on one
 * disbursement and one on another, with ₹12,500 left. The bar and both tables add up to the
 * receipt, exactly, in rupees and in percent.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const bundle = build({
  stdin: {
    contents: `
      import React from "react";
      import { createRoot } from "react-dom/client";
      import { AllocationBreakdown } from "./modals/details/receiptAllocation.jsx";
      createRoot(document.getElementById("root")).render(<AllocationBreakdown receipt={window.TEST_RECEIPT} />);`,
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

const line = (allocationNo, disbursementNo, flowType, flowName, amount) => ({
  allocationNo, date: "2026-10-30", sanctionNo: "70000004", disbursementNo, flowType, flowName, payDate: "2026-10-31", amount,
  dueAmount: null, dueBalance: null, by: "checker",
});
/* The one entry: receipt 125 of ₹1,00,000 on sanction 70000004. */
const RECEIPT = {
  id: "9990/125", srNo: "125", amount: 100000, status: "Approved", unallocated: 12500, sanctionNo: "70000004",
  allocationHistory: [
    line("A-001", "70000014", "1201", "Interest", 18250),
    line("A-001", "70000014", "1300", "Principal Repayment", 50000),
    line("A-001", "70000021", "1201", "Interest", 9250),
    line("A-002", "70000021", "1450", "Penal Interest", 10000),
  ],
};

async function render(receipt) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: "http://localhost/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
    virtualConsole: new VirtualConsole(),
  });
  dom.window.TEST_RECEIPT = receipt;
  dom.window.eval(await bundle);
  for (let i = 0; i < 50 && !dom.window.document.querySelector(".ab"); i++) await new Promise((r) => setTimeout(r, 10));
  return dom;
}
const rows = (table) => [...table.querySelectorAll("tbody tr, tfoot tr")].map((tr) => [...tr.cells].map((td) => td.textContent.trim()));

test("one receipt's breakdown: by what it paid (largest first) and what is left, then by disbursement", async () => {
  const dom = await render(RECEIPT);
  const doc = dom.window.document;
  const [byFlow, byDisbursement] = doc.querySelectorAll(".ab-table");
  assert.deepEqual(rows(byFlow), [
    ["Principal Repayment (1300)", "50,000.00", "50.0%"],
    ["Interest (1201)", "27,500.00", "27.5%"],
    ["Penal Interest (1450)", "10,000.00", "10.0%"],
    ["Unallocated", "12,500.00", "12.5%"],
    ["Receipt amount", "1,00,000.00", "100%"],
  ]);
  assert.deepEqual(rows(byDisbursement), [
    ["Disb 70000014", "68,250.00", "68.3%"],
    ["Disb 70000021", "19,250.00", "19.3%"],
  ]);
  // The bar: one segment per row above, as wide as its share of the receipt.
  const widths = [...doc.querySelectorAll(".ab-seg")].map((s) => s.style.width);
  assert.deepEqual(widths, ["50%", "27.5%", "10%", "12.5%"]);
  assert.match(doc.querySelector(".ab-bar").getAttribute("aria-label"), /Principal Repayment \(1300\) 50,000\.00, .*Unallocated 12,500\.00/);
  dom.window.close();
});

test("a receipt with no history lines shows no breakdown", async () => {
  const dom = await render({ ...RECEIPT, allocationHistory: [] });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(dom.window.document.querySelector(".ab"), null);
  dom.window.close();
});

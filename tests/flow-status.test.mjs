import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { fileURLToPath } from "node:url";

/*
 * The cashflow's status (src/pages/collections/FlowTable.jsx flowStatus; human, 2026-11-06): the
 * stages a due goes through, Not Invoiced → Invoiced → Pending → Partly Paid → Paid, the furthest
 * reached shown. Invoiced is SAP's posting status 2; Pending is invoiced, unpaid and past due;
 * Partly Paid and Paid come from the receipts' settlement (T008). A prepayment keeps its own tag.
 */
const SRC = fileURLToPath(new URL("../src", import.meta.url));
const { flowStatus, invoicedFlow, shownFlow } = await build({
  stdin: { contents: `export { flowStatus, invoicedFlow, shownFlow } from "./pages/collections/FlowTable.jsx";`, resolveDir: SRC, loader: "jsx" },
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  logLevel: "silent",
}).then((r) => import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString("base64")}`));

const PAST = "2000-01-31",
  FUTURE = "2999-01-31";
const flow = (o) => ({ flowType: "1200", amount: 1000, ...o });
const status = (o) => flowStatus(flow(o))?.text;

test("a flow SAP has not posted is Not Invoiced, whatever its due date", () => {
  assert.equal(status({ postingStatus: "", settlement: "unpaid", dueDate: FUTURE }), "Not Invoiced");
  assert.equal(status({ postingStatus: "1", settlement: "unpaid", dueDate: PAST }), "Not Invoiced");
  assert.equal(status({ postingStatus: undefined, settlement: null, dueDate: PAST }), "Not Invoiced");
});

test("a posted flow, nothing paid, is Invoiced before its due date and Pending after", () => {
  assert.equal(status({ postingStatus: "2", settlement: "unpaid", dueDate: FUTURE }), "Invoiced");
  assert.equal(status({ postingStatus: "2", settlement: "unpaid", dueDate: PAST }), "Pending");
  // The dues could not be read: what SAP's posting says still stands.
  assert.equal(status({ postingStatus: "2", settlement: null, dueDate: FUTURE }), "Invoiced");
});

test("what receipts have paid is the furthest stage: Partly Paid, then Paid", () => {
  assert.equal(status({ postingStatus: "2", settlement: "partial", dueDate: PAST }), "Partly Paid");
  assert.equal(status({ postingStatus: "2", settlement: "paid", dueDate: PAST }), "Paid");
  assert.equal(status({ postingStatus: "2", settlement: "paid", dueDate: FUTURE }), "Paid");
});

test("a prepayment keeps its own tag and counts as invoiced", () => {
  const prepay = flow({ flowType: "1108", postingStatus: "", settlement: null });
  assert.equal(flowStatus(prepay).text, "Prepayment");
  assert.equal(invoicedFlow(prepay), true);
  assert.equal(shownFlow(prepay), true);
});

test("each stage has its own tone", () => {
  const tones = [
    { postingStatus: "" },
    { postingStatus: "2", settlement: "unpaid", dueDate: FUTURE },
    { postingStatus: "2", settlement: "unpaid", dueDate: PAST },
    { postingStatus: "2", settlement: "partial" },
    { postingStatus: "2", settlement: "paid" },
  ].map((o) => flowStatus(flow(o)).tone);
  assert.deepEqual(tones, ["not-invoiced", "invoiced", "pending", "partial", "paid"]);
});

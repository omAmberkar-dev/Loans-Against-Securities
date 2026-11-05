import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

/*
 * Fees & Charges: the Date defaults to the start date (Sanction Start Date, Drawdown Start Date).
 * The default alone is no fee: an entry row holding only the default date is still blank, is
 * not submitted and does not block the save; a date the maker typed is an entry, as before.
 */
const kit = await build({
  entryPoints: ["src/forms/FeeCharges.jsx"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "node",
  plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
  logLevel: "silent",
}).then((r) => import(`data:text/javascript;base64,${Buffer.from(r.outputFiles[0].text).toString("base64")}`));
const { blankFee, feeProblem, newFee, serializeFees } = kit;

test("an entry row with only the default (start) date is blank: not submitted, no problem", () => {
  const row = { ...newFee(), date: "2026-11-05", dateAuto: true };
  assert.equal(blankFee(row), true);
  assert.deepEqual(serializeFees([row]), []);
  assert.equal(feeProblem(serializeFees([row])), "");
});

test("a date the maker typed is an entry: a row with only that date must be completed", () => {
  const row = { ...newFee(), date: "2026-11-20", dateAuto: false, dateManual: true };
  assert.equal(blankFee(row), false);
  assert.match(feeProblem(serializeFees([row])), /row 1: select a flow type/);
});

test("a fee on the default date is submitted with that date", () => {
  const row = { ...newFee(), flowType: "1901", amount: "10,000", date: "2026-11-05", dateAuto: true };
  assert.deepEqual(serializeFees([row]), [{ flowType: "1901", amount: 10000, date: "2026-11-05" }]);
  assert.equal(feeProblem(serializeFees([row])), "");
});

test("a saved fee (as the edit form loads it) keeps its date and is not blank", () => {
  const saved = { ...newFee(), flowType: "1901", amount: "2,500", date: "2026-10-01" };
  assert.deepEqual([saved.dateAuto, saved.dateManual, blankFee(saved)], [false, false, false]);
  assert.deepEqual(serializeFees([saved]), [{ flowType: "1901", amount: 2500, date: "2026-10-01" }]);
});

test("a new row has no date of its own until the form gives it the start date", () => {
  const row = newFee();
  assert.deepEqual([row.date, row.dateAuto, row.dateManual, blankFee(row)], ["", false, false, true]);
});

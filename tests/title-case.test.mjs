import test from "node:test";
import assert from "node:assert/strict";
import { titleCase } from "../src/utils/format.js";

/* Box headings follow Title Case (human, 2026-11-17). */
test("words are capitalised, short joining words stay small unless first or last", () => {
  assert.equal(titleCase("Lending pipeline"), "Lending Pipeline");
  assert.equal(titleCase("all applications"), "All Applications");
  assert.equal(titleCase("Tax, calculation and posting"), "Tax, Calculation and Posting");
  assert.equal(titleCase("the list of drawdowns"), "The List of Drawdowns");
  assert.equal(titleCase("what to look at"), "What to Look At");
  assert.equal(titleCase("Upload a document"), "Upload a Document");
});

test("acronyms, codes and mixed-case words are left as written", () => {
  assert.equal(titleCase("TPI pledge status"), "TPI Pledge Status");
  assert.equal(titleCase("Fees & charges (INR)"), "Fees & Charges (INR)");
  assert.equal(titleCase("product 20A terms"), "Product 20A Terms");
});

test("hyphenated words are cased part by part; non-text is returned as it is", () => {
  assert.equal(titleCase("pre-approval checks"), "Pre-Approval Checks");
  assert.equal(titleCase("  spaced   out  "), "  Spaced   Out  ");
  const node = { type: "span" };
  assert.equal(titleCase(node), node);
  assert.equal(titleCase(""), "");
});

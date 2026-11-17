import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";

/*
 * "Request a drawdown" (forms/workflowForms.js drawdown) inherits the Product Type of the
 * sanction's earlier drawdowns (human, 2026-11-13): picking such a sanction fills it in (with the
 * one repayment type it allows), the list offers no other, and moving to a sanction without
 * drawdowns clears it rather than carrying it over. The form's own fields are driven directly
 * (their options and then), as the shared Form calls them; the + Drawdown popup is covered in
 * drawdown-workbench-ui.test.mjs and the server's rules in product-types.test.mjs.
 */
const ENTRY = `
import { workflowForms } from "./src/forms/workflowForms.js";
export function open(data, drawableSanctions, pid) {
  let modal;
  const none = () => null;
  workflowForms({
    customer: none, data, drawableSanctions, facilityOptions: () => [], go: none, options: () => [],
    product: (id) => ({ name: id }), security: none, setModal: none, setTab: none,
    form: (title, action, fields, initial = {}) => { modal = { title, action, fields, initial }; },
  }).drawdown(pid);
  return modal;
}
`;
const load = async () => {
  const out = await build({
    stdin: { contents: ENTRY, resolveDir: process.cwd(), loader: "jsx" },
    bundle: true,
    write: false,
    format: "esm",
    platform: "node",
    loader: { ".png": "dataurl", ".svg": "dataurl" },
    plugins: [{ name: "omit-styles", setup: (b) => b.onLoad({ filter: /\.css$/ }, () => ({ contents: "", loader: "js" })) }],
    define: { "process.env.NODE_ENV": '"test"' },
    logLevel: "silent",
  });
  return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
};

const sanctions = [
  { id: "P1", companyCode: "9990", productId: "LAS01", customerId: "C1", sanctionNo: "100112", startDate: "2026-01-01", endDate: "2027-01-01" },
  { id: "P2", companyCode: "9990", productId: "LAS01", customerId: "C1", sanctionNo: "100113", startDate: "2026-01-01", endDate: "2027-01-01" },
];
const data = {
  drawingPower: {},
  requests: [
    { id: "R1", type: "Drawdown", proposalId: "P1", status: "Approved", terms: { drawdownProduct: "CREDIT_LINE_TRANCHE" } },
    { id: "R2", type: "Drawdown", proposalId: "P2", status: "Rejected", terms: { drawdownProduct: "TERM_LOAN" } },
  ],
};

test("Request a drawdown: a further drawdown inherits its sanction's Product Type", async () => {
  const { open } = await load();
  const modal = open(data, sanctions, "");
  const field = (name) => modal.fields.find((f) => f.name === name);
  const values = (v) => ({ ...modal.initial, ...v });
  const pick = (name, value, v) => ({ ...v, [name]: value, ...field(name).then?.(value, v) });
  const productOptions = (v) => field("drawdownProduct").options(v).map((o) => o.value);

  // Picking the sanction with a drawdown fills its Product Type in, and Bullet, the only repayment it allows.
  let v = pick("proposalId", "P1", values({ companyCode: "9990", productId: "LAS01", customerId: "C1", repaymentType: "03" }));
  assert.equal(v.drawdownProduct, "CREDIT_LINE_TRANCHE");
  assert.equal(v.repaymentType, "02");
  assert.equal(v.repaymentFreq, "");
  assert.deepEqual(productOptions(v), ["CREDIT_LINE_TRANCHE"]);

  // A sanction whose only drawdown was rejected has none to inherit: the inherited one is cleared, every product offered.
  v = pick("proposalId", "P2", v);
  assert.equal(v.drawdownProduct, "");
  assert.equal(v.repaymentType, "");
  assert.deepEqual(productOptions(v), ["TERM_LOAN", "CREDIT_LINE_REGULAR", "CREDIT_LINE_TRANCHE"]);
  // There the maker's own pick is kept when moving between sanctions without drawdowns.
  v = pick("drawdownProduct", "TERM_LOAN", v);
  assert.equal(pick("proposalId", "P2", v).drawdownProduct, "TERM_LOAN");

  // Changing the customer above clears the sanction, and with it an inherited Product Type.
  v = pick("proposalId", "P1", v);
  assert.equal(v.drawdownProduct, "CREDIT_LINE_TRANCHE");
  v = pick("customerId", "C1", v);
  assert.deepEqual([v.proposalId, v.drawdownProduct], ["", ""]);
});

test("Request a drawdown opened on a sanction starts with its inherited Product Type", async () => {
  const { open } = await load();
  const modal = open(data, sanctions, "P1");
  assert.equal(modal.initial.proposalId, "P1");
  assert.equal(modal.initial.drawdownProduct, "CREDIT_LINE_TRANCHE");
  assert.equal(modal.initial.repaymentType, "02");
  assert.equal(open(data, sanctions, "P2").initial.drawdownProduct, undefined);
});

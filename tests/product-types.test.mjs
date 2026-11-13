import test from "node:test";
import assert from "node:assert/strict";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";
import {
  PRODUCT_TYPES,
  PRODUCT_TYPE_OPTIONS,
  DRAWDOWN_PRODUCT_OPTIONS,
  checkProducts,
  drawdownBlock,
  lanOf,
  productOf,
  productOfLoanType,
  productTypeLabel,
  repaymentAllowed,
  sanctionDrawdownProduct,
} from "../src/utils/productTypes.js";

/*
 * Product Types (human, 2026-11-12): Term Loan (20C, one drawdown, Bullet or EMI), Credit Line –
 * Regular (20A, many drawdowns, Bullet, one LAN) and Credit Line – Tranche Based (20B, many
 * drawdowns, Bullet, a LAN per drawdown), from config/product-types.json through
 * src/utils/productTypes.js, which the screens and the server share.
 */
const maker = { username: "maker", role: "maker" },
  checker = { username: "checker", role: "checker" };
const tx = (s, u, action, payload) => command(s, u, action, payload);

test("the configured products: their SAP codes, the pick list, and a legacy LAS read as a Term Loan", () => {
  assert.deepEqual(
    PRODUCT_TYPES.map((p) => [p.label, p.loanType, p.drawdownProductType, p.drawdowns, p.repaymentTypes, p.lan]),
    [
      ["Term Loan", "20C", "23A", "single", ["02", "03"], "sanction"],
      ["Credit Line – Regular", "20A", "23E", "multiple", ["02"], "sanction"],
      ["Credit Line – Tranche Based", "20B", "23F", "multiple", ["02"], "drawdown"],
    ],
  );
  assert.deepEqual(PRODUCT_TYPE_OPTIONS.map((o) => o.value), ["20C", "20A", "20B"]);
  // Every application raised before Product Types carries LAS (or nothing): a Term Loan.
  assert.equal(productOfLoanType("LAS").label, "Term Loan");
  assert.equal(productOfLoanType("las").label, "Term Loan");
  assert.equal(productOfLoanType("").label, "Term Loan");
  assert.equal(productOfLoanType("ZZZ"), null);
  // The LoanType decides when set; else LAS's product id; else a legacy Term Loan.
  assert.equal(productOf({ loanType: "20B", productId: "LAS01" }).label, "Credit Line – Tranche Based");
  assert.equal(productOf({ productId: "LAS01" }).label, "Credit Line – Regular");
  assert.equal(productOf({ LoanType: "20A" }).label, "Credit Line – Regular");
  assert.equal(productOf({}).label, "Term Loan");
  assert.equal(productTypeLabel("20A"), "Credit Line – Regular (20A)");
  assert.equal(productTypeLabel("XYZ"), "XYZ");
});

test("a broken mapping is refused when it loads, naming what is wrong", () => {
  const good = PRODUCT_TYPES.map((p) => ({ ...p, legacyLoanTypes: [...p.legacyLoanTypes] }));
  assert.throws(() => checkProducts([]), /no products are configured/);
  assert.throws(() => checkProducts([good[0], { ...good[1], loanType: "20C" }]), /loanType "20C" is used by both TERM_LOAN and CREDIT_LINE_REGULAR/);
  assert.throws(() => checkProducts([{ ...good[0], loanType: "" }]), /TERM_LOAN's loanType "" is not a 1-3 character SAP code/);
  assert.throws(() => checkProducts([{ ...good[0], drawdowns: "some" }]), /drawdowns must be one of single, multiple/);
  assert.throws(() => checkProducts([{ ...good[0], repaymentTypes: ["09"] }]), /repaymentTypes must list codes/);
  assert.throws(() => checkProducts([good[0], { ...good[1], productId: "LAS03" }]), /productId LAS03 is used twice/);
  assert.throws(() => checkProducts([{ ...good[0], lan: "branch" }]), /lan must be one of sanction, drawdown/);
});

test("the rules each product gives: drawdowns, repayment types and the Loan Account Number", () => {
  const [term, regular, tranche] = PRODUCT_TYPES;
  assert.equal(drawdownBlock(term, 0), "");
  assert.match(drawdownBlock(term, 1), /A Term Loan permits one drawdown/);
  assert.equal(drawdownBlock(regular, 5), "");
  assert.equal(drawdownBlock(tranche, 5), "");
  assert.deepEqual(["01", "02", "03", "04"].map((c) => repaymentAllowed(term, c)), [false, true, true, false]);
  for (const line of [regular, tranche]) assert.deepEqual(["01", "02", "03", "04"].map((c) => repaymentAllowed(line, c)), [false, true, false, false]);
  // One LAN, the Sanction No., for a Term Loan and a Regular line; each tranche its own deal.
  assert.equal(lanOf(term, "100352", "70000008"), "100352");
  assert.equal(lanOf(regular, "100352", "70000008"), "100352");
  assert.equal(lanOf(tranche, "100352", "70000008"), "70000008");
  assert.equal(lanOf(tranche, "100352", ""), "", "a tranche has no LAN until its deal is made");
});

test("an application carries no Product Type: every sanction is LAS on LAS01, whatever is sent", () => {
  const base = { customerId: "C0001", requested: 500000, startDate: "2026-11-04" };
  for (const extra of [{}, { loanType: "20B" }, { loanType: "ZZZ", productId: "LAS03" }]) {
    const s = seed();
    const { id } = tx(s, maker, "proposalCreate", { ...base, ...extra });
    const p = s.proposals.find((x) => x.id === id);
    assert.deepEqual([p.loanType, p.productId], ["LAS", "LAS01"]);
    // An edit cannot set one either.
    tx(s, maker, "proposalEdit", { id, loanType: "20C" });
    assert.equal(p.loanType, "LAS");
  }
});

/* A drawdown on P2026-001 (approved, with drawing power), Bullet unless said. */
const drawdown = (s, over = {}) => {
  const p = s.proposals.find((x) => x.id === "P2026-001");
  const end = new Date();
  end.setUTCMonth(end.getUTCMonth() + 6);
  return tx(s, maker, "drawdownRequest", {
    proposalId: p.id,
    amount: 40000,
    startDate: p.startDate || new Date().toISOString().slice(0, 10),
    endDate: p.endDate || end.toISOString().slice(0, 10),
    interestCategory: "1",
    rate: 12,
    frequency: "01",
    interestCalc: "3",
    monthEnd: "02",
    repaymentType: "02",
    ...over,
  });
};
const fresh = () => {
  const s = seed();
  // No drawdown yet: the seed's own loan on it is set aside.
  s.loans = s.loans.filter((l) => l.proposalId !== "P2026-001");
  return s;
};
const requestOf = (s, id) => s.requests.find((r) => r.id === id);

test("the Product Type is picked on the drawdown and decides its repayment types; SAP gets 23A / 23E / 23F", () => {
  const s = fresh();
  assert.deepEqual(DRAWDOWN_PRODUCT_OPTIONS.map((o) => o.label), ["Term Loan", "Credit Line – Regular", "Credit Line – Tranche Based"]);
  assert.throws(() => drawdown(s, { drawdownProduct: "TERM_LOAN", repaymentType: "01", repaymentFreq: "01" }), /A Term Loan drawdown takes Bullet or EMI repayment only/);
  for (const key of ["CREDIT_LINE_REGULAR", "CREDIT_LINE_TRANCHE"])
    assert.throws(() => drawdown(s, { drawdownProduct: key, repaymentType: "03", repaymentFreq: "01" }), /drawdown takes Bullet repayment only/);
  assert.throws(() => drawdown(s, { drawdownProduct: "ZZZ" }), /Select the Product Type/);
  // SAP's TRM product type by the pick (human, 2026-11-13), whatever the caller sends; each on its own sanction.
  const sent = [["TERM_LOAN", { repaymentType: "03", repaymentFreq: "01", productType: "20C" }], ["CREDIT_LINE_REGULAR", {}], ["CREDIT_LINE_TRANCHE", {}]].map(([key, more]) => {
    const t = fresh();
    return [requestOf(t, drawdown(t, { drawdownProduct: key, ...more }).id).terms.productType, key];
  });
  assert.deepEqual(sent, [["23A", "TERM_LOAN"], ["23E", "CREDIT_LINE_REGULAR"], ["23F", "CREDIT_LINE_TRANCHE"]]);
});

test("a Term Loan takes one drawdown; a credit line many, all of its product", () => {
  const t = fresh();
  drawdown(t, { drawdownProduct: "TERM_LOAN" });
  assert.throws(() => drawdown(t, { drawdownProduct: "TERM_LOAN" }), /A Term Loan permits one drawdown/);
  assert.throws(() => drawdown(t, { drawdownProduct: "CREDIT_LINE_REGULAR" }), /A Term Loan permits one drawdown/);
  const u = fresh();
  drawdown(u, { drawdownProduct: "CREDIT_LINE_REGULAR" });
  assert.throws(() => drawdown(u, { drawdownProduct: "CREDIT_LINE_TRANCHE" }), /must be Credit Line – Regular too/);
});

test("a credit line sanction takes many drawdowns, each its own loan", () => {
  const s = fresh();
  const a = drawdown(s, { drawdownProduct: "CREDIT_LINE_REGULAR" }).id;
  const b = drawdown(s, { drawdownProduct: "CREDIT_LINE_REGULAR" }).id;
  // A caller that sends no Product Type is not refused.
  const c = drawdown(s).id;
  for (const id of [a, b, c]) tx(s, checker, "requestDecide", { id, decision: "Approve" });
  assert.deepEqual(s.loans.filter((l) => l.proposalId === "P2026-001").map((l) => l.requestId).sort(), [a, b, c].sort());
});

/* A further drawdown inherits the Product Type of the sanction's earlier drawdowns (human,
   2026-11-13): the forms fill it in from sanctionDrawdownProduct, and the server keeps every
   drawdown of a sanction, new or corrected, to it. */
test("a sanction's drawdowns: the Product Type a further one inherits", () => {
  const dd = (id, proposalId, key, status = "Pending") => ({ id, type: "Drawdown", proposalId, status, terms: key ? { drawdownProduct: key } : {} });
  const list = [
    dd("R3", "P1", ""),
    dd("R2", "P1", "CREDIT_LINE_TRANCHE", "Rejected"),
    dd("R1", "P1", "CREDIT_LINE_REGULAR", "Approved"),
    dd("R9", "P2", "TERM_LOAN"),
    { id: "X", type: "Collateral", proposalId: "P1", terms: { drawdownProduct: "TERM_LOAN" } },
  ];
  // The first drawdown on a sanction is picked by the maker.
  assert.equal(sanctionDrawdownProduct(list, "P3"), null);
  assert.equal(sanctionDrawdownProduct(list, ""), null);
  assert.equal(sanctionDrawdownProduct(undefined, "P1"), null);
  // A rejected drawdown, one without a product (an older client) and another request type do not count.
  assert.equal(sanctionDrawdownProduct(list, "P1").key, "CREDIT_LINE_REGULAR");
  assert.equal(sanctionDrawdownProduct(list, "P2").key, "TERM_LOAN");
  // A drawdown being corrected does not count for itself.
  assert.equal(sanctionDrawdownProduct(list, "P2", "R9"), null);
  assert.equal(sanctionDrawdownProduct(list, "P1", ["R1", ""]), null);
});

test("several drawdowns on one sanction are all saved as its first one's Product Type", () => {
  const s = fresh();
  const ids = [1, 2, 3].map(() => drawdown(s, { drawdownProduct: "CREDIT_LINE_TRANCHE" }).id);
  assert.deepEqual(
    ids.map((id) => [requestOf(s, id).terms.drawdownProduct, requestOf(s, id).terms.productType]),
    Array(3).fill(["CREDIT_LINE_TRANCHE", "23F"]),
  );
  assert.equal(sanctionDrawdownProduct(s.requests, "P2026-001").key, "CREDIT_LINE_TRANCHE");
  assert.throws(() => drawdown(s, { drawdownProduct: "CREDIT_LINE_REGULAR" }), /must be Credit Line – Tranche Based too/);
  // A rejected first drawdown leaves the sanction free to take another product; it keeps its own.
  const t = fresh();
  const first = drawdown(t, { drawdownProduct: "CREDIT_LINE_REGULAR" }).id;
  tx(t, checker, "requestDecide", { id: first, decision: "Reject", reason: "Wrong product" });
  assert.equal(sanctionDrawdownProduct(t.requests, "P2026-001"), null);
  assert.equal(requestOf(t, drawdown(t, { drawdownProduct: "CREDIT_LINE_TRANCHE" }).id).terms.drawdownProduct, "CREDIT_LINE_TRANCHE");
  assert.equal(requestOf(t, first).terms.drawdownProduct, "CREDIT_LINE_REGULAR");
});

test("a corrected drawdown keeps the Product Type of the sanction's other drawdowns", () => {
  const terms = (r, over) => ({
    id: r.id,
    amount: r.amount,
    startDate: r.terms.startDate,
    endDate: r.terms.endDate,
    interestCategory: "1",
    rate: 11,
    frequency: "01",
    interestCalc: "3",
    monthEnd: "02",
    repaymentType: "02",
    ...over,
  });
  const s = fresh();
  drawdown(s, { drawdownProduct: "CREDIT_LINE_REGULAR" });
  const id = drawdown(s, { drawdownProduct: "CREDIT_LINE_REGULAR" }).id;
  tx(s, checker, "requestDecide", { id, decision: "Pushback", reason: "Fix the rate" });
  assert.throws(
    () => tx(s, maker, "drawdownResubmit", terms(requestOf(s, id), { drawdownProduct: "CREDIT_LINE_TRANCHE" })),
    /this drawdown must be Credit Line – Regular too/,
  );
  assert.deepEqual([requestOf(s, id).status, requestOf(s, id).terms.drawdownProduct], ["Reversed", "CREDIT_LINE_REGULAR"]);
  tx(s, maker, "drawdownResubmit", terms(requestOf(s, id), { drawdownProduct: "CREDIT_LINE_REGULAR" }));
  assert.deepEqual([requestOf(s, id).status, requestOf(s, id).terms.drawdownProduct, requestOf(s, id).terms.rate], ["Pending", "CREDIT_LINE_REGULAR", 11]);
  // The only drawdown on its sanction may still change its own Product Type when corrected.
  const t = fresh();
  const only = drawdown(t, { drawdownProduct: "CREDIT_LINE_REGULAR" }).id;
  tx(t, checker, "requestDecide", { id: only, decision: "Pushback", reason: "Wrong product" });
  tx(t, maker, "drawdownResubmit", terms(requestOf(t, only), { drawdownProduct: "CREDIT_LINE_TRANCHE" }));
  assert.equal(requestOf(t, only).terms.drawdownProduct, "CREDIT_LINE_TRANCHE");
});

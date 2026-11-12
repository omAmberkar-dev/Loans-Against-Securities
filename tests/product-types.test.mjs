import test from "node:test";
import assert from "node:assert/strict";
import { seed } from "./helpers/sample-workspace.mjs";
import { command } from "../server/services/index.mjs";
import {
  PRODUCT_TYPES,
  PRODUCT_TYPE_OPTIONS,
  checkProducts,
  drawdownBlock,
  lanOf,
  productOf,
  productOfLoanType,
  productTypeLabel,
  repaymentAllowed,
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
      ["Credit Line – Regular", "20A", "23A", "multiple", ["02"], "sanction"],
      ["Credit Line – Tranche Based", "20B", "23A", "multiple", ["02"], "drawdown"],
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

test("a new application needs its Product Type and keeps its SAP code and product", () => {
  const base = { customerId: "C0001", requested: 500000, startDate: "2026-11-04" };
  for (const [loanType, productId] of [["20C", "LAS03"], ["20A", "LAS01"], ["20B", "LAS02"]]) {
    const s = seed();
    const { id } = tx(s, maker, "proposalCreate", { ...base, loanType });
    const p = s.proposals.find((x) => x.id === id);
    assert.deepEqual([p.loanType, p.productId], [loanType, productId]);
  }
  const s = seed();
  assert.throws(() => tx(s, maker, "proposalCreate", base), /Select the Product Type/);
  assert.throws(() => tx(s, maker, "proposalCreate", { ...base, loanType: "ZZZ" }), /Product Type "ZZZ" is not one LAS offers/);
  // Corrected before the checker approves: the product follows the code.
  const { id } = tx(s, maker, "proposalCreate", { ...base, loanType: "20C" });
  tx(s, maker, "proposalEdit", { id, loanType: "20B" });
  const p = s.proposals.find((x) => x.id === id);
  assert.deepEqual([p.loanType, p.productId], ["20B", "LAS02"]);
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
const as = (loanType) => {
  const s = seed();
  const p = s.proposals.find((x) => x.id === "P2026-001");
  p.loanType = loanType;
  // No drawdown yet: the seed's own loan on it is set aside.
  s.loans = s.loans.filter((l) => l.proposalId !== p.id);
  return s;
};

test("a Term Loan takes one drawdown, counting one awaiting approval; Bullet or EMI", () => {
  const s = as("20C");
  assert.throws(() => drawdown(s, { repaymentType: "01", repaymentFreq: "01" }), /A Term Loan drawdown takes Bullet or EMI repayment only/);
  const { id } = drawdown(s, { repaymentType: "03", repaymentFreq: "01" });
  // Pending is enough to refuse a second.
  assert.throws(() => drawdown(s), /A Term Loan permits one drawdown, and this sanction already has one/);
  tx(s, checker, "requestDecide", { id, decision: "Approve" });
  assert.throws(() => drawdown(s), /permits one drawdown/);
  // A rejected one does not count.
  const t = as("20C");
  const first = drawdown(t).id;
  tx(t, checker, "requestDecide", { id: first, decision: "Reject", reason: "Wrong amount" });
  drawdown(t);
});

test("a credit line takes many drawdowns under its one Sanction No., Bullet only", () => {
  for (const loanType of ["20A", "20B"]) {
    const s = as(loanType);
    assert.throws(() => drawdown(s, { repaymentType: "03", repaymentFreq: "01" }), /drawdown takes Bullet repayment only/);
    const a = drawdown(s).id;
    const b = drawdown(s).id;
    tx(s, checker, "requestDecide", { id: a, decision: "Approve" });
    tx(s, checker, "requestDecide", { id: b, decision: "Approve" });
    // Every drawdown is its own loan, all on the same sanction.
    assert.deepEqual(s.loans.filter((l) => l.proposalId === "P2026-001").map((l) => l.requestId).sort(), [a, b].sort());
  }
});

test("a legacy LAS sanction from SAP is a Term Loan", () => {
  const s = as("LAS");
  drawdown(s);
  assert.throws(() => drawdown(s), /A Term Loan permits one drawdown/);
});

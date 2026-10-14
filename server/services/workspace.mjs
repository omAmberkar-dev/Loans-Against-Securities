/* Whole-workspace operations: the client snapshot and the administrator reset. */
import { pledgeStages, productCategories, stages } from "../workspace/seed.mjs";
import { audit } from "./ledger.mjs";
import { migrate } from "./policy.mjs";
import { applyPrincipal, repaymentSchedule } from "./schedule.mjs";
import { find } from "./validation.mjs";
import {
  bookConcentration,
  drawingPower,
  saleQuote,
  stressTest,
  valuation,
} from "./valuation.mjs";
import { drawable, pendingDrawdowns } from "./commands/loans.mjs";
export function snapshot(s) {
  migrate(s);
  const loans = s.loans.map((l) => {
    const copy = structuredClone(l);
    if (!copy.schedule) {
      copy.schedule = repaymentSchedule(copy, find(s.proposals, l.proposalId));
      applyPrincipal(copy, copy.original - copy.principal);
    }
    return copy;
  });
  return {
    ...s,
    loans,
    saleQuotes: Object.fromEntries(
      s.collateral
        .filter((c) => c.status === "Pledged")
        .map((c) => [c.id, saleQuote(s, c.proposalId, c.id)]),
    ),
    customers: s.customers.map((c) => ({
      ...c,
      documents: c.documents.map(({ content, ...d }) => d),
    })),
    stages,
    pledgeStages,
    productCategories,
    valuations: Object.fromEntries(
      s.proposals.map((p) => [p.id, valuation(s, p.id)]),
    ),
    /* What each approved sanction may still draw, after the drawdowns already waiting
       for the checker: the drawdown form's limit (the server checks the same). */
    drawingPower: Object.fromEntries(
      s.proposals
        .filter(drawable)
        .map((p) => [p.id, Math.max(0, drawingPower(s, p) - pendingDrawdowns(s, p.id))]),
    ),
    concentration: bookConcentration(s),
    /* A standing set of shocks so the risk page has something to draw without a
       round trip; the slider asks /api/scenario for anything else. */
    scenarios: [-10, -20, -30].map((shock) => stressTest(s, shock)),
  };
}

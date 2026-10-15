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
/*
 * The collections an administrator's reset empties: everything the workspace has
 * transacted. What is NOT here is the point of the list — the loan products and their
 * SAP product types, the securities master and the LTV and policy settings stay, because
 * they are how the product is configured rather than what it has done. The coded status
 * tables (stages, pledgeStages) live in code and cannot be reset at all.
 */
export const RESET_COLLECTIONS = [
  "customers",
  "customerRequests",
  "proposals",
  "collateral",
  "loans",
  "requests",
  "receipts",
  "invoices",
  "margins",
  "sales",
  "mandates",
  "presentations",
  "journals",
  "notifications",
  "runs",
];
/**
 * Empties the workspace back to its configuration, and returns how many records of each
 * kind went. The audit trail is append-only and survives: a record of what was removed is
 * the one thing a reset must not remove, and the reset itself becomes its newest row.
 */
export function resetWorkspace(s, u) {
  const removed = {};
  for (const key of RESET_COLLECTIONS) {
    removed[key] = (s[key] || []).length;
    s[key] = [];
  }
  /* Customer codes are numbered from a counter in the workspace, not from the records,
     so it has to go back with them — otherwise the first customer created after a reset
     would be LASC-000006 on an empty book. */
  s.counters = { ...s.counters, customerCode: 0 };
  const detail =
    Object.entries(removed)
      .filter(([, n]) => n > 0)
      .map(([kind, n]) => `${kind}: ${n}`)
      .join(", ") || "nothing to remove";
  audit(s, u, "WORKSPACE_RESET", "LAS Central", detail);
  return removed;
}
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
    customerRequests: s.customerRequests || [],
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

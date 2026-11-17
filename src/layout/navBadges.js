/*
 * The sidebar's alert counts (human, 2026-11-17): for each page, how many things in the workspace wait
 * on the signed-in role there. Counted from what the workspace has already read, so a badge costs no
 * request. A page with nothing waiting gets no entry (no badge, never a "0").
 *   proposals            checker: applications at the Sanction Checker (stage 30, not returned);
 *                        maker: applications sent back to the maker
 *   loans                checker: drawdown and servicing requests awaiting approval
 *   limits               open margin shortfalls
 *   closure              checker: closures awaiting approval
 */
import { CLOSURE_STATUS } from "../utils/closure.js";

export function navBadges({ data, maker, checker }) {
  const proposals = data?.proposals || [];
  const counts = {
    proposals: checker ? proposals.filter((p) => p.stage === 30 && !p.returned).length : maker ? proposals.filter((p) => p.returned).length : 0,
    loans: checker ? (data?.requests || []).filter((r) => r.status === "Pending").length : 0,
    limits: (data?.margins || []).filter((m) => m.status !== "Resolved").length,
    closure: checker ? (data?.closures || []).filter((c) => c.status === CLOSURE_STATUS.pending).length : 0,
  };
  return Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));
}

/* 99+ for a long count, so the pill stays small. */
export const badgeText = (n) => (n > 99 ? "99+" : String(n));

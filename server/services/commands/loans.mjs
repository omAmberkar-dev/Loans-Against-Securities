/*
 * Command handlers for loans: drawdowns, servicing requests, the checker's decision on
 * them, and closure.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { PLEDGE_FINAL } from "../../db/seed.mjs";
import { accrue, journal } from "../ledger.mjs";
import { marginScan } from "../margin.mjs";
import { addMonths, repaymentSchedule } from "../schedule.mjs";
import {
  check,
  find,
  id,
  kycDone,
  number,
  own,
  round,
  text,
  today,
} from "../validation.mjs";
import { valuation } from "../valuation.mjs";
function servicingRequest(s, u, b, { action }) {
  let entity;
  const p = find(s.proposals, b.proposalId);
  check(
    p.stage === 80,
    "Servicing is available only for active facilities.",
  );
  const type = {
    releaseRequest: "Release",
    waiverRequest: "Waiver",
    refundRequest: "Refund",
  }[action];
  const r = {
    id: id("REQ"),
    type,
    proposalId: p.id,
    amount: type === "Release" ? 0 : number(b.amount, 0.01),
    collateralId: b.collateralId,
    receiptId: b.receiptId,
    status: "Pending",
    createdAt: today(),
    createdBy: u.username,
    reference: text(b.reference, "Reason / reference"),
  };
  if (type === "Release")
    check(
      find(s.collateral, b.collateralId).proposalId === p.id,
      "Collateral does not belong to this facility.",
    );
  if (type === "Refund")
    check(
      find(s.receipts, b.receiptId).proposalId === p.id,
      "Receipt does not belong to this facility.",
    );
  s.requests.unshift(r);
  entity = r.id;
  return entity;
}
export const loanCommands = {
  drawdownRequest(s, u, b) {
    let entity;
    const p = find(s.proposals, b.proposalId);
    check(
      [70, 80].includes(p.stage),
      "Complete sanction, KYC, agreement and pledge first.",
    );
    check(
      kycDone(find(s.customers, p.customerId).status) &&
        p.agreement &&
        p.feePaid,
      "Onboarding prerequisites are incomplete.",
    );
    if (p.productId === "LAS03")
      check(
        !s.loans.some((l) => l.proposalId === p.id),
        "Term loan permits one disbursement.",
      );
    const pending = s.requests
      .filter(
        (r) =>
          r.proposalId === p.id &&
          r.type === "Drawdown" &&
          r.status === "Pending",
      )
      .reduce((a, r) => a + r.amount, 0);
    const amount = number(b.amount, 1);
    check(
      amount + pending <= valuation(s, p.id).available,
      "Amount exceeds available drawing power, including pending requests.",
    );
    const r = {
      id: id("REQ"),
      type: "Drawdown",
      proposalId: p.id,
      amount,
      status: "Pending",
      createdAt: today(),
      createdBy: u.username,
      reference: text(b.reference, "Bank reference"),
    };
    s.requests.unshift(r);
    entity = r.id;
    return entity;
  },
  releaseRequest: servicingRequest,
  waiverRequest: servicingRequest,
  refundRequest: servicingRequest,
  requestDecide(s, u, b) {
    const r = find(s.requests, b.id);
    own(u, r);
    check(r.status === "Pending", "Request has already been processed.");
    check(
      ["Approve", "Reject"].includes(b.decision),
      "Choose an approval decision.",
    );
    if (b.decision === "Reject") {
      r.status = "Rejected";
      r.reason = text(b.reason, "Rejection reason");
      return;
    }
    const p = find(s.proposals, r.proposalId);
    accrue(s, today());
    if (r.type === "Drawdown") {
      check(
        [70, 80].includes(p.stage),
        "Facility is not available for drawing.",
      );
      check(
        r.amount <= valuation(s, p.id).available,
        "Drawing power changed; requested amount is no longer available.",
      );
      let l =
        p.productId === "LAS01"
          ? s.loans.find(
              (l) => l.proposalId === p.id && l.status === "Active",
            )
          : null;
      if (p.productId === "LAS03")
        check(
          !s.loans.some((l) => l.proposalId === p.id),
          "Term loan is already disbursed.",
        );
      if (l) {
        l.principal = round(l.principal + r.amount);
        l.original = round(l.original + r.amount);
        if (l.schedule?.length)
          l.schedule[l.schedule.length - 1].amount = round(
            l.schedule[l.schedule.length - 1].amount + r.amount,
          );
      } else {
        s.loans.unshift({
          id: id("LOAN"),
          proposalId: p.id,
          principal: r.amount,
          original: r.amount,
          interest: 0,
          accrued: 0,
          status: "Active",
          createdAt: today(),
          disbursedAt: today(),
          lastAccrued: today(),
          dpd: 0,
          maturity: addMonths(today(), p.tenure),
        });
      }
      for (const loan of s.loans.filter((x) => x.proposalId === p.id)) {
        if (!loan.schedule) loan.schedule = repaymentSchedule(loan, p);
      }
      p.nextBilling =
        p.nextBilling ||
        addMonths(today(), p.frequency === "Quarterly" ? 3 : 1);
      p.stage = 80;
      journal(s, r.id, r.amount, "Loan principal", "Bank", "1106");
    }
    if (r.type === "Release") {
      const c = find(s.collateral, r.collateralId);
      check(c.status === "Pledged", "Collateral is not pledged.");
      check(
        !s.sales.some(
          (x) => x.collateralId === c.id && x.status !== "Completed",
        ),
        "Collateral has a pending sale.",
      );
      c.status = "Released";
      /* Judged against the *initial* lending value, not the maintenance value: the
         buffer between the two absorbs price movement on collateral the customer
         already holds, and is not spare cover to be released on request. */
      check(
        valuation(s, p.id).drawShortfall === 0,
        "Release would leave a shortfall against the facility's drawing power.",
      );
    }
    if (r.type === "Substitution") {
      const out = find(s.collateral, r.collateralId);
      const incoming = find(s.collateral, r.incomingId);
      check(out.status === "Pledged", "The outgoing holding is not pledged.");
      check(
        incoming.status === "Pending" && incoming.pledgeStage >= PLEDGE_FINAL,
        "The incoming pledge is no longer awaiting confirmation.",
      );
      check(
        !s.sales.some(
          (x) => x.collateralId === out.id && x.status !== "Completed",
        ),
        "The outgoing holding has a pending sale.",
      );
      incoming.status = "Pledged";
      incoming.confirmedBy = u.username;
      incoming.substitutedFor = out.id;
      out.status = "Released";
      out.substitutedBy = incoming.id;
      // Validated only once both legs have moved, which is the point of doing them
      // together: an intermediate state is never persisted, because a failure here
      // rolls the whole command back.
      check(
        valuation(s, p.id).drawShortfall === 0,
        "Substitution would leave a shortfall against the facility's drawing power.",
      );
    }
    if (r.type === "Waiver") {
      const total = s.invoices
        .filter((i) => i.proposalId === p.id)
        .reduce((a, i) => a + i.balance, 0);
      check(r.amount <= total, "Waiver exceeds billed interest due.");
      let left = r.amount;
      for (const inv of s.invoices.filter(
        (i) => !r.salePrincipalOnly && i.proposalId === p.id && i.balance > 0,
      )) {
        const n = Math.min(inv.balance, left);
        inv.balance = round(inv.balance - n);
        left = round(left - n);
        if (!inv.balance) inv.status = "Settled";
      }
      left = r.amount;
      for (const l of s.loans.filter((l) => l.proposalId === p.id)) {
        const n = Math.min(left, l.interest);
        l.interest = round(l.interest - n);
        left = round(left - n);
      }
      journal(
        s,
        r.id,
        r.amount,
        "Interest waiver",
        "Interest receivable",
        "WAIVER",
      );
    }
    if (r.type === "Limit revision") {
      check(
        [70, 80].includes(p.stage),
        "Facility is no longer available for revision.",
      );
      const v = valuation(s, p.id);
      const reserved = s.requests
        .filter(
          (x) =>
            x.proposalId === p.id &&
            x.type === "Drawdown" &&
            x.status === "Pending",
        )
        .reduce((a, x) => a + x.amount, 0);
      check(
        r.amount <= v.eligible && r.amount >= v.outstanding + reserved,
        "Revised limit must cover exposure and pending draws, within current eligible collateral.",
      );
      p.sanction = r.amount;
    }
    if (r.type === "Refund") {
      const receipt = find(s.receipts, r.receiptId);
      check(
        receipt.status === "Allocated" && r.amount <= receipt.unallocated,
        "Refund exceeds unallocated receipt balance.",
      );
      receipt.unallocated = round(receipt.unallocated - r.amount);
      journal(s, r.id, r.amount, "Customer clearing", "Bank", "REFUND");
    }
    r.status = "Approved";
    r.approvedBy = u.username;
    marginScan(s);
  },
  closeLoan(s, u, b) {
    const p = find(s.proposals, b.id);
    check(p.stage === 80, "Only an active facility can close.");
    accrue(s, today());
    check(
      valuation(s, p.id).outstanding === 0,
      "Clear principal, interest and accruals before closure.",
    );
    check(
      !s.collateral.some(
        (c) =>
          c.proposalId === p.id && ["Pledged", "Pending"].includes(c.status),
      ),
      "Release all collateral before closure.",
    );
    check(
      !s.requests.some(
        (r) => r.proposalId === p.id && r.status === "Pending",
      ) &&
        !s.receipts.some(
          (r) =>
            r.proposalId === p.id &&
            (r.status === "Pending" || r.unallocated > 0),
        ),
      "Resolve pending requests and receipts, including refunds, before closure.",
    );
    s.loans
      .filter((l) => l.proposalId === p.id)
      .forEach((l) => (l.status = "Closed"));
    p.stage = 90;
  },
};

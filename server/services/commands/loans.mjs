/*
 * Command handlers for loans: drawdowns, servicing requests, the checker's decision on
 * them, and closure.
 *
 * Each handler receives the workspace (s), the signed-in user (u) and the request
 * payload (b), and mutates the workspace in place. It returns the id of the record it
 * created when that differs from b.id; commands/index.mjs audits and returns it.
 */
import { PLEDGE_FINAL } from "../../workspace/seed.mjs";
import { accrue, journal } from "../ledger.mjs";
import { marginScan } from "../margin.mjs";
import { addMonths, repaymentSchedule } from "../schedule.mjs";
import {
  check,
  date,
  find,
  id,
  number,
  own,
  round,
  shown,
  optionalText,
  text,
  today,
} from "../validation.mjs";
import { termMonths } from "../loan-application.mjs";
import { feesOf } from "../fees.mjs";
import { drawingPower, valuation } from "../valuation.mjs";

/* A sanction a drawdown may be raised on: approved by the checker (stage 31) and not
   rejected, returned or closed (human, 2026-10-06: any approved sanction, without waiting
   for the fee, KYC, agreement and pledge steps). */
export const drawable = (p) => p.stage >= 31 && p.stage <= 80 && !p.returned;
/* What the drawdowns waiting for the checker on a sanction add up to. */
export const pendingDrawdowns = (s, pid) =>
  round(
    s.requests
      .filter((r) => r.proposalId === pid && r.type === "Drawdown" && r.status === "Pending")
      .reduce((a, r) => a + r.amount, 0),
  );
/* A drawdown's terms, key → value (LasDrawdown, human, 2026-10-08). The form sends the
   key; LAS stores the value ("Monthly"); only the call to SAP passes the key again
   (keyOf, server/integrations/sap/drawdown.mjs). */
export const INTEREST_CATEGORIES = { 1: "Fixed", 2: "Variable" };
export const DRAWDOWN_FREQUENCIES = { "01": "Monthly", "02": "Quarterly", "03": "Semi-Annually", "04": "Annually", "05": "End of Term" };
export const CALC_METHODS = { 3: "ACT/365", 4: "ACT/366", 6: "ACT/ACTY" };
export const MONTH_END = { "01": "Yes", "02": "No" };
const isKey = (map, v) => typeof v === "string" && Object.hasOwn(map, v);
/* A stored value → its key for SAP; undefined for anything not in the list. */
export const keyOf = (map, value) => Object.keys(map).find((k) => map[k] === value);
/* A frequency as its value: a stored one ("Monthly"), or a key from before ("01"). */
const frequencyValue = (v) => (isKey(DRAWDOWN_FREQUENCIES, v) ? DRAWDOWN_FREQUENCIES[v] : v);
/* The running loan a credit line's drawdown is added to, if there is one. */
const runningLoan = (s, p) =>
  p.productId === "LAS01"
    ? s.loans.find((l) => l.proposalId === p.id && l.status === "Active")
    : null;
/*
 * A drawdown's own terms, checked against its sanction: the dates within the sanction's,
 * the rate within the bounds a sanction's rate has, the interest category, frequency,
 * calculation method and month end as SAP's codes, and SAP's loan product type
 * (ZFS_SD_TRMMASTER, 3 characters) when one is sent. LAS itself still accrues on its
 * own day basis whatever the calculation method. The loan keeps its sanction's
 * repayment type: the popup has none.
 */
function drawdownTerms(s, p, b) {
  const startDate = date(b.startDate),
    endDate = date(b.endDate);
  check(startDate <= endDate, "The drawdown end date cannot be before its start date.");
  if (p.startDate)
    check(startDate >= p.startDate, `The drawdown cannot start before its sanction (${shown(p.startDate)}).`);
  if (p.endDate)
    check(endDate <= p.endDate, `The drawdown cannot end after its sanction (${shown(p.endDate)}).`);
  check(isKey(INTEREST_CATEGORIES, b.interestCategory), "Select an interest category.");
  check(isKey(DRAWDOWN_FREQUENCIES, b.frequency), "Select an interest frequency.");
  check(isKey(CALC_METHODS, b.interestCalc), "Select the interest calculation method.");
  check(isKey(MONTH_END, b.monthEnd), "Say whether the drawdown is month end.");
  const productType = String(b.productType ?? "").trim().toUpperCase();
  check(!productType || /^[A-Z0-9]{1,3}$/.test(productType), "Select a product type from SAP's list.");
  const terms = {
    startDate,
    endDate,
    ...(productType && { productType }),
    interestCategory: INTEREST_CATEGORIES[b.interestCategory],
    rate: number(b.rate, 0.01, 50),
    frequency: DRAWDOWN_FREQUENCIES[b.frequency],
    interestCalc: CALC_METHODS[b.interestCalc],
    monthEnd: MONTH_END[b.monthEnd],
  };
  // A credit line runs one loan: a further drawdown joins it, on its terms.
  const l = runningLoan(s, p);
  if (l)
    check(
      terms.rate === (l.rate ?? p.rate) && terms.frequency === frequencyValue(l.frequency ?? p.frequency),
      `This credit line's running loan is at ${l.rate ?? p.rate}%, ${frequencyValue(l.frequency ?? p.frequency)}; a further drawdown joins it on the same terms.`,
    );
  return terms;
}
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
    reference: optionalText(b.reference, "Reason / reference"),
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
  drawdownRequest(s, u, b, { pre } = {}) {
    let entity;
    const p = find(s.proposals, b.proposalId);
    check(drawable(p), "Only an approved sanction can be drawn.");
    if (p.productId === "LAS03")
      check(
        !s.loans.some((l) => l.proposalId === p.id),
        "Term loan permits one disbursement.",
      );
    const amount = number(b.amount, 1);
    const terms = drawdownTerms(s, p, b);
    check(
      amount + pendingDrawdowns(s, p.id) <= drawingPower(s, p),
      "Amount exceeds available drawing power, including pending requests.",
    );
    const r = {
      id: id("REQ"),
      type: "Drawdown",
      proposalId: p.id,
      amount,
      // The drawdown's own terms; the loan it makes runs on them (requestDecide).
      terms,
      // Fee/Charges: posted on the drawdown's TRM deal when the checker's Approve creates it.
      fees: feesOf(b.fees),
      // SAP's serial number of its LasDrawdown row (live mode), the Drawdown No; "" otherwise.
      sapSrNo: pre?.lasDrawdown?.srNo || "",
      status: "Pending",
      createdAt: today(),
      createdBy: u.username,
    };
    s.requests.unshift(r);
    entity = r.id;
    return entity;
  },
  releaseRequest: servicingRequest,
  waiverRequest: servicingRequest,
  refundRequest: servicingRequest,
  requestDecide(s, u, b, { pre } = {}) {
    const r = find(s.requests, b.id);
    own(u, r);
    check(r.status === "Pending", "Request has already been processed.");
    check(
      ["Approve", "Reject", "Pushback"].includes(b.decision),
      "Choose an approval decision.",
    );
    if (b.decision !== "Approve") {
      r.status = b.decision === "Reject" ? "Rejected" : "Reversed";
      r.reason = text(b.reason, b.decision === "Reject" ? "Rejection reason" : "Pushback remarks");
      return;
    }
    const p = find(s.proposals, r.proposalId);
    accrue(s, today());
    if (r.type === "Drawdown") {
      check(drawable(p), "Facility is not available for drawing.");
      check(
        r.amount <= drawingPower(s, p),
        "Drawing power changed; requested amount is no longer available.",
      );
      let l = runningLoan(s, p);
      // A request raised before drawdowns had terms runs on the sanction's.
      const t = r.terms;
      // The drawdown's TRM deal (live mode, irate.mjs): SAP's FinancialTransaction.
      if (pre?.instrument)
        r.sapInstrument = {
          number: pre.instrument.number,
          companyCode: pre.instrument.companyCode,
          frequencySet: true,
          feesPosted: pre.instrument.feesPosted || 0,
          settled: !!pre.instrument.settled,
        };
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
          maturity: t ? t.endDate : addMonths(today(), p.tenure),
          ...(t && {
            requestId: r.id,
            ...(r.sapInstrument && { sapTransaction: r.sapInstrument.number }),
            startDate: t.startDate,
            ...(t.productType && { productType: t.productType }),
            rate: t.rate,
            interestCategory: t.interestCategory,
            frequency: t.frequency,
            interestCalc: t.interestCalc,
            monthEnd: t.monthEnd,
          }),
        });
      }
      for (const loan of s.loans.filter((x) => x.proposalId === p.id)) {
        if (!loan.schedule)
          loan.schedule = repaymentSchedule(
            loan,
            // A drawdown with its own end date runs to it, on its sanction's repayment type.
            loan.requestId
              ? { ...p, tenure: termMonths(loan.disbursedAt, loan.maturity) }
              : p,
          );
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
  drawdownResubmit(s, u, b) {
    const r = find(s.requests, b.id);
    check(r.type === "Drawdown", "Select a drawdown request.");
    check(r.status === "Reversed", "Only a drawdown returned by the checker can be resubmitted.");
    /* Any maker may correct it (the role is checked in permissions.mjs): SAP records every
       drawdown as created by its technical user (LasDrawdown CreatedBy, e.g. FS_DEV), never
       the LAS maker, so "the maker who raised it" cannot be told from SAP (human, 2026-10-27). */
    const p = find(s.proposals, r.proposalId);
    check(drawable(p), "Facility is not available for drawing.");
    r.amount = number(b.amount, 1);
    r.terms = drawdownTerms(s, p, b);
    check(r.amount <= drawingPower(s, p), "Amount exceeds available drawing power.");
    r.status = "Pending";
    r.resubmittedBy = u.username;
    r.resubmittedOn = today();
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
            (["Pending", "Approved"].includes(r.status) || r.unallocated > 0),
        ),
      "Resolve pending requests and receipts, including refunds, before closure.",
    );
    s.loans
      .filter((l) => l.proposalId === p.id)
      .forEach((l) => (l.status = "Closed"));
    p.stage = 90;
  },
};

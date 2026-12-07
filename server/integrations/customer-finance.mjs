/*
 * A Customer Onboarding portal customer's money with LAS (human, 2026-11-02): their facilities,
 * drawdowns, dues and payments, for the portal's Dashboard, Cashflow & Transactions, Drawdown
 * History, Repayment Schedule and Payments & Receipts. Read only, through the same partner
 * lookup as the journey (PORTAL-<id>, portal-customer.mjs); every row is filtered to that
 * partner here, so nothing of another customer's leaves LAS.
 *
 * Where each figure comes from (SAP, read on every request; LAS keeps nothing):
 *
 *   facilities   approved ZFS_LAS_WEB_T001 rows; Utilised and Available are LAS's own figures
 *                (valuation.mjs, as GET /api/sap/drawdowns): Utilised is the drawn total of the
 *                approved drawdowns, Available the drawing power net of pending drawdowns
 *   drawdowns    LasDrawdown rows on those facilities; Disbursed is the deal's paid-out flow
 *                (category 10) once SAP shows it posted, with its date. Each carries the journey's
 *                approval stage and dated steps (customer-journey.mjs drawdownStages), and where
 *                the approval stands: with the maker (returned), the checker, approved or rejected
 *                (LAS has no authorizer step for a drawdown)
 *   dues         ZFS_LAS_WEB_T008 (AllocationItem): SAP writes each deal's flows when the deal
 *                is made; Zamt is scheduled, ZaAmt paid so far, and what is left is the
 *                difference (allocation.mjs). The disbursement's own flow is never a due
 *   charged      the deal's flows SAP shows posted (TreasuryFlow, TBB1 done), as the Invoicing
 *                screen reads them: interest is flow 1200, principal 1110 / 1140 / 1120, GST
 *                the GST flow types, every other flow a fee
 *   payments     ZFS_LAS_WEB_T007 receipts of the partner; what each paid, due by due, is
 *                ZFS_LAS_WEB_T013 (allocation history); its allocation state (pending approval,
 *                unallocated, partially allocated, allocated) is the receipt's status and what
 *                SAP still holds on it (ZbAmt), as the Allocations screen reads them
 *   transactions money paid out, the customer's receipts (split by what they paid), and the
 *                interest, fees and GST SAP has posted to their deals (charges: billed, not cash,
 *                so never in the inflow and outflow totals)
 *
 * What never leaves: a SAP user, a checker's remark, an FI accounting document number, an
 * Allocation No. or SAP's error text. A source SAP could not answer is null with its flag
 * false in `available`, so the portal says "can't be shown" instead of showing a zero.
 */
import { ownProduct } from "../../src/utils/productTypes.js";
import { localStamp } from "../services/index.mjs";
import { pendingDrawdowns } from "../services/commands/loans.mjs";
import { RECEIPT_STATUS } from "../services/receipts.mjs";
import { drawingPower, valuation } from "../services/valuation.mjs";
import { workspaceFromSap } from "../workspace/sap-workspace.mjs";
import { findSapCustomerForApplication } from "./portal-customer.mjs";
import { ALLOCATION_HISTORY_SET, ALLOCATION_SET, flowAdvance, flowRemaining, gstTypesOf, PAID_OUT_CATEGORY, readFlowTypes } from "./sap/allocation.mjs";
import { sapService } from "./sap/customer.mjs";
import { LAS_DRAWDOWN_SET } from "./sap/drawdown.mjs";
import { DUES_FLOWS, INTEREST_FLOW, lasDeals, latestActivity, POSTED_STATUS, readDealsFlows } from "./sap/invoice-report.mjs";
import { readLasSanctionRows } from "./sap/loan-sanction.mjs";
import { readReceiptRows } from "./sap/receipt.mjs";
import { readAll } from "./sap/security-class.mjs";
import { purposeLabel, utrTypeLabel } from "../../src/pages/collections/receiptCodes.js";

const text = (v) => String(v ?? "").trim();
const unpadded = (n) => text(n).replace(/^0+(?=\d)/, "");
const paise = (v) => Math.round((Number(v) || 0) * 100);
const rupees = (p) => p / 100;
const sum = (rows, pick) => rupees(rows.reduce((a, r) => a + paise(pick(r)), 0));
const APPROVED_STAGE = 80;
/* A due falling within this many days is "due" rather than "upcoming". */
export const DUE_WINDOW_DAYS = 7;

const addDays = (iso, days) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/* A flow type's place in the money: disbursement, principal, interest, tax (GST) or fee. */
export function kindOf(flowType, category, { types = new Map(), gst = {} } = {}) {
  const t = text(flowType);
  if (text(category) === PAID_OUT_CATEGORY || types.get(t)?.category === PAID_OUT_CATEGORY) return "disbursement";
  if (t === INTEREST_FLOW) return "interest";
  if (DUES_FLOWS.includes(t)) return "principal";
  if (Object.values(gst).map(text).includes(t)) return "tax";
  return "fee";
}

/*
 * A due's status for the customer, as of `today`: paid (nothing left), overdue (past its date
 * with something left), due (within DUE_WINDOW_DAYS), partially paid (something paid, not yet
 * due) or upcoming.
 */
export function dueStatus({ dueDate, paid, outstanding }, today) {
  if (paise(outstanding) <= 0) return "paid";
  if (dueDate && dueDate < today) return "overdue";
  if (dueDate && dueDate <= addDays(today, DUE_WINDOW_DAYS)) return "due";
  if (paise(paid) > 0) return "partially_paid";
  return "upcoming";
}

/* A receipt's state for the customer: only an approved or allocated one is a confirmed payment. */
export function paymentStatus(r) {
  if (r.cancelled || r.writtenOff) return "cancelled";
  if (r.status === RECEIPT_STATUS.rejected) return "rejected";
  if (r.status === RECEIPT_STATUS.allocated) return "allocated";
  if (r.status === RECEIPT_STATUS.approved) return "confirmed";
  // Pending, or sent back to the maker for correction: still being verified.
  return "pending";
}
const CONFIRMED = new Set(["confirmed", "allocated"]);

/*
 * Where a receipt's money stands, as the Allocations screen words it: pending approval until the
 * checker approves it, then unallocated (nothing applied yet), partially allocated (some applied,
 * some still held, SAP's ZbAmt) or allocated (nothing left). Rejected and cancelled stay as they are.
 */
export function allocationStatus({ status, amount, unapplied }) {
  if (status === "pending") return "pending_approval";
  if (!CONFIRMED.has(status)) return status;
  if (status === "allocated" || paise(unapplied) <= 0) return "allocated";
  return paise(unapplied) < paise(amount) ? "partially_allocated" : "unallocated";
}

/* A drawdown's approval as the customer follows it, from its journey stage: LAS has a maker and a checker, no authorizer. */
export const APPROVAL_OF_STAGE = {
  returned_to_maker: "maker",
  with_checker: "checker",
  approved: "approved",
  disbursed: "approved",
  settled: "approved",
  not_approved: "rejected",
};
const CHARGE_TYPE = { interest: "interest_charge", fee: "fee_charge", tax: "fee_charge" };

/* Which drawdown a receipt, due or flow belongs to: the customer's own deals only. */
const dealKey = (companyCode, deal) => `${text(companyCode)}/${unpadded(deal)}`;

/*
 * The pure half (for the tests): everything from rows already read and filtered to the
 * partner. `flows`, `dues` and `history` may be null (SAP could not answer); `receipts` too.
 */
export function financeOf({ partner, s, flows, types = new Map(), gst = {}, dues, receipts, history, today = localStamp().date, journey = null, penal = [] }) {
  const own = new Map(); // company/deal → the drawdown
  for (const r of s.requests) if (r.sapInstrument?.number) own.set(dealKey(r.sapInstrument.companyCode, r.sapInstrument.number), r);
  const proposalOf = (r) => s.proposals.find((p) => p.id === r.proposalId);
  const kind = (flowType, category) => kindOf(flowType, category, { types, gst });

  // Posted flows by deal: the disbursement actually paid out, and what SAP has charged.
  const flowRows = (flows || []).filter((f) => own.has(dealKey(f.CompanyCode, f.FinancialTransaction)));
  const posted = (f) => text(f.FinTransFlowPostingStatus) === POSTED_STATUS;
  const paidOut = new Map(); // company/deal → { amount, date, posted }
  for (const f of flowRows) {
    if (kind(f.FinTransFlowType, f.FinTransFlowCategory) !== "disbursement") continue;
    const k = dealKey(f.CompanyCode, f.FinancialTransaction);
    const prev = paidOut.get(k) || { amount: 0, date: "", posted: true };
    paidOut.set(k, {
      amount: prev.amount + paise(f.FinTransFlowPaytAmt),
      date: [prev.date, text(f.FinTransFlowPaymentDueDate)].filter(Boolean).sort()[0],
      posted: prev.posted && posted(f),
    });
  }
  // Each deal's progress as the journey reads it (disbursed, settled), for the drawdown's stage. `journey` is
  // customer-journey.mjs's { drawdownStages, dealProgress }; without it a drawdown carries no stage.
  const progress = new Map(); // company/deal → { disbursed, settled, disbursedOn, settledOn }
  for (const companyCode of journey ? new Set(flowRows.map((f) => text(f.CompanyCode))) : [])
    for (const [deal, p] of journey.dealProgress(flowRows.filter((f) => text(f.CompanyCode) === companyCode), types, today)) progress.set(dealKey(companyCode, deal), p);

  const drawdowns = s.requests
    .map((r) => {
      const p = proposalOf(r);
      const deal = r.sapInstrument?.number ? dealKey(r.sapInstrument.companyCode, r.sapInstrument.number) : "";
      const out = deal ? paidOut.get(deal) : null;
      const disbursed = !!out && out.posted && out.amount > 0;
      const status =
        r.status === "Rejected" ? "rejected" : r.status === "Approved" ? (disbursed ? "disbursed" : "approved") : r.status === "Pending" ? "pending_approval" : "submitted";
      const stages = journey ? journey.drawdownStages(r, deal ? progress.get(deal) : null) : {};
      return {
        id: dealKey(p?.companyCode || r.sapInstrument?.companyCode, r.sapSrNo).replace("/", "-"),
        applicationNo: r.sapSrNo,
        disbursementNo: unpadded(r.sapInstrument?.number) || "",
        sanctionNo: unpadded(p?.sanctionNo) || unpadded(r.sanctionNo),
        currency: p?.currency || "INR",
        requestedAmount: r.amount,
        // SAP makes the deal at the requested amount: once approved that is the approved amount.
        approvedAmount: r.status === "Approved" ? r.amount : null,
        disbursedAmount: disbursed ? rupees(out.amount) : null,
        appliedOn: r.createdAt || "",
        approvedOn: r.status === "Approved" ? r.decidedOn || "" : "",
        disbursedOn: disbursed ? out.date : "",
        rate: r.terms?.rate ?? null,
        maturityDate: r.terms?.endDate || "",
        status,
        approval: APPROVAL_OF_STAGE[stages.stage],
        ...stages,
        // The Drawdown Memo's id in the journey's documents (customer-journey.mjs), once it is approved.
        documentId: r.status === "Approved" ? `${text(p?.companyCode || r.sapInstrument?.companyCode)}-${text(r.sapSrNo)}` : "",
      };
    })
    .sort((a, b) => b.appliedOn.localeCompare(a.appliedOn) || b.applicationNo.localeCompare(a.applicationNo));
  const disbursementOf = (companyCode, deal) => {
    const r = own.get(dealKey(companyCode, deal));
    return r ? unpadded(r.sapInstrument.number) : "";
  };
  const sanctionOfDeal = (companyCode, deal) => {
    const r = own.get(dealKey(companyCode, deal));
    return unpadded((r && proposalOf(r)?.sanctionNo) || r?.sanctionNo);
  };

  // The schedule: every T008 due of the customer's deals (never the disbursement itself).
  let schedule = null;
  if (dues) {
    const rows = dues
      .filter((d) => own.has(dealKey(d.companyCode, d.disbursementNo)))
      .map((d) => ({ ...d, kind: kind(d.flowType, "") }))
      .filter((d) => d.kind !== "disbursement");
    const instalments = new Map(); // deal → its due dates in order
    for (const d of rows) {
      const k = dealKey(d.companyCode, d.disbursementNo);
      instalments.set(k, [...new Set([...(instalments.get(k) || []), d.dueDate])].sort());
    }
    schedule = rows
      .map((d) => {
        const k = dealKey(d.companyCode, d.disbursementNo);
        const line = {
          id: `${k}/${d.payDate}/${d.flowType}/${d.reference}`,
          disbursementNo: disbursementOf(d.companyCode, d.disbursementNo),
          sanctionNo: sanctionOfDeal(d.companyCode, d.disbursementNo),
          instalment: instalments.get(k).indexOf(d.dueDate) + 1,
          dueDate: d.dueDate,
          kind: d.kind,
          description: d.flowName || types.get(d.flowType)?.name || d.flowType,
          amount: d.flowAmount,
          // What paid the due itself; beyond it is an advance, held for the next due.
          paid: rupees(paise(d.amount) - paise(d.advance)),
          advance: d.advance,
          outstanding: d.remaining,
          currency: "INR",
        };
        return { ...line, status: dueStatus(line, today) };
      })
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.disbursementNo.localeCompare(b.disbursementNo) || a.kind.localeCompare(b.kind));
    // The penal charges LAS has calculated and SAP does not hold yet (invoice-report.mjs readDealPenal), month by month: shown beside the
    // dues, marked `calculated`, never paid. What SAP holds is already in the rows above (T008).
    for (const p of penal || []) {
      const k = dealKey(p.companyCode, p.disbursementNo);
      if (!own.has(k)) continue;
      const dates = [...new Set([...(instalments.get(k) || []), ...(p.lines || []).map((l) => l.to)])].sort();
      (p.lines || []).forEach((l, i) => {
        const line = {
          id: `${k}/${l.to}/1430/calculated-${i + 1}`,
          disbursementNo: disbursementOf(p.companyCode, p.disbursementNo),
          sanctionNo: sanctionOfDeal(p.companyCode, p.disbursementNo),
          instalment: dates.indexOf(l.to) + 1,
          dueDate: l.to,
          kind: "fee",
          description: "Loan: Penal Charges (calculated, not yet posted)",
          calculated: true,
          amount: l.amount,
          paid: 0,
          advance: 0,
          outstanding: l.amount,
          currency: "INR",
        };
        schedule.push({ ...line, status: dueStatus(line, today) });
      });
    }
    schedule.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.disbursementNo.localeCompare(b.disbursementNo) || a.kind.localeCompare(b.kind));
  }

  // Payments: the partner's receipts, with what each paid due by due when SAP's history says.
  const payments =
    receipts &&
    receipts
      .filter((r) => unpadded(r.customerCode) === partner)
      .map((r) => {
        const status = paymentStatus(r);
        // A line naming a deal that is not the customer's is left out: nothing of another customer's leaves LAS.
        const lines = (history ? r.allocationHistory || [] : null)
          ?.filter((h) => !unpadded(h.disbursementNo) || own.has(dealKey(h.companyCode || r.companyCode, h.disbursementNo)))
          .map((h) => ({
            disbursementNo: unpadded(h.disbursementNo),
            sanctionNo: (unpadded(h.disbursementNo) && sanctionOfDeal(h.companyCode || r.companyCode, h.disbursementNo)) || unpadded(h.sanctionNo),
            dueDate: h.payDate,
            kind: kind(h.flowType, ""),
            description: h.flowName || types.get(h.flowType)?.name || h.flowType,
            amount: h.amount,
            appliedOn: h.date,
          }));
        const unapplied = CONFIRMED.has(status) ? r.remaining : 0;
        return {
          id: `${r.companyCode}-${r.srNo}`,
          receiptNo: r.srNo,
          paymentDate: r.date,
          reference: r.utrNo,
          // The payment mode and purpose as LAS's receipt screens word them (receiptCodes.js).
          referenceType: r.utrType ? utrTypeLabel(r.utrType) : "",
          purpose: r.purpose ? purposeLabel(r.purpose) : "",
          disbursementNo: unpadded(r.disbursementNo),
          sanctionNo: unpadded(r.sanctionNo),
          amount: r.amount,
          currency: r.currency || "INR",
          status,
          allocationStatus: allocationStatus({ status, amount: r.amount, unapplied }),
          recordedOn: r.createdOn || "",
          confirmedOn: CONFIRMED.has(status) ? r.approvedOn || "" : "",
          allocatedOn: CONFIRMED.has(status) ? r.allocatedOn || "" : "",
          applied: lines ? sum(lines, (l) => l.amount) : null,
          // Confirmed money not yet applied to a due (SAP's ZbAmt on the receipt).
          unapplied,
          allocations: lines,
        };
      })
      .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate) || b.receiptNo.localeCompare(a.receiptNo));

  // Transactions: money that actually moved, or is on its way and says so.
  const transactions = [];
  for (const [k, out] of paidOut) {
    const d = drawdowns.find((x) => x.disbursementNo && dealKey(own.get(k)?.sapInstrument?.companyCode, x.disbursementNo) === k);
    if (!d) continue;
    transactions.push({
      id: `disb-${d.disbursementNo}`,
      date: out.date,
      reference: d.disbursementNo,
      disbursementNo: d.disbursementNo,
      sanctionNo: d.sanctionNo,
      type: "disbursement",
      description: "Loan amount paid out to you",
      inflow: rupees(out.amount),
      outflow: 0,
      currency: d.currency,
      status: out.posted ? "posted" : "scheduled",
      paymentReference: "",
    });
  }
  for (const p of payments || []) {
    const base = { date: p.paymentDate, reference: p.receiptNo, sanctionNo: p.sanctionNo, currency: p.currency, inflow: 0, paymentReference: p.reference };
    if (CONFIRMED.has(p.status) && p.allocations?.length) {
      // A confirmed payment, split by what it paid: principal, interest, fees.
      p.allocations.forEach((l, i) =>
        transactions.push({
          ...base,
          id: `pay-${p.id}-${i}`,
          disbursementNo: l.disbursementNo || p.disbursementNo,
          type: { principal: "principal_repayment", interest: "interest_payment", tax: "fee_payment", fee: "fee_payment" }[l.kind] || "fee_payment",
          description: `${l.description} for ${l.dueDate}`,
          outflow: l.amount,
          status: "posted",
        }),
      );
      if (paise(p.unapplied) > 0)
        transactions.push({ ...base, id: `pay-${p.id}-unapplied`, disbursementNo: p.disbursementNo, type: "payment", description: "Payment received, not yet applied to a due", outflow: p.unapplied, status: "posted" });
    } else {
      transactions.push({
        ...base,
        id: `pay-${p.id}`,
        disbursementNo: p.disbursementNo,
        type: ["cancelled", "rejected"].includes(p.status) ? "reversal" : "payment",
        description: { pending: "Payment being verified", rejected: "Payment not accepted", cancelled: "Payment cancelled" }[p.status] || "Payment received",
        outflow: p.amount,
        status: CONFIRMED.has(p.status) ? "posted" : p.status,
      });
    }
  }
  // Charges: interest, fees and GST SAP has posted to the customer's deals (the Invoicing screen's invoiced flows). Billed,
  // not money moved, so `charged` carries the amount and inflow and outflow stay 0: the cash totals never count them.
  flowRows.forEach((f, i) => {
    const k = kind(f.FinTransFlowType, f.FinTransFlowCategory);
    if (!posted(f) || !CHARGE_TYPE[k]) return;
    const deal = unpadded(f.FinancialTransaction);
    transactions.push({
      id: `chg-${dealKey(f.CompanyCode, deal).replace("/", "-")}-${i}`,
      date: text(f.FinTransFlowPaymentDueDate),
      reference: deal,
      disbursementNo: disbursementOf(f.CompanyCode, deal),
      sanctionNo: sanctionOfDeal(f.CompanyCode, deal),
      type: CHARGE_TYPE[k],
      description: types.get(text(f.FinTransFlowType))?.name || text(f.FinTransFlowType),
      inflow: 0,
      outflow: 0,
      charged: rupees(paise(f.FinTransFlowPaytAmt)),
      currency: text(f.FinTransFlowPaytAmtCrcy) || "INR",
      status: "posted",
      paymentReference: "",
    });
  });
  transactions.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));

  // Facilities: approved sanctions with LAS's own utilisation and availability.
  const facilities = s.proposals
    .filter((p) => p.stage === APPROVED_STAGE)
    .map((p) => {
      const mine = schedule?.filter((l) => l.sanctionNo && l.sanctionNo === unpadded(p.sanctionNo));
      // A disbursed drawdown whose principal SAP has not written to T008 yet: what is left can't be worked out, so null, never 0.
      const unscheduled =
        mine && drawdowns.some((d) => d.sanctionNo === unpadded(p.sanctionNo) && d.status === "disbursed" && !mine.some((l) => l.kind === "principal" && l.disbursementNo === d.disbursementNo));
      return {
        id: `${p.companyCode}-${p.sapSrNo}`,
        sanctionNo: unpadded(p.sanctionNo),
        applicationNo: p.sapSrNo,
        // Its loan type: LAS (the Product Type is picked on each drawdown, human 2026-11-12), or
        // the product a sanction raised with a product code (20A / 20B / 20C) names.
        product: ownProduct(p.loanType)?.label || p.loanType || "LAS",
        currency: p.currency || "INR",
        sanctionedAmount: p.sanction,
        sanctionDate: p.approvedOn || "",
        validFrom: p.startDate,
        validUntil: p.endDate,
        utilised: valuation(s, p.id).outstanding,
        available: Math.max(0, drawingPower(s, p) - pendingDrawdowns(s, p.id)),
        outstandingPrincipal: mine && !unscheduled ? sum(mine.filter((l) => l.kind === "principal"), (l) => l.outstanding) : null,
        status: p.endDate && p.endDate < today ? "expired" : "active",
        drawdowns: drawdowns.filter((d) => d.sanctionNo && d.sanctionNo === unpadded(p.sanctionNo)).length,
      };
    })
    .sort((a, b) => b.sanctionDate.localeCompare(a.sanctionDate));

  return { facilities, drawdowns, schedule, payments, transactions, summary: summaryOf({ facilities, drawdowns, schedule, payments, transactions, flowRows, kind, posted, today }) };
}

/*
 * What a set of schedule lines still owes as of `today` (human, 2026-11-03): LAS's one definition of
 * "outstanding", shared by the portal's summary and the collateral shortfall monitor
 * (collateral-monitor.mjs). Principal counts in full; interest and charges (fees, GST) once they
 * fall due, on or before `today`. Rupees, summed in paise.
 */
export function exposureOf(lines, today) {
  const open = (lines || []).filter((l) => paise(l.outstanding) > 0);
  const ofKind = (rows, k) => sum(rows.filter((l) => k.includes(l.kind)), (l) => l.outstanding);
  const principal = ofKind(open, ["principal"]);
  return { outstandingPrincipal: principal, outstanding: rupees(paise(principal) + paise(ofKind(open.filter((l) => l.dueDate <= today), ["interest", "fee", "tax"]))) };
}

/*
 * The headline figures, each from one source and never mixing principal, interest and charges.
 * A figure whose source could not be read is null.
 */
function summaryOf({ facilities, schedule, payments, transactions, flowRows, kind, posted, today }) {
  const actual = transactions.filter((t) => t.status === "posted");
  const chargedOf = (k) => sum(flowRows.filter((f) => posted(f) && k.includes(kind(f.FinTransFlowType, f.FinTransFlowCategory))), (f) => f.FinTransFlowPaytAmt);
  const open = schedule?.filter((l) => paise(l.outstanding) > 0) || [];
  const upcoming = open.filter((l) => l.dueDate >= today);
  const nextDate = upcoming.map((l) => l.dueDate).sort()[0] || "";
  const ofKind = (rows, k) => sum(rows.filter((l) => k.includes(l.kind)), (l) => l.outstanding);
  const monthly = new Map();
  for (const t of actual) {
    const m = t.date.slice(0, 7);
    const row = monthly.get(m) || { month: m, inflow: 0, outflow: 0 };
    row.inflow += paise(t.inflow);
    row.outflow += paise(t.outflow);
    monthly.set(m, row);
  }
  return {
    asOf: today,
    sanctioned: sum(facilities, (f) => f.sanctionedAmount),
    utilised: sum(facilities, (f) => f.utilised),
    available: sum(facilities, (f) => f.available),
    disbursed: sum(actual.filter((t) => t.type === "disbursement"), (t) => t.inflow),
    inflows: sum(actual, (t) => t.inflow),
    outflows: sum(actual, (t) => t.outflow),
    net: rupees(actual.reduce((a, t) => a + paise(t.inflow) - paise(t.outflow), 0)),
    pendingPayments: payments ? sum(payments.filter((p) => p.status === "pending"), (p) => p.amount) : null,
    principalRepaid: schedule ? sum(schedule.filter((l) => l.kind === "principal"), (l) => l.paid) : null,
    interestPaid: schedule ? sum(schedule.filter((l) => l.kind === "interest"), (l) => l.paid) : null,
    feesPaid: schedule ? sum(schedule.filter((l) => ["fee", "tax"].includes(l.kind)), (l) => l.paid) : null,
    // Paid ahead: held on paid dues until SAP carries it to the next ones.
    advance: schedule ? sum(schedule, (l) => l.advance) : null,
    interestCharged: chargedOf(["interest"]),
    feesCharged: chargedOf(["fee", "tax"]),
    // Interest and charges count once they fall due; principal counts in full (exposureOf).
    outstandingPrincipal: schedule ? exposureOf(schedule, today).outstandingPrincipal : null,
    outstanding: schedule ? exposureOf(schedule, today).outstanding : null,
    overdue: schedule ? sum(open.filter((l) => l.dueDate < today), (l) => l.outstanding) : null,
    nextDue: schedule
      ? nextDate && {
          date: nextDate,
          principal: ofKind(upcoming.filter((l) => l.dueDate === nextDate), ["principal"]),
          interest: ofKind(upcoming.filter((l) => l.dueDate === nextDate), ["interest"]),
          charges: ofKind(upcoming.filter((l) => l.dueDate === nextDate), ["fee", "tax"]),
          total: sum(upcoming.filter((l) => l.dueDate === nextDate), (l) => l.outstanding),
        }
      : null,
    monthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)).map((r) => ({ month: r.month, inflow: rupees(r.inflow), outflow: rupees(r.outflow), net: rupees(r.inflow - r.outflow) })),
  };
}

/* A source the finance can do without: null (and logged) when SAP does not answer. */
async function optional(label, portalId, read) {
  try {
    return await read();
  } catch (e) {
    console.error(`CUSTOMER_FINANCE_${label}_FAILED portal=${portalId}: ${e.message}`);
    return null;
  }
}
const optionalService = (key) => {
  try {
    return sapService(key);
  } catch {
    return null;
  }
};

/* GET finance: everything the portal's money screens show. Not yet a SAP customer: onboarded false. */
export async function customerFinance(portalId) {
  const found = await findSapCustomerForApplication(portalId);
  if (!found) return { onboarded: false };
  const partner = unpadded(found);
  const [applications, drawdowns] = await Promise.all([
    readLasSanctionRows(sapService("lasSanction")),
    readAll(sapService("lasDrawdown"), LAS_DRAWDOWN_SET, "", "drawdown list"),
  ]);
  const [receiptRows, allocationRows, historyRows] = await Promise.all([
    optional("RECEIPTS", portalId, () => readReceiptRows(sapService("lasReceipt"))),
    optional("DUES", portalId, () => readAll(sapService("lasAllocation"), ALLOCATION_SET, "", "dues")),
    optional("HISTORY", portalId, () => readAll(sapService("lasAllocationHistory"), ALLOCATION_HISTORY_SET, "", "allocation history")),
  ]);
  const s = workspaceFromSap({ applications, drawdowns, receipts: receiptRows || [], allocations: allocationRows || [], history: historyRows });
  // The partner's own facilities and drawdowns; receipts and dues are filtered in financeOf.
  s.proposals = s.proposals.filter((p) => unpadded(p.partner) === partner);
  const own = new Set(s.proposals.map((p) => p.id));
  s.requests = s.requests.filter((r) => own.has(r.proposalId));
  s.loans = s.loans.filter((l) => own.has(l.proposalId));

  const types = (await optional("FLOW_TYPES", portalId, () => readFlowTypes(sapService("trmMaster")))) || new Map();
  let flows = [];
  for (const companyCode of [...new Set(s.proposals.map((p) => p.companyCode))]) {
    const deals = [...lasDeals(s, companyCode).keys()];
    if (!deals.length) continue;
    const read = await optional("FLOWS", portalId, async () => latestActivity(await readDealsFlows(sapService("trmFlowPost"), companyCode, deals)));
    if (read === null) {
      flows = null;
      break;
    }
    flows.push(...read);
  }
  const dues = allocationRows && allocationRows.filter((r) => unpadded(r.Zcustomer) === partner).map(dueRow);
  // The journey's stage rules, loaded here rather than at the top: customer-journey.mjs pulls in the mailer and with it
  // server/config.mjs, which must not be read before the server (or a test) has set its environment.
  const journey = await import("./customer-journey.mjs");
  // Penal LAS calculated and SAP does not hold yet, per deal; a deal it cannot work out, or a failure, shows none (as before).
  const penal = [];
  if (dues && allocationRows) {
    const { loadWorkspace } = await import("../workspace/sap-workspace.mjs");
    const { readDealPenal } = await import("./sap/invoice-report.mjs");
    const services = { master: sapService("trmMaster"), allocation: sapService("lasAllocation"), flows: sapService("trmFlowPost") };
    const full = await optional("PENAL", portalId, () => loadWorkspace());
    for (const companyCode of full ? [...new Set(s.proposals.map((p) => p.companyCode))] : [])
      for (const deal of lasDeals(s, companyCode).keys()) {
        const r = await optional("PENAL", portalId, () => readDealPenal(full, { companyCode, deal }, services));
        if (r?.lines?.length) penal.push({ companyCode, disbursementNo: unpadded(deal), lines: r.lines });
      }
  }
  const finance = financeOf({ partner, s, flows, types, gst: gstTypesOf(optionalService("lasAllocation")), dues, receipts: receiptRows && s.receipts, history: historyRows, journey, penal });
  return {
    onboarded: true,
    customerNo: partner,
    customerName: s.proposals.find((p) => p.partnerDesc)?.partnerDesc || "",
    ...finance,
    available: { flows: flows !== null, schedule: allocationRows !== null, payments: receiptRows !== null, allocations: historyRows !== null },
  };
}

/* One T008 row → a due (rupees), as allocationFromSap reads it, with its company code. */
export function dueRow(f) {
  return {
    companyCode: text(f.Zbukrs),
    disbursementNo: unpadded(f.ZdisburseRfha),
    payDate: text(f.ZpayDate),
    dueDate: text(f.ZdueDate) || text(f.ZpayDate),
    flowType: text(f.Zflow),
    flowName: text(f.ZflowDesc),
    reference: text(f.ZtransFlow),
    flowAmount: Number(f.Zamt) || 0,
    amount: Number(f.ZaAmt) || 0,
    remaining: rupees(flowRemaining(f)),
    // Paid beyond the due's amount: an advance SAP carries to the next due.
    advance: rupees(flowAdvance(f)),
  };
}

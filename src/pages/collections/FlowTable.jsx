/*
 * The cashflow lines table (human, 2026-11-04/05): SAP's TRM flows with their flow type,
 * priority, Paid and Balance and a status tag, by due date then priority. Shared by the cashflow
 * beside Submit (CreateReceiptTab.jsx) and the facility pop-up's Cash Flow tab
 * (loans/trm-deal/FacilityDialog.jsx). Each flow as GET /api/sap/treasury-flows answers it,
 * with `drawdown` set to the deal it belongs to.
 */
import React from "react";
import { date, day, num } from "../../utils/format.js";
import "./collections.css";
import { Skeleton } from "../../components/Skeleton.jsx";
import { StatusBadge } from "../../components/Badge.jsx";

/* A flow's amount with its sign: SAP's direction "-" is money out. */
export const signed = (f) => (String(f.direction || "").trim() === "-" ? -1 : 1) * Math.abs(Number(f.amount) || 0);
export const amountText = (n) => `${n < 0 ? "−" : ""}${num(Math.abs(n))}`;

/*
 * The flow types the cashflow names, with their allocation priority (human, 2026-11-04: "only
 * show drawdown number, due date, flow type, flow type description, amount, priority (as per
 * table provided)"). A flow type not in the table shows its code, no description, no priority.
 */
export const CASHFLOW_TYPES = {
  /* The principal repayments by repayment type (human, 2026-11-09: "in the view cashflow we need
     to even show the principle repayment also"): User Defined (1110), Installment (1130), EMI
     (1140) and Bullet's final repayment (1120). Priority 4, as SAP's T012 ranks principal. */
  1110: { description: "Principal Repayment", priority: 4 },
  1120: { description: "Final Repayment", priority: 4 },
  1130: { description: "Instalment Repayment", priority: 4 },
  1140: { description: "Annuity Repayment", priority: 4 },
  1200: { description: "Loan Interest Due", priority: 2 },
  1901: { description: "Loan: Processing Fees", priority: 1 },
  // Penal charges (calculated month by month, never posted): shown, with no allocation priority.
  1430: { description: "Loan: Penal Charges" },
};
/* A prepayment's flow (SAP's PrepaymentFlowType, 1108 by default): shown, tagged Prepayment. */
export const PREPAYMENT_FLOW = "1108";
const isPrepayment = (f) => String(f.flowType || "").trim() === PREPAYMENT_FLOW;
const flowInfo = (f) =>
  CASHFLOW_TYPES[String(f.flowType || "").trim()] || (isPrepayment(f) ? { description: "Prepayment" } : {});
/* Only the flows with a priority, and prepayments (human, 2026-11-04: "the one with no priority
   don't show, those would be misleading"). */
export const shownFlow = (f) => !!CASHFLOW_TYPES[String(f.flowType || "").trim()] || isPrepayment(f);
/* Invoiced: SAP has posted the flow (TRM posting status 2, as the Invoicing screen reads it). A
   prepayment is money received, not a due that is invoiced, so it counts as invoiced. Every flow
   is listed, invoiced or not (human, 2026-11-06); one not yet invoiced is tagged Not invoiced. */
export const INVOICED_STATUS = "2";
export const invoicedFlow = (f) => isPrepayment(f) || String(f.postingStatus ?? "").trim() === INVOICED_STATUS;
/* Its status, by the stages a due goes through (human, 2026-11-06): Not Invoiced → Invoiced →
   Pending → Partly Paid → Paid; the furthest one reached is shown. Paid and Partly Paid come from
   what approved receipts have paid of it (the server's settlement, SAP's T008); Not Invoiced
   while SAP has not posted it; Invoiced once posted, nothing paid, before its due date; Pending
   once its due date has passed unpaid. A prepayment is money received, not a due: its own tag. */
export const flowStatus = (f) => {
  if (f.calculated) return { text: "Calculated, not posted", tone: "calculated" };
  if (isPrepayment(f)) return { text: "Prepayment", tone: "prepay" };
  if (f.settlement === "paid") return { text: "Paid", tone: "paid" };
  if (f.settlement === "partial") return { text: "Partly Paid", tone: "partial" };
  if (!invoicedFlow(f)) return { text: "Not Invoiced", tone: "not-invoiced" };
  const due = String(f.dueDate || f.paymentDate || "").slice(0, 10);
  return due && due < day() ? { text: "Pending", tone: "pending" } : { text: "Invoiced", tone: "invoiced" };
};
const tagOf = flowStatus;
/* SAP's own posting status of a flow (TreasuryFlow FinTransFlowPostingStatus, as the deal's Cash Flow
   tab names it): 1 Flagged for posting, 2 Posting carried out. A code not listed shows as stored. */
const POSTING_TEXT = { 1: "Flagged for posting", 2: "Posting carried out" };
const postingText = (f) => {
  const code = String(f.postingStatus ?? "").trim();
  const text = POSTING_TEXT[code] || code;
  // The deal's activity the flow belongs to, to match SAP's Cash Flow tab (it shows one activity).
  return f.activity ? `${text} · Act. ${f.activity}` : text;
};
/* Each stage as the shared status pill (components/Badge.jsx; human, 2026-11-19): Pending is a due past its
   date, unpaid, so red. */
const FLOW_TONE = { calculated: "grey", prepay: "purple", paid: "green", partial: "amber", "not-invoiced": "grey", invoiced: "blue", pending: "red" };

/* What approved receipts have paid of a flow and what is left (the server's, from SAP's T008;
   human, 2026-11-05: "add 2 more columns paid and balance"): null for a prepayment, which is
   money received, not a due, and when the dues could not be read. */
const paidOf = (f) => (isPrepayment(f) || f.paid == null ? null : Number(f.paid) || 0);
const balanceOf = (f) => (isPrepayment(f) || f.balance == null ? null : Number(f.balance) || 0);

/* The cashflow lines: one per SAP flow, by due date; the drawdown is its TRM deal number. */
export function FlowTable({ flows, loading, errors, empty }) {
  /* Due date first, then priority (human, 2026-11-12: "have the sorting as Due Date then the
     priority"), then the drawdown number (the older deal first); on a date, a prepayment, with
     no priority, after the dues. */
  const dealNo = (f) => Number(String(f.drawdown || "").replace(/D/g, "")) || 0;
  const rows = [...flows].sort(
    (a, b) =>
      String(a.dueDate || a.paymentDate || "").localeCompare(String(b.dueDate || b.paymentDate || "")) ||
      (flowInfo(a).priority ?? 99) - (flowInfo(b).priority ?? 99) ||
      dealNo(a) - dealNo(b) ||
      String(a.drawdown || "").localeCompare(String(b.drawdown || "")),
  );
  // The totals are SAP's flows: the calculated penal lines are shown, not counted in them.
  const total = rows.filter((f) => !f.calculated).reduce((a, f) => a + signed(f), 0);
  const sumOf = (of) => {
    const known = rows.map(of).filter((v) => v != null);
    return known.length ? known.reduce((a, v) => a + v, 0) : null;
  };
  const paidTotal = sumOf(paidOf),
    balanceTotal = sumOf(balanceOf);
  // Past due and unpaid (flowStatus Pending), and the next due still open (human, 2026-11-19: the totals at a glance).
  const late = rows.filter((f) => flowStatus(f).tone === "pending");
  const lateTotal = late.reduce((a, f) => a + (balanceOf(f) ?? Math.abs(signed(f))), 0);
  const next = rows.find((f) => !f.calculated && !isPrepayment(f) && (balanceOf(f) ?? 1) > 0 && String(f.dueDate || f.paymentDate || "").slice(0, 10) >= day());
  const cols = 10;
  return (
    <>
      {rows.length > 0 && (
        <div className="rc-flow-sum" aria-label="Cashflow totals">
          <div>
            <span>Lines</span>
            <b>{rows.length}</b>
          </div>
          <div>
            <span>Net amount</span>
            <b>{amountText(total)}</b>
          </div>
          <div>
            <span>Paid</span>
            <b>{paidTotal == null ? "—" : num(paidTotal)}</b>
          </div>
          <div className={late.length ? "late" : balanceTotal > 0 ? "due" : ""}>
            <span>{late.length ? `Balance · ${late.length} overdue` : "Balance"}</span>
            <b title={late.length ? `Overdue ${num(lateTotal)}` : undefined}>{balanceTotal == null ? "—" : num(balanceTotal)}</b>
          </div>
          <div>
            <span>Next due</span>
            <b>{next ? `${date(next.dueDate || next.paymentDate)} · ${num(balanceOf(next) ?? Math.abs(signed(next)))}` : "—"}</b>
          </div>
        </div>
      )}
      {errors.length > 0 && (
        <div className="rc-cashflow-note rc-cashflow-error" role="alert">
          Some cashflows could not be loaded: {errors.join("; ")}
        </div>
      )}
      <div className="rc-flow-scroll">
        <table className="rc-flow-table">
          <thead>
            <tr>
              <th>Drawdown No</th>
              <th>Due Date</th>
              <th>Flow Type</th>
              <th>Flow Type Description</th>
              <th className="num">Amount</th>
              <th className="num">Paid</th>
              <th className="num">Balance</th>
              <th className="mid">Priority</th>
              <th className="mid">SAP Posting</th>
              <th className="mid">Status</th>
            </tr>
          </thead>
          <tbody>
            {loading && !rows.length ? (
              <tr>
                <td colSpan={cols} className="rc-flow-empty">
                  <Skeleton variant="lines" rows={3} label="Loading cashflows" />
                </td>
              </tr>
            ) : !rows.length ? (
              <tr>
                <td colSpan={cols} className="rc-flow-empty">
                  {empty}
                </td>
              </tr>
            ) : (
              rows.map((f, i) => (
                <tr key={`${f.drawdown}-${f.flowNumber}-${f.flowType}-${f.dueDate}-${i}`}>
                  <td>{f.drawdown || ""}</td>
                  <td>{f.dueDate || f.paymentDate ? date(f.dueDate || f.paymentDate) : ""}</td>
                  <td>{f.flowType || ""}</td>
                  <td className="rc-flow-desc">{flowInfo(f).description || ""}</td>
                  <td className={`num ${signed(f) < 0 ? "negative" : "positive"}`}>
                    {f.amount == null ? "" : amountText(signed(f))}
                  </td>
                  <td className="num">{paidOf(f) == null ? "" : num(paidOf(f))}</td>
                  <td className={`num${balanceOf(f) > 0 ? " rc-flow-due" : ""}`}>
                    {balanceOf(f) == null ? "" : num(balanceOf(f))}
                  </td>
                  <td className="mid">{flowInfo(f).priority ?? ""}</td>
                  <td className="mid">{postingText(f)}</td>
                  <td className="mid">
                    {tagOf(f) ? <StatusBadge tone={FLOW_TONE[tagOf(f).tone]}>{tagOf(f).text}</StatusBadge> : ""}
                  </td>
                </tr>
              ))
            )}
          </tbody>
          {rows.length > 0 && (
            <tfoot>
              <tr>
                <td colSpan={4}>
                  Net of {rows.length} line{rows.length === 1 ? "" : "s"}
                  {loading ? " (more still loading)" : ""}
                </td>
                <td className="num">{amountText(total)}</td>
                <td className="num">{paidTotal == null ? "" : num(paidTotal)}</td>
                <td className="num">{balanceTotal == null ? "" : num(balanceTotal)}</td>
                <td colSpan={3} />
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </>
  );
}

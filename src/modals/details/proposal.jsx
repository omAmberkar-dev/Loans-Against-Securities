/* The proposal record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { CheckCircle2, Download } from "lucide-react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { nf } from "../../forms/fields.js";
import { download } from "../../utils/export.js";
import { date, money, num } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
export function proposalDetail(workspace) {
  const {
    addCollateral,
    advance,
    checker,
    colRows,
    cols,
    customer,
    data,
    drawdown,
    form,
    maker,
    modal,
    product,
    proposal,
    receipt,
    setModal,
  } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const p = proposal(modal.id),
    v = data.valuations[p.id];
  title = p.id;
  sub = customer(p.customerId)?.name + " · " + product(p.productId)?.name;
  const stageIds = [10, 20, 30, 31, 40, 50, 60, 70];
  body = (
    <>
      <div className="detail-heading">
        <Badge>{data.stages[p.stage]}</Badge>
        <span>Created {date(p.createdAt)}</span>
      </div>
      <div className="journey">
        {stageIds.map((n, i) => (
          <div
            key={n}
            className={
              p.stage > n ? "done" : p.stage === n ? "current" : ""
            }
          >
            <i>{p.stage > n ? <CheckCircle2 size={15} /> : i + 1}</i>
            <small>{data.stages[n]}</small>
          </div>
        ))}
      </div>
      <div className="detail-stats">
        <div>
          <small>Sanction limit</small>
          <b>{money(p.sanction)}</b>
        </div>
        <div>
          <small>Confirmed drawing power</small>
          <b>{money(v.limit)}</b>
        </div>
        <div>
          <small>Outstanding</small>
          <b>{money(v.outstanding)}</b>
        </div>
        <div>
          <small>Available to draw</small>
          <b>{money(v.available)}</b>
        </div>
      </div>
      {details([
        ["Sanction number", p.sanctionNo],
        ["Proposal date", p.proposalDate && date(p.proposalDate)],
        ["Requested amount", money(p.requested)],
        ["Start date", p.startDate && date(p.startDate)],
        ["End date", p.endDate && date(p.endDate)],
        ["Collateral type", p.collateralType],
        // ["Collateral category", p.collateralCategory],
        [
          "Collateral value",
          p.collateralValue != null && money(p.collateralValue),
        ],
        // Each collateral line has its own LTV; this is what they blend to.
        ["Effective LTV", p.ltvPercent != null && p.ltvPercent + "%"],
        [
          "Max loan amount",
          p.maxLoanAmount != null && money(p.maxLoanAmount),
        ],
        ["Interest rate", p.rate + "% p.a."],
        ["Tenure", p.tenure + " months"],
        ["Interest frequency", p.frequency],
        ["Repayment structure", p.repayment],
        ["Customer KYC", customer(p.customerId)?.status],
        ["Fee collection", p.feePaid ? "Recorded" : "Pending"],
        ["Agreement", p.agreement ? "Recorded" : "Pending"],
        ["Maker", p.createdBy],
        ["Sanction checker", p.approvedBy],
      ])}
      {v.shortfall > 0 && (
        <div className="error">
          Margin shortfall: {money(v.shortfall)}. Repay or add eligible
          collateral.
        </div>
      )}
      <h3>Linked collateral</h3>
      <Table
        cols={cols.filter((c) => c.key !== "customer")}
        rows={colRows.filter((c) => c.proposalId === p.id)}
        name="Linked collateral"
        onRow={(r) => setModal({ type: "collateral", id: r.id })}
      />
      <h3 className="section-label">Repayment schedule</h3>
      <Table
        cols={[
          { key: "loanId", label: "Loan / tranche" },
          { key: "number", label: "Installment" },
          {
            key: "due",
            label: "Due date",
            render: (r) => date(r.due),
            export: (r) => date(r.due),
          },
          {
            key: "amount",
            label: "Principal due (₹)",
            render: (r) => num(r.amount),
          },
          {
            key: "paid",
            label: "Principal applied (₹)",
            render: (r) => num(r.paid),
          },
        ]}
        rows={data.loans
          .filter((l) => l.proposalId === p.id)
          .flatMap((l) =>
            (l.schedule || []).map((r) => ({
              ...r,
              id: l.id + "-" + r.number,
              loanId: l.id,
            })),
          )}
        name="Schedule"
      />
      <h3 className="section-label">Facility activity</h3>
      <div className="timeline">
        {data.audit
          .filter((a) => a.entity === p.id)
          .slice(0, 8)
          .map((a) => (
            <div key={a.id}>
              <i />
              <span>
                <b>{a.action}</b>
                <small>
                  {a.actor} · {new Date(a.at).toLocaleString()}
                </small>
              </span>
            </div>
          ))}
        {!data.audit.some((a) => a.entity === p.id) && (
          <small className="muted">
            No recorded workflow actions for this sample facility.
          </small>
        )}
      </div>
    </>
  );
  actions = (
    <>
      {p.stage < 70 && (p.stage === 30 ? checker : maker) && (
        <Button onClick={() => advance(p)}>
          {p.stage === 30
            ? "Approve sanction"
            : "Complete " + data.stages[p.stage]}
        </Button>
      )}
      {p.stage === 30 && checker && (
        <Button
          secondary
          onClick={() =>
            form(
              "Reject sanction",
              "proposalReject",
              [nf("reference", "Rejection reason")],
              {},
              { id: p.id },
            )
          }
        >
          Reject sanction
        </Button>
      )}
      {maker && p.stage < 90 && (
        <Button secondary onClick={() => addCollateral(p.id)}>
          Add collateral
        </Button>
      )}
      {maker && [70, 80].includes(p.stage) && (
        <Button onClick={() => drawdown(p.id)}>Request drawdown</Button>
      )}
      {maker && [70, 80].includes(p.stage) && (
        <Button
          secondary
          onClick={() =>
            form(
              "Request limit revision",
              "limitRequest",
              [
                nf("amount", "New sanction limit (₹)", {
                  type: "number",
                  default: p.sanction,
                }),
                nf("reference", "Revision reason"),
              ],
              {},
              { proposalId: p.id },
            )
          }
        >
          Revise limit
        </Button>
      )}
      {maker && p.stage === 80 && (
        <Button secondary onClick={() => receipt(p.id)}>
          Record receipt
        </Button>
      )}
      {p.approvedBy && (
        <Button
          secondary
          onClick={() =>
            download(
              p.id + "-sanction.txt",
              `LAS CENTRAL — SANCTION LETTER (SIMULATION)\nReference: ${p.id}\nBorrower: ${customer(p.customerId)?.name}\nProduct: ${product(p.productId)?.name}\nSanctioned limit: ${money(p.sanction)}\nInterest: ${p.rate}% p.a. Actual/365\nTenure: ${p.tenure} months\nInterest frequency: ${p.frequency}\nRepayment: ${p.repayment}\nDrawing is subject to verified KYC, fees, signed agreement, confirmed eligible pledge and current drawing power.\nApproved by: ${p.approvedBy}\nNot a legally executed loan agreement.`,
            )
          }
        >
          <Download size={14} />
          Sanction letter
        </Button>
      )}
      {checker && p.stage === 80 && (
        <Button
          secondary
          onClick={() =>
            form(
              "Close facility",
              "closeLoan",
              [nf("reference", "Closure review notes")],
              {},
              { id: p.id },
            )
          }
        >
          Close facility
        </Button>
      )}
    </>
  );
  return { title, sub, body, actions };
}

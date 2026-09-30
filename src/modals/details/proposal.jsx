/* The proposal record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Download } from "lucide-react";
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
    customer,
    data,
    drawdown,
    form,
    maker,
    modal,
    product,
    proposal,
    receipt,
  } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const p = proposal(modal.id);
  title = p.id;
  sub = customer(p.customerId)?.name;
  body = (
    <>
      <h3 className="section-label">Customer &amp; application details</h3>
      {details([
        ["Company code", p.companyCode],
        // SAP's facility number (FinancialTransaction), or SIM-SAN-… in simulation.
        ["Sanction / SAP facility", p.sanctionNo],
        ["Customer", `${p.customerId} – ${customer(p.customerId)?.name}`],
        ["Customer type", customer(p.customerId)?.type],
      ])}
      <h3 className="section-label">Loan application details</h3>
      {details([
        ["Requested amount (₹)", money(p.requested)],
        ["Start date", p.startDate && date(p.startDate)],
        ["End date", p.endDate && date(p.endDate)],
        [
          "Penal interest (%)",
          p.penalCharges != null && p.penalCharges + "%",
        ],
      ])}
      <h3 className="section-label">Collateral details</h3>
      <Table
        cols={[
          { key: "collateralType", label: "Collateral type" },
          {
            key: "name",
            label: "Security",
            render: (r) => (
              <>
                <b>{r.name}</b>
                <small>{r.securityId}</small>
              </>
            ),
          },
          { key: "quantity", label: "Quantity", render: (r) => num(r.quantity) },
          { key: "price", label: "Price (₹)", render: (r) => num(r.price) },
          { key: "value", label: "Value (₹)", render: (r) => num(r.value) },
          {
            key: "ltvPercent",
            label: "LTV (%)",
            render: (r) => (r.ltvPercent == null ? "—" : r.ltvPercent + "%"),
          },
          {
            key: "maxLoanAmount",
            label: "Max loan (₹)",
            render: (r) =>
              r.maxLoanAmount == null ? "—" : num(r.maxLoanAmount),
          },
        ]}
        rows={(p.collateralLines || []).map((l) => ({ ...l, id: l.securityId }))}
        name="Collateral details"
      />
      <h3 className="section-label">Collateral summary</h3>
      {details([
        [
          "Collateral value (₹)",
          p.collateralValue != null && money(p.collateralValue),
        ],
        [
          "Max loan amount (₹)",
          p.maxLoanAmount != null && money(p.maxLoanAmount),
        ],
      ])}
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

/* The margin record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { nf } from "../../forms/fields.js";
import { date, day, money, num } from "../../utils/format.js";
import { details, strip } from "./detailsGrid.jsx";
export function marginDetail(workspace) {
  const {
    addCollateral,
    colRows,
    customerName,
    data,
    form,
    maker,
    modal,
    receipt,
    run,
  } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const m = data.margins.find((m) => m.id === modal.id);
  title = "Margin call " + m.id;
  sub = customerName(m.proposalId);
  body = (
    <>
      {strip([
        ["Shortfall", money(m.shortfall), "lead"],
        ["Actual LTV", m.ltv + "%"],
        ["Cure deadline", date(m.due)],
        ["Status", <Badge>{m.status}</Badge>],
      ])}
      {details(
        [
          ["Opened", date(m.opened)],
        ],
        "Margin call",
      )}
      <div className="notice amber">
        Restore cover with a repayment or additional eligible pledge. Sale
        instructions become available after the configured cure period.
      </div>
      <h3 className="section-label">Indicative Sale Quantities</h3>
      <p className="muted">
        Based on current local prices and the collateral value released.
        Each row estimates selling that security alone, before broker fees
        or price slippage.
      </p>
      <Table
        name="Sale estimates"
        plain
        cols={[
          { key: "name", label: "Security" },
          { key: "quantity", label: "Estimated units" },
          {
            key: "proceeds",
            label: "Estimated proceeds (₹)",
            render: (r) => num(r.proceeds),
          },
          {
            key: "projectedShortfall",
            label: "Remaining shortfall (₹)",
            render: (r) => num(r.projectedShortfall),
          },
        ]}
        rows={colRows
          .filter(
            (c) => c.proposalId === m.proposalId && c.status === "Pledged",
          )
          .map((c) => ({
            id: c.id,
            name: c.name,
            ...data.saleQuotes[c.id],
          }))}
      />
    </>
  );
  actions = maker && m.status !== "Resolved" && (
    <>
      {m.status === "Open" && (
        <Button secondary onClick={() => run("marginNotice", { id: m.id })}>
          Prepare notice
        </Button>
      )}
      <Button secondary onClick={() => receipt(m.proposalId)}>
        Record repayment
      </Button>
      <Button onClick={() => addCollateral(m.proposalId)}>
        Add pledge
      </Button>
      <Button
        secondary
        disabled={day() < m.due}
        onClick={() =>
          form(
            "Initiate collateral sale",
            "saleCreate",
            [
              nf("collateralId", "Pledged security", {
                options: colRows
                  .filter(
                    (c) =>
                      c.proposalId === m.proposalId &&
                      c.status === "Pledged",
                  )
                  .map((c) => ({
                    value: c.id,
                    label: c.name + " · " + c.quantity + " units",
                  })),
              }),
              nf("quantity", "Quantity to sell", { type: "number" }),
              nf("broker", "Approved broker reference"),
            ],
            {},
            { marginId: m.id },
          )
        }
      >
        Initiate sale
      </Button>
    </>
  );
  return { title, sub, body, actions };
}

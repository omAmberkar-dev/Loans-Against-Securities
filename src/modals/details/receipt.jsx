/* The receipt record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { money, num } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
export function receiptDetail(workspace) {
  const { checker, customerName, data, modal, run } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const r = data.receipts.find((r) => r.id === modal.id);
  title = "Receipt " + r.id;
  sub = customerName(r.proposalId);
  body = (
    <>
      <Badge>{r.status}</Badge>
      {details([
        ["Cash received", money(r.amount)],
        ["TDS", money(r.tds)],
        ["Unallocated", money(r.unallocated)],
        ["Reference", r.reference],
        ["Maker", r.createdBy],
        ["Principal allocation", r.principal ? "Enabled" : "Disabled"],
      ])}
      <h3>Appropriation details</h3>
      <Table
        cols={[
          { key: "type", label: "Due type" },
          { key: "reference", label: "Reference" },
          {
            key: "amount",
            label: "Allocated (₹)",
            render: (r) => num(r.amount),
          },
        ]}
        rows={r.allocations || []}
        name="Allocations"
      />
    </>
  );
  actions = checker && r.status === "Pending" && (
    <Button onClick={() => run("receiptAllocate", { id: r.id })}>
      Approve & allocate
    </Button>
  );
  return { title, sub, body, actions };
}

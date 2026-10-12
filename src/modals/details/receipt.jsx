/* The receipt record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. The checker reviews exactly the record the maker
   submitted (all its fields, read-only) and approves or rejects it; the maker allocates
   an approved one. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { date, money, num } from "../../utils/format.js";
import { purposeLabel, statusLabel, utrTypeLabel } from "../../pages/collections/receiptCodes.js";
import { details } from "./detailsGrid.jsx";
export function receiptDetail(workspace) {
  const { allocateReceipt, busy, checker, customerName, data, maker, modal, rejectReceipt, run, user } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const r = data.receipts.find((r) => r.id === modal.id);
  title = "Receipt " + r.id;
  sub = r.customerName ? `${r.customerName} (${r.customerCode})` : customerName(r.proposalId);
  const dash = (v) => v || "—";
  body = (
    <>
      <Badge>{statusLabel(r.status)}</Badge>
      {details([
        ["Company Code", dash(r.companyCode)],
        ["Customer", r.customerName ? `${r.customerCode} – ${r.customerName}` : dash(customerName(r.proposalId))],
        ["Sanction", dash(r.sanctionNo)],
        ["Disbursement", dash(r.disbursementNo)],
        ["Purpose of Collection", r.purpose ? `${purposeLabel(r.purpose)} (${r.purpose})` : "—"],
        ["UTR Type", r.utrType ? `${utrTypeLabel(r.utrType)} (${r.utrType})` : "—"],
        ["UTR No.", dash(r.utrNo || r.reference)],
        ["Receipt Date", date(r.date)],
        ["Receipt Amount", money(r.amount)],
        ["TDS", money(r.tds)],
        ["Unallocated", money(r.unallocated)],
        ["Maker", r.createdBy],
        ...(r.approvedBy ? [["Approved by", `${r.approvedBy} on ${date(r.approvedOn)}`]] : []),
        ...(r.rejectedBy ? [["Rejected by", `${r.rejectedBy} on ${date(r.rejectedOn)}`], ["Rejection reason", r.reason]] : []),
        ...(r.allocatedBy ? [["Allocated by", `${r.allocatedBy} on ${date(r.allocatedOn)}`]] : []),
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
  // Maker and checker must be different people; the server enforces it, the button says so.
  const own = r.createdBy === user.username;
  actions = (
    <>
      {checker && r.status === "Pending" && (
        <>
          <Button secondary danger disabled={busy || own} tip={own ? "You submitted this receipt; another user must decide it." : undefined} onClick={() => rejectReceipt(r)}>
            Reject
          </Button>
          <Button disabled={busy || own} tip={own ? "You submitted this receipt; another user must decide it." : undefined} onClick={() => run("receiptApprove", { id: r.id })}>
            Approve
          </Button>
        </>
      )}
      {maker && r.status === "Approved" && (
        <Button disabled={busy} onClick={() => allocateReceipt(r)}>
          Allocate
        </Button>
      )}
    </>
  );
  return { title, sub, body, actions };
}

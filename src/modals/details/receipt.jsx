/* The receipt record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. The checker reviews exactly the record the maker
   submitted (all its fields, read-only) and approves or rejects it. Allocation is done on
   the checker's Allocations page (Receipts to be Allocated), not here. */
import React, { useState } from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { Table } from "../../components/Table.jsx";
import { date, money, num } from "../../utils/format.js";
import { purposeLabel, statusLabel, utrTypeLabel } from "../../pages/collections/receiptCodes.js";
import { details, section } from "./detailsGrid.jsx";
import { CompanyCode } from "../../components/SapName.jsx";
/* Approve, with the loader while SAP approves it (and never sent twice). */
function ApproveReceipt({ id, disabled, tip, run }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      loading={busy}
      disabled={disabled}
      tip={tip}
      onClick={() => {
        if (busy) return;
        setBusy(true);
        Promise.resolve(run("receiptApprove", { id })).finally(() => setBusy(false));
      }}
    >
      {busy ? "Approving…" : "Approve"}
    </Button>
  );
}
export function receiptDetail(workspace) {
  const { busy, checker, customerName, data, modal, rejectReceipt, returnReceipt, run, user } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const r = data.receipts.find((r) => r.id === modal.id);
  title = "Receipt " + (r.srNo || r.id);
  sub = r.customerName ? `${r.customerName} (${r.customerCode})` : customerName(r.proposalId);
  const dash = (v) => v || "—";
  body = (
    <>
      <Badge>{statusLabel(r.status)}</Badge>
      {details(
        [
          ["Company Code", r.companyCode && <CompanyCode code={r.companyCode} />],
          ["Customer", r.customerName ? `${r.customerCode} – ${r.customerName}` : dash(customerName(r.proposalId))],
          ["Sanction", dash(r.sanctionNo)],
          ["Disbursement (TRM deal)", dash(r.disbursementNo)],
        ],
        "Customer & sanction",
      )}
      {details(
        [
          ["Purpose of Collection", r.purpose ? `${purposeLabel(r.purpose)} (${r.purpose})` : "—"],
          ["UTR Type", r.utrType ? `${utrTypeLabel(r.utrType)} (${r.utrType})` : "—"],
          ["UTR No.", dash(r.utrNo || r.reference)],
          ["Receipt Date", date(r.date)],
          ["Receipt Amount", money(r.amount)],
          ["TDS", r.tds ? money(r.tds) : ""],
          ["Unallocated", r.status === "Allocated" ? money(r.unallocated) : ""],
          ["Principal allocation", r.principal ? "Enabled" : ""],
        ],
        "Payment",
      )}
      {details(
        [
          ["Maker", r.createdBy],
          ["Approved by", r.approvedBy && `${r.approvedBy} on ${date(r.approvedOn)}`],
          ["Accounting document", r.documentNo],
          ["Rejected by", r.rejectedBy && `${r.rejectedBy} on ${date(r.rejectedOn)}`],
          ["Rejection remarks", r.rejectedBy && r.reason],
          ["Returned by", r.returnedBy && `${r.returnedBy} on ${date(r.returnedOn)}`],
          ["Pushback remarks", r.returnedBy && r.reason],
          ["Allocated by", r.allocatedBy && `${r.allocatedBy} on ${date(r.allocatedOn)}`],
        ],
        "Workflow",
      )}
      {(r.allocations || []).length > 0 &&
        section(
          "Appropriation details",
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
            plain
          />,
        )}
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
          <Button secondary disabled={busy || own} tip={own ? "You submitted this receipt; another user must decide it." : undefined} onClick={() => returnReceipt(r)}>
            Push Back
          </Button>
          <ApproveReceipt id={r.id} run={run} disabled={busy || own} tip={own ? "You submitted this receipt; another user must decide it." : undefined} />
        </>
      )}
    </>
  );
  return { title, sub, body, actions };
}

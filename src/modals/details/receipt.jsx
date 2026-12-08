/* The receipt record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. The checker reviews exactly the record the maker
   submitted (all its fields, read-only) and approves or rejects it. Allocation is done on
   the checker's Allocations page (Receipts to be Allocated), not here. */
import React, { useState } from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { date, money } from "../../utils/format.js";
import { AllocationHistoryTable, historyNote } from "./receiptAllocation.jsx";
import { ReceiptAmountLink, allocatedOf } from "../../pages/collections/ReceiptAmountLink.jsx";
import { RECEIPT_STATUS, purposeLabel, statusLabel, utrTypeLabel } from "../../pages/collections/receiptCodes.js";
import { details, section, strip } from "./detailsGrid.jsx";
import { CompanyCode } from "../../components/SapName.jsx";
import { PushbackLog } from "../../components/PushbackLog.jsx";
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
  // .receipt-preview: the same fields, packed tighter (human, 2026-11-04; uniform.css).
  body = (
    <div className="receipt-preview">
      {strip([
        ["Receipt Amount", <ReceiptAmountLink receipt={r}>{money(r.amount)}</ReceiptAmountLink>, "lead"],
        ["Customer", r.customerName ? `${r.customerCode} – ${r.customerName}` : dash(customerName(r.proposalId))],
        ["Sanction", dash(r.sanctionNo)],
        ["Receipt Date", date(r.date)],
        ["Status", <Badge>{statusLabel(r.status)}</Badge>],
      ])}
      {details(
        [
          ["Company Code", r.companyCode && <CompanyCode code={r.companyCode} />],
          ["Disbursement (TRM deal)", dash(r.disbursementNo)],
        ],
        "Customer & sanction",
      )}
      {details(
        [
          ["Purpose of Collection", r.purpose ? `${purposeLabel(r.purpose)} (${r.purpose})` : "—"],
          ["UTR Type", r.utrType ? `${utrTypeLabel(r.utrType)} (${r.utrType})` : "—"],
          ["UTR No.", dash(r.utrNo || r.reference)],
          ["TDS", r.tds ? money(r.tds) : ""],
          ["Unallocated", r.status === "Allocated" ? money(r.unallocated) : ""],
          ["Principal allocation", r.principal ? "Enabled" : ""],
        ],
        "Payment",
      )}
      {/* Who decided it, once someone has: nothing to show while it awaits approval. */}
      {r.status !== RECEIPT_STATUS.awaiting && details(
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
      {section("Pushbacks", <PushbackLog type="RECEIPT" id={r.id} />)}
      {allocatedOf(r) > 0 &&
        section(
          "Appropriation details",
          <>
            {(r.allocationHistory || []).length > 0 && <AllocationHistoryTable receipt={r} />}
            {historyNote(r) && <p className="panel-note rc-history-note">{historyNote(r)}</p>}
          </>,
        )}
    </div>
  );
  // Maker and checker must be different people; the server enforces it, the button says so.
  const own = r.createdBy === user.username;
  actions = (
    <>
      {/* Opened from a report (modal.readOnly, human 2026-11-04): no decision there. */}
      {checker && r.status === "Pending" && !modal.readOnly && (
        <>
          <Button secondary danger disabled={busy || own} tip={own ? "You submitted this receipt; another user must decide it." : undefined} onClick={() => rejectReceipt(r)}>
            Reject
          </Button>
          <Button warning disabled={busy || own} tip={own ? "You submitted this receipt; another user must decide it." : undefined} onClick={() => returnReceipt(r)}>
            Pushback
          </Button>
          <ApproveReceipt id={r.id} run={run} disabled={busy || own} tip={own ? "You submitted this receipt; another user must decide it." : undefined} />
        </>
      )}
    </>
  );
  return { title, sub, body, actions };
}

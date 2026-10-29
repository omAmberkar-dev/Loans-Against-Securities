/*
 * A receipt's amount, wherever a list shows it. Once any of the receipt is allocated it is a
 * link to what the receipt paid: the "receiptAllocation" detail (modals/details/
 * receiptAllocation.jsx), from SAP's allocation history (ZFS_LAS_WEB_T013).
 */
import React from "react";
import { useWorkspace } from "../../context/WorkspaceContext.jsx";
import { RECEIPT_STATUS } from "./receiptCodes.js";

/* What of a receipt has been allocated: all of it once Allocated; an approved receipt's
   amount less what SAP says is left on it (ZbAmt); nothing before approval. */
export const allocatedOf = (r) =>
  r.status === RECEIPT_STATUS.allocated
    ? r.amount
    : r.status === RECEIPT_STATUS.approved
      ? Math.max(0, Math.round((r.amount - (r.unallocated ?? r.amount)) * 100) / 100)
      : 0;

export function ReceiptAmountLink({ receipt, children }) {
  const { setModal } = useWorkspace();
  if (!(allocatedOf(receipt) > 0)) return children;
  return (
    <button
      type="button"
      className="text-button rc-amount-link"
      aria-label={`Allocation of receipt ${receipt.srNo || receipt.id}`}
      title="Show what this receipt was allocated to"
      onClick={(e) => {
        // The row itself opens the receipt; the amount opens its allocation.
        e.stopPropagation();
        setModal({ type: "receiptAllocation", id: receipt.id });
      }}
    >
      {children}
    </button>
  );
}

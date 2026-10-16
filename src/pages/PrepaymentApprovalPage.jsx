/*
 * Prepayment Approval: the checker's page (collections/PrepaymentApproval.jsx), beside
 * Prepayment in the sidebar. The sidebar shows it to checkers and admins; a maker who opens
 * #prepaymentapproval sees the requests and their decisions, without Approve or Reject.
 */
import React from "react";
import { PrepaymentApproval } from "./collections/PrepaymentApproval.jsx";

export function PrepaymentApprovalPage() {
  // rc-workflow: the receipt screens' page canvas and card styles (collections.css).
  return (
    <div className="rc-workflow">
      <PrepaymentApproval />
    </div>
  );
}

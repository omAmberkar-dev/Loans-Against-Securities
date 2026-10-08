/* The request record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { date, money } from "../../utils/format.js";
import { details } from "./detailsGrid.jsx";
import { drawdownApprovalDetail } from "../../pages/loans/DrawdownApproval.jsx";
export function requestDetail(workspace) {
  const { approveRequest, checker, customerName, data, modal } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  const r = data.requests.find((r) => r.id === modal.id);
  // A drawdown has its own read-only approval view (Loan & Drawdowns → Approval Queue).
  if (r.type === "Drawdown") return drawdownApprovalDetail(workspace, r);
  title = r.type + " request";
  sub = r.id;
  body = (
    <>
      <Badge>{r.status}</Badge>
      {details([
        ["Customer", customerName(r.proposalId)],
        ["Facility", r.proposalId],
        ["Amount", money(r.amount)],
        ["Maker", r.createdBy],
        ["Reference", r.reference],
        ["Created", date(r.createdAt)],
        ["Checker", r.approvedBy],
        ["Reason", r.reason],
      ])}
    </>
  );
  actions = checker && r.status === "Pending" && (
    <Button onClick={() => approveRequest(r)}>Review request</Button>
  );
  return { title, sub, body, actions };
}

/* The request record in the detail modal: its title, subtitle, body and the actions
   the signed-in role may take on it. */
import React from "react";
import { Badge } from "../../components/Badge.jsx";
import { Button } from "../../components/Button.jsx";
import { date, money } from "../../utils/format.js";
import { details, strip } from "./detailsGrid.jsx";
import { drawdownApprovalDetail } from "../../pages/loans/DrawdownApproval.jsx";
import { DrawdownMemoButton } from "../../pages/loans/DrawdownMemo.jsx";
import { drawdownOfRequest } from "../../pages/loans/drawdownMemo.js";
import { applicationId } from "../../utils/display.js";
export function requestDetail(workspace) {
  const { approveRequest, checker, customerName, data, modal } = workspace;
  let title = "",
    sub = "",
    body = null,
    actions = null;
  // A drawdown opened from the Approval Queue: its own read-only view, from the API record.
  if (modal.drawdown) return drawdownApprovalDetail(workspace, modal.drawdown);
  const r = data.requests.find((r) => r.id === modal.id);
  const fp = data.proposals.find((p) => p.id === r.proposalId);
  const facilityNo = fp?.sanctionNo;
  title = r.type + " request";
  sub = r.id;
  body = (
    <>
      {strip([
        ["Amount", money(r.amount), "lead"],
        ["Customer", customerName(r.proposalId)],
        ["Facility No", facilityNo || "No facility no. yet"],
        ["Status", <Badge>{r.status}</Badge>],
      ])}
      {details(
        [
          ["LAS application", applicationId(r.proposalId)],
          ["Reference", r.reference],
        ],
        "Request",
      )}
      {details(
        [
          ["Maker", r.createdBy],
          ["Created", date(r.createdAt)],
          ["Checker", r.approvedBy],
          ["Remarks", r.reason],
        ],
        "Workflow",
      )}
    </>
  );
  actions = checker && r.status === "Pending" && (
    <Button onClick={() => approveRequest(r)}>Review request</Button>
  );
  // A drawdown request opened without its API record: its Drawdown Memo all the same.
  const tools = r.type === "Drawdown" && <DrawdownMemoButton d={drawdownOfRequest(r, fp)} />;
  return { title, sub, body, actions, tools };
}

/*
 * Refund (human, 2026-11-17): its own page in the sidebar, beside Prepayment. A maker (and an admin)
 * sees the receipts with an excess over their dues and asks for a refund, with the refund requests
 * below (collections/Prepayment.jsx only="refund"); a checker approves or rejects them
 * (collections/RefundRequests.jsx). Only the approval refunds in SAP and e-mails the customer.
 */
import React, { useState } from "react";
import { Tabs } from "../components/Tabs.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { Prepayment } from "./collections/Prepayment.jsx";
import { RefundRequests } from "./collections/RefundRequests.jsx";

export function RefundPage() {
  const { checker, maker } = useWorkspace();
  // The checker's sub-tabs (human, 2026-11-17): Yet to Refund (to approve) and Refunded.
  const [view, setView] = useState("todo");
  if (!(checker && !maker)) return <div className="rc-workflow"><Prepayment only="refund" /></div>;
  return (
    <div className="rc-workflow">
      <Tabs
        sub
        items={[
          ["todo", "Yet to Refund"],
          ["done", "Refunded"],
        ]}
        active={view}
        onSelect={setView}
      />
      {view === "todo" ? (
        <RefundRequests companyCode="" checker statuses={["Pending", "Approving"]} title="Yet to Refund" receiptsLabel="Receipt Count" />
      ) : (
        <RefundRequests companyCode="" statuses={["Approved", "Rejected"]} title="Refunded" subtitle="Refunds approved (recorded in SAP, the customer e-mailed) and those rejected." />
      )}
    </div>
  );
}

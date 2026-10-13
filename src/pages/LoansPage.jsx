/*
 * Loans & drawdowns: facilities, tranches and pending requests.
 */
import React from "react";
import { Plus } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { CheckerApprovalQueue, queueRows, useApiDrawdowns } from "./loans/CheckerApprovalQueue.jsx";
import { LoanDrawdownsMaker } from "./loans/LoanDrawdownsMaker.jsx";
export function LoansPage() {
  const {
    customerName,
    data,
    drawdown,
    lc,
    loanRows,
    maker,
    pending,
    setModal,
    tab,
    tabs,
  } = useWorkspace();
  // The checker's queue: drawdowns from the API only (CheckerApprovalQueue.jsx).
  const queue = useApiDrawdowns(data, !maker);
  // The maker's page is the Drawdown Workbench; the checker keeps the original page below.
  if (maker) return <LoanDrawdownsMaker />;
  const rows = queueRows(queue.records, data.requests, customerName, (id) => data.proposals.find((p) => p.id === id)?.sanctionNo);
  const waiting = rows.filter((r) => r.status === "Pending").length;
  return (
    <>
      {tabs([
        ["loans", "Loan portfolio"],
        ["requests", `Approval queue (${queue.loading ? pending.length : waiting})`],
      ])}
      {(tab || "loans") === "loans" ? (
        <Panel
          title="Loans & tranches"
          subtitle="Regular credit lines, tranche-based facilities and term loans"
          action={
            maker && (
              <Button onClick={() => drawdown()}>
                <Plus size={16} />
                Request drawdown
              </Button>
            )
          }
        >
          <Table
            cols={lc}
            rows={loanRows}
            name="Loans"
            onRow={(r) => setModal({ type: "proposal", id: r.proposalId })}
          />
        </Panel>
      ) : (
        <CheckerApprovalQueue queue={queue} rows={rows} setModal={setModal} />
      )}
    </>
  );
}

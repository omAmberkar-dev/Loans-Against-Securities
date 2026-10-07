/*
 * Loans & drawdowns: facilities, tranches and pending requests.
 */
import React from "react";
import { Plus } from "lucide-react";
import { Button } from "../components/Button.jsx";
import { Panel } from "../components/Panel.jsx";
import { Table } from "../components/Table.jsx";
import { useWorkspace } from "../context/WorkspaceContext.jsx";
import { LoanDrawdownsMaker } from "./loans/LoanDrawdownsMaker.jsx";
export function LoansPage() {
  const {
    data,
    drawdown,
    lc,
    loanRows,
    maker,
    pending,
    requestCols,
    setModal,
    tab,
    tabs,
  } = useWorkspace();
  // The maker's page is the Drawdown Workbench; the checker keeps the original page below.
  if (maker) return <LoanDrawdownsMaker />;
  return (
    <>
      {tabs([
        ["loans", "Loan portfolio"],
        ["requests", `Approval queue (${pending.length})`],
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
        <Panel
          title="Maker–checker workbench"
          subtitle="A request must be approved by someone other than its maker"
        >
          <Table
            cols={requestCols}
            rows={data.requests}
            name="Requests"
            filters={["Pending", "Approved", "Rejected"]}
            filterKey="status"
            onRow={(r) => setModal({ type: "request", id: r.id })}
          />
        </Panel>
      )}
    </>
  );
}
